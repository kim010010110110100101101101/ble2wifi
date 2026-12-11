import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compileThinkcar, createThinkcarSession } from './thinkcar.mjs';
import { transformThinkcarBlocks } from './thinkcar-aes.mjs';
import { compileProject, createProjectMatcher } from './project.mjs';
import { compileMock } from './mock.mjs';
import { protocolPresets } from './protocol.mjs';

const project = { name: '9TRP10400002', thinkcarMode: 'diag2', thinkcarLicenseScenario: 'pass' };
const nonceRequest = '270160280108020004070a090e08';
const proofRequest = '270160280012675b138084897cf50de1129050b8ca9ed29e';
const proofResponse = '6701009162136cae9e74db1a58945b7eeff21f';
const seed = Buffer.from('730ba90ae1090442', 'hex');

function session(overrides = {}, random = () => seed) {
  const profile = compileThinkcar({ ...project, ...overrides }, compileProject({ protocol: protocolPresets().vci }).codec);
  return createThinkcarSession(profile, random);
}

function answer(engine, input) {
  const response = engine.prepare(Buffer.isBuffer(input) ? input : Buffer.from(input, 'hex'));
  assert.ok(response);
  response.commit();
  return response.values[0];
}

function license(signatureByte) {
  const bytes = Buffer.alloc(526, signatureByte);
  bytes.set([0x21, 0x18, 2, 2]);
  return bytes;
}

function fileProof() {
  const request = Buffer.alloc(181, 0x33);
  request.set([0x21, 0x17, 0, 92]);
  request.writeUInt16BE(83, 96);
  return request;
}

test('Thinkcar remains opt-in and rejects incompatible protocol layouts and serials', () => {
  assert.equal(compileProject().thinkcar, undefined);
  const config = { project, protocol: protocolPresets().vci };
  assert.equal(compileProject(config).thinkcar.name, 'Thinkcar · Audi V29.00');
  assert.throws(() => compileProject({ ...config, protocol: protocolPresets().vciBody }), /消息类型包含/);
  assert.throws(() => compileProject({ ...config, protocol: protocolPresets().raw }), /消息类型包含/);
  assert.throws(() => compileProject({ ...config, project: { ...project, name: 'invalid' } }), /12 位/);
  assert.throws(() => compileProject({ ...config, project: { ...project, thinkcarMode: 'unknown' } }), /模拟/);
  assert.throws(() => compileProject({ ...config, project: { ...project, thinkcarMode: 'df51', thinkcarLicenseScenario: 'challenge' } }), /DF51/);
});

test('Diag2 license payloads vary while DF51 and file verification use their native response layouts', () => {
  const diag2 = session({}, (length) => seed.subarray(0, length));
  for (const value of [0x11, 0x22]) assert.equal(answer(diag2, license(value)).toString('hex'), '61180200730ba90ae1');
  assert.equal(answer(diag2, fileProof()).toString('hex'), '611700');
  const df51 = session({ thinkcarMode: 'df51' });
  assert.equal(answer(df51, license(0x33)).toString('hex'), '611800');
  assert.equal(answer(diag2, '27016020').subarray(7, 19).toString(), project.name);
  assert.equal(answer(diag2, '27016021').toString('hex'), '67010007');
  assert.equal(answer(diag2, '2103').subarray(-13, -1).toString(), project.name);
});

test('adapter type query returns the recorded 0A type independently of download software type', () => {
  const engine = session();
  const response = answer(engine, '27016027');
  assert.equal(response.toString('hex'), '6701000a');
  // Communication strips 67 01; CAL_SendAndReceive strips the 00 data marker.
  assert.equal(response[2], 0);
  assert.equal(response[3], 0x0a);
  assert.equal(answer(engine, '27016021').toString('hex'), '67010007');
  answer(engine, '2505');
  assert.deepEqual(answer(engine, '27016027'), response);
  assert.equal(engine.prepare(Buffer.from('2701602700', 'hex')), null);
  assert.equal(engine.prepare(Buffer.from('27016026', 'hex')), null);
});

test('Audi communication setup accepts complete IO, baud and timing records without acknowledging unknown commands', () => {
  const engine = session();
  const requests = [
    '27016001ffff0a0900ff01',
    '27016001ffff070500ff01',
    '27016001ffff0a0900ff0160020000e100006003001e010019',
    '27016001ffff070500ff0160020000e100006003001e010019',
    '27016001ff000a0900ff0160020000e10000600300000500a0',
  ];
  for (const request of requests) assert.equal(answer(engine, request).toString('hex'), '6701ff00');
  for (const request of [requests[0].slice(0, -2), requests[2].slice(0, -2), requests[0] + '6027', '2701610500']) {
    assert.equal(engine.prepare(Buffer.from(request, 'hex')), null);
  }
});

test('native CAN initialization parses the nested command and verifies length and both response layers', () => {
  const engine = session();
  const requests = [
    '27016105ff010755aa036005ff990003fc',
    '27016105ff010855aa0460020003650003fc',
    '27016105ff010a55aa06600100010000660003fc',
    '27016105ff010755aa03600400670003fc',
    '27016105ff010e55aa0a6001000343e060007940920003fc',
  ];
  for (const request of requests) {
    const reply = answer(engine, request);
    assert.equal(reply.toString('hex'), '670100010555aa010001');
    // After CAL removes 67 01 00, SetCanIOLine checks indexes 2 through 6.
    assert.equal(reply.subarray(3).subarray(2).toString('hex'), '55aa010001');
  }
  const changed = Buffer.from(requests[0], 'hex');
  changed[12] = 0;
  changed[13] = 0x66;
  assert.equal(answer(engine, changed).toString('hex'), '670100010555aa010001');
  changed[13] ^= 1;
  assert.throws(() => answer(engine, changed), /XOR/);
  assert.throws(() => answer(engine, requests[0].slice(0, -2)), /长度/);
  const unknown = Buffer.from(requests[0], 'hex');
  unknown[11] = 6;
  unknown[13] = 0x9a;
  assert.equal(engine.prepare(unknown), null);
  assert.equal(engine.prepare(Buffer.from('2701620500', 'hex')), null);
  assert.equal(engine.prepare(Buffer.from('27016105ff010301020305', 'hex')), null);
});

test('04 challenge stays stable for a retry and waits for a new license on each independent connection', () => {
  const first = session({ thinkcarLicenseScenario: 'challenge' }, (length) => seed.subarray(0, length));
  const second = session({ thinkcarLicenseScenario: 'challenge' }, (length) => seed.subarray(0, length));
  const initial = license(0x11);
  const refreshed = license(0x22);
  const rejected = first.prepare(initial);
  assert.equal(rejected.values[0][3], 4);
  assert.equal(answer(first, refreshed)[3], 4);
  rejected.commit();
  const challenge = answer(first, initial);
  assert.equal(challenge[3], 4);
  answer(first, '2111');
  assert.deepEqual(answer(first, initial), challenge);
  assert.equal(answer(first, refreshed)[3], 0);
  assert.equal(answer(second, refreshed)[3], 4);
});

test('Audi Nr=2 exchange reproduces the original iOS golden data and checks session ordering', () => {
  const engine = session();
  assert.throws(() => answer(engine, proofRequest), /随机数交换/);
  assert.equal(answer(engine, nonceRequest).toString('hex'), '670100730ba90ae1090442');
  assert.equal(answer(engine, proofRequest).toString('hex'), proofResponse);
  const dlicense = Buffer.alloc(3172, 0x55);
  dlicense.set([0x27, 0x01, 0x60, 0x28, 2, 0x5e, 0x0c, 0x5c]);
  assert.equal(answer(engine, dlicense).toString('hex'), '6701ff00');
  const other = session();
  assert.throws(() => answer(other, proofRequest), /随机数交换/);
  assert.throws(() => answer(other, dlicense), /功能校验/);
  answer(engine, '2505');
  assert.throws(() => answer(engine, dlicense), /功能校验/);
});

test('fresh nonces generate different encrypted replies that the iOS algorithm can decrypt', () => {
  const engine = session({}, () => Buffer.from('0123456789abcdef', 'hex'));
  const nonce = Buffer.from('010305070c0d0e0f', 'hex');
  const request = Buffer.concat([Buffer.from('270160280108', 'hex'), nonce]);
  const receivedSeed = answer(engine, request).subarray(3);
  const inputKey = Buffer.alloc(16);
  for (let i = 0; i < 4; i++) inputKey[i] = receivedSeed[nonce[i]];
  nonce.copy(inputKey, 4, 4);
  const plaintext = Buffer.alloc(16);
  plaintext.write('AUDI+1+V29.00');
  const proof = Buffer.concat([Buffer.from('270160280012', 'hex'), transformThinkcarBlocks(plaintext, inputKey), Buffer.from('d29e', 'hex')]);
  const encrypted = answer(engine, proof).subarray(3);
  const outputKey = [...Buffer.from('292cbb75cf5fc6a5145187c1', 'hex')];
  for (let i = 0; i < 4; i++) outputKey.splice(nonce[i + 4], 0, receivedSeed[nonce[i]]);
  assert.deepEqual(transformThinkcarBlocks(encrypted, Buffer.from(outputKey), true), plaintext);
  assert.notEqual(encrypted.toString('hex'), proofResponse.slice(6));
});

test('malformed proofs fail without consuming state, and queue preparation is atomic', () => {
  const engine = session();
  assert.throws(() => answer(engine, '21180202'), /缺少数据/);
  const file = fileProof();
  file.writeUInt16BE(84, 96);
  assert.throws(() => answer(engine, file), /签名长度/);
  const badNonce = Buffer.from(nonceRequest, 'hex');
  badNonce[6] = 16;
  assert.throws(() => answer(engine, badNonce), /索引/);
  answer(engine, nonceRequest);
  const corrupt = Buffer.from(proofRequest, 'hex');
  corrupt[6] ^= 1;
  assert.throws(() => answer(engine, corrupt), /仅支持 Audi/);
  assert.equal(answer(engine, proofRequest).toString('hex'), proofResponse);

  const settings = compileProject({ project, protocol: protocolPresets().vci });
  const rules = compileMock(JSON.stringify({ groups: [] }));
  const matcher = createProjectMatcher({ ...settings, ...rules });
  assert.throws(() => matcher.handle(Buffer.from(nonceRequest, 'hex'), () => { throw new Error('Queue full'); }), /Queue full/);
  assert.throws(() => matcher.handle(Buffer.from(proofRequest, 'hex')), /随机数交换/);
});

test('dynamic adapter handling takes priority over stale captured license rules and keeps vehicle rules usable', () => {
  const settings = compileProject({ project, protocol: protocolPresets().vci });
  const rules = compileMock(JSON.stringify({ groups: [{ name: 'Vehicle', matchType: 'hex', responseTypes: ['hex'], rules: [
    { name: 'old captured challenge', request: license(0x11).toString('hex'), responses: ['611802049f9e5ff505'] },
    { name: 'vehicle command', request: '084801', responses: ['08C801'] },
  ] }] }), { maxPayloadBytes: 32766 });
  const matcher = createProjectMatcher({ ...settings, ...rules });
  const response = matcher.handle(license(0x11));
  assert.match(response.name, /Thinkcar Mock/);
  assert.equal(Buffer.from(response.values[0], 'base64')[3], 0);
  assert.equal(matcher.handle(Buffer.from('084801', 'hex')).name, 'vehicle command');
});
