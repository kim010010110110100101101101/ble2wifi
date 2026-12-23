import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { test } from 'node:test';
import { WebSocket } from 'ws';
import { createBridge } from './bridge.mjs';
import { createHistory } from './history.mjs';
import { compileDesktopMock, exportMock, importMock } from './mock-text.mjs';
import { transformThinkcarBlocks } from '../simulator/thinkcar-aes.mjs';

const fixture = JSON.parse(readFileSync(new URL('./project-vci-example.json', import.meta.url), 'utf8'));
const ecuFixture = JSON.parse(readFileSync(new URL('./project-ecu-vci-example.json', import.meta.url), 'utf8'));
const elmFixture = JSON.parse(readFileSync(new URL('./project-elm327-example.json', import.meta.url), 'utf8'));
const [recordedRequest, recordedResponse] = readFileSync(new URL('../ios/demo/vci-smoke.txt', import.meta.url), 'utf8').trim().split('\n').map((line) => Buffer.from(line, 'hex'));
const body = Buffer.from(fixture.groups[0].rules[0].request.replaceAll(' ', ''), 'hex');
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function vciFrame(body, sequence, response = false) {
  const result = Buffer.concat([Buffer.from(response ? '55aaf8f0000000' : '55aaf0f8000000', 'hex'), body, Buffer.alloc(1)]);
  result.writeUInt16BE(body.length + 1, 4);
  result[6] = sequence;
  result[result.length - 1] = result.subarray(2, -1).reduce((sum, byte) => sum ^ byte, 0);
  return result;
}

function frame(payload, sequence, response = false) {
  const command = Buffer.from(response ? '6101' : '2101', 'hex');
  return vciFrame(Buffer.concat([command, payload]), sequence, response);
}

async function connection(context, config = fixture, groupId, gatt = config.project) {
  const bridge = createBridge();
  bridge.setMock(true, JSON.stringify(config));
  const probe = createServer().listen(0, '127.0.0.1');
  await once(probe, 'listening');
  const port = probe.address().port;
  await new Promise((resolve) => probe.close(resolve));
  await bridge.start('127.0.0.1', port, 'project', groupId);
  const socket = new WebSocket(bridge.snapshot().endpoint);
  const replies = new Map();
  const events = [];
  let sequence = 0;
  let ready;
  socket.on('message', (message) => {
    const value = JSON.parse(message);
    if (value.kind === 'result') { replies.get(value.id)?.(value); replies.delete(value.id); }
    else { events.push(value); ready?.(); }
  });
  await once(socket, 'open');
  context.after(async () => { socket.terminate(); await bridge.stop(); });
  async function rpc(op, fields = {}) {
    const id = String(++sequence);
    const received = new Promise((resolve, reject) => {
      const timer = setTimeout(() => { replies.delete(id); reject(new Error(`RPC timed out: ${op}`)); }, 2000);
      replies.set(id, (reply) => { clearTimeout(timer); resolve(reply); });
    });
    socket.send(JSON.stringify({ v: 1, kind: 'request', id, op, ...fields }));
    const reply = await received;
    assert.equal(reply.ok, true, reply.error);
    return reply;
  }
  async function event() {
    if (!events.length) await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Expected notification')), 2000);
      ready = () => { clearTimeout(timer); ready = undefined; resolve(); };
    });
    return events.shift();
  }
  async function open(id) {
    await rpc('connect', { connectionId: id, address: gatt.address });
    await rpc('subscribe', { connectionId: id, serviceUuid: gatt.serviceUuid, characteristicUuid: gatt.notifyCharacteristicUuid, enabled: true });
  }
  async function send(bytes, id = 'link') {
    for (let offset = 0; offset < bytes.length; offset += 20) await rpc('write', { connectionId: id, serviceUuid: gatt.serviceUuid,
      characteristicUuid: gatt.writeCharacteristicUuid, withResponse: false, value: bytes.subarray(offset, offset + 20).toString('base64') });
  }
  async function receive(expected) {
    const parts = [];
    for (let offset = 0; offset < expected.length; offset += gatt.chunkSize) {
      const next = await event();
      assert.equal(next.event, 'notification');
      const part = Buffer.from(next.value, 'base64');
      assert.ok(part.length <= gatt.chunkSize);
      parts.push(part);
    }
    assert.deepEqual(Buffer.concat(parts), expected);
  }
  return { bridge, rpc, event, open, send, receive, events };
}

test('body-only project recreates the VCI golden exchange and follows the live request sequence', async (context) => {
  const client = await connection(context);
  await client.rpc('scan.start', { scanId: 'scan', serviceUuids: ['FFF0'] });
  const advert = await client.event();
  assert.equal(advert.name, fixture.project.name);
  await client.open('link');
  const { services } = await client.rpc('discover', { connectionId: 'link' });
  assert.equal(services[0].characteristics[1].uuid.slice(4, 8), 'fff2');
  assert.deepEqual(frame(body, 1), recordedRequest);
  await client.send(frame(body, 254));
  const expected = frame(recordedResponse.subarray(9, -1), 254, true);
  await client.receive(expected);
  const [run] = client.bridge.history.list();
  const packets = client.bridge.history.detail(run.id).frames.filter(({ packet }) => packet);
  assert.deepEqual(packets.map(({ action }) => action), ['protocol.request', 'protocol.response']);
  assert.equal(packets[0].packet.body, body.toString('base64'));
  assert.equal(packets[1].packet.fields.sequence, 254);
  const [session] = client.bridge.snapshot().sessions;
  client.bridge.notify(session.id, 'link', 'hex', '61 01 02');
  await client.receive(frame(Buffer.from('610102', 'hex'), 254, true));
  assert.throws(() => client.bridge.setMock(true, JSON.stringify(fixture)), /停止项目监听/);
});

test('DPU reset and CAN_Double tooling use the same 55 AA connection', async (context) => {
  const source = readFileSync(new URL('./project-dpu-can-example.json', import.meta.url), 'utf8');
  const config = JSON.parse(importMock('json', source).source);
  const client = await connection(context, config);
  await client.open('link');
  const exchanges = [
    ['55aaf0f800030025052b', '55aaf8f00004006505006c'],
    ['55aaf0f8000c01084860021a980000000000a5', '55aaf8f0000c0108c860075a98001213024e2d'],
    ['55aaf0f8000c02084860021a9b0000000000a5', '55aaf8f0000c0208c860075a9b001213025132'],
    ['55aaf0f8000c03084860021a9c0000000000a3', '55aaf8f0000c0308c860075a9c001213025237'],
    ['55aaf0f8000c04084860021a9d0000000000a5', '55aaf8f0000c0408c860075a9d001213025330'],
    ['55aaf0f8000c05084860021a9f0000000000a6', '55aaf8f0000c0508c860075a9f001213025535'],
    ['55aaf0f8000c06084860021aa000000000009a', '55aaf8f0000c0608c860075aa000121302560a'],
    ['55aaf0f80003fe2505d5', '55aaf8f00004fe65050092'],
  ];
  for (const [request, response] of exchanges) {
    const wire = Buffer.from(request, 'hex');
    await client.send(wire.subarray(0, 4));
    await client.send(wire.subarray(4));
    await client.receive(Buffer.from(response, 'hex'));
  }
  const preview = client.bridge.previewMock(source, 'hex', '25 05', '0');
  assert.equal(Buffer.from(preview.request.raw, 'base64').toString('hex'), exchanges[0][0]);
  assert.equal(Buffer.from(preview.responses[0].packet.raw, 'base64').toString('hex'), exchanges[0][1]);
  const hits = client.bridge.snapshot().traffic.filter(({ action }) => action === 'mock.hit').map(({ summary }) => summary);
  assert.equal(hits.filter((name) => name === 'DPU reset test response').length, 2);
  assert.equal(hits.filter((name) => name === 'Rule · line 3').length, 1);
  assert.equal(hits.length, exchanges.length);
});

test('an unmatched VCI license request reports its sequence and reassembled length', async (context) => {
  const source = readFileSync(new URL('./project-dpu-can-example.json', import.meta.url), 'utf8');
  const config = JSON.parse(importMock('json', source).source);
  const client = await connection(context, config);
  await client.open('link');
  const request = Buffer.alloc(526, 0x7a);
  request.set([0x21, 0x18, 0x02]);
  await client.send(vciFrame(request, 5));
  await client.send(vciFrame(Buffer.from('2505', 'hex'), 6));
  await client.receive(vciFrame(Buffer.from('650500', 'hex'), 6, true));

  const message = 'License 校验 21 18 02 · 序号 05 · 526 B · 无校验应答';
  const { traffic } = client.bridge.snapshot();
  assert.equal(traffic.find(({ action }) => action === 'mock.miss').summary, message);
  const [run] = client.bridge.history.list();
  const miss = client.bridge.history.detail(run.id).frames.find(({ action }) => action === 'mock.miss');
  const details = JSON.parse(miss.json);
  assert.equal(details.fallback, message);
  assert.deepEqual(details.request, { header: '55aaf0f8', prefix: '211802', length: 526, sequence: 5 });
});

test('Thinkcar sample profiles expose their own GATT layout and return connector identity', async (context) => {
  const source = readFileSync(new URL('./project-thinkcar-example.json', import.meta.url), 'utf8');
  const config = JSON.parse(importMock('json', source).source);
  for (const [groupId, name, service] of [
    ['0', '989150000123', '0000fff0-0000-1000-8000-00805f9b34fb'],
    ['1', '979860000123', '49535343-fe7d-4ae5-8fa9-9fafd205e455'],
  ]) {
    const gatt = config.groups[Number(groupId)].projectSettings?.project ?? config.project;
    const client = await connection(context, config, groupId, gatt);
    await client.rpc('scan.start', { scanId: 'scan' });
    const advert = await client.event();
    assert.equal(advert.name, name);
    assert.deepEqual(advert.serviceUuids, [service]);
    await client.open('link');
    const exchanges = [
      ['2103', Buffer.concat([Buffer.from('61030009424c45325749464900000d', 'hex'), Buffer.from(name + '\0')])],
      ['2105', Buffer.from('610500075630312e30300000075631312e39380000075630312e303000', 'hex')],
      ['2407', Buffer.from('640700', 'hex')],
      ['2405', Buffer.from('640500080123456789abcdef', 'hex')],
    ];
    for (const [sequence, [request, response]] of exchanges.entries()) {
      await client.send(vciFrame(Buffer.from(request, 'hex'), sequence));
      await client.receive(vciFrame(response, sequence, true));
    }
  }
});

test('Thinkcar completes dynamic startup, long DLicense and vehicle commands over the normal WS connection', async (context) => {
  const config = JSON.parse(readFileSync(new URL('./project-thinkcar-example.json', import.meta.url), 'utf8'));
  config.project = { ...config.project, thinkcarMode: 'diag2', thinkcarLicenseScenario: 'pass' };
  const client = await connection(context, config, '0');
  await client.open('link');
  const exchange = async (request, expected, sequence) => {
    await client.send(vciFrame(request, sequence));
    await client.receive(vciFrame(expected, sequence, true));
  };
  const license = Buffer.alloc(526, 0x23);
  license.set([0x21, 0x18, 2, 2]);
  await client.send(vciFrame(license, 1));
  const licenseResponse = Buffer.from((await client.event()).value, 'base64');
  assert.equal(licenseResponse.length, 17);
  assert.equal(licenseResponse.subarray(7, 11).toString('hex'), '61180200');
  assert.equal(licenseResponse[6], 1);

  const file = Buffer.alloc(181, 0x45);
  file.set([0x21, 0x17, 0, 92]);
  file.writeUInt16BE(83, 96);
  await exchange(file, Buffer.from('611700', 'hex'), 2);
  const nonce = Buffer.from('020004070a090e08', 'hex');
  await client.send(vciFrame(Buffer.concat([Buffer.from('270160280108', 'hex'), nonce]), 3));
  const seedPacket = Buffer.from((await client.event()).value, 'base64');
  assert.equal(seedPacket.subarray(7, 10).toString('hex'), '670100');
  const seed = Buffer.alloc(16);
  seedPacket.copy(seed, 0, 10, 18);
  const key = Buffer.alloc(16);
  for (let i = 0; i < 4; i++) key[i] = seed[nonce[i]];
  nonce.copy(key, 4, 4);
  const plaintext = Buffer.alloc(16);
  plaintext.write('AUDI+1+V29.00');
  const proof = Buffer.concat([Buffer.from('270160280012', 'hex'), transformThinkcarBlocks(plaintext, key), Buffer.from('d29e', 'hex')]);
  const replyKey = [...Buffer.from('292cbb75cf5fc6a5145187c1', 'hex')];
  for (let i = 0; i < 4; i++) replyKey.splice(nonce[i + 4], 0, seed[nonce[i]]);
  await exchange(proof, Buffer.concat([Buffer.from('670100', 'hex'), transformThinkcarBlocks(plaintext, Buffer.from(replyKey))]), 4);
  const dlicense = Buffer.alloc(3172, 0x66);
  dlicense.set([0x27, 1, 0x60, 0x28, 2, 0x5e, 0x0c, 0x5c]);
  await exchange(dlicense, Buffer.from('6701ff00', 'hex'), 5);
  await exchange(Buffer.from('084860021a980000000000', 'hex'), Buffer.from('08c860075a98001213024e', 'hex'), 6);
  assert.ok(!client.bridge.snapshot().traffic.some(({ action }) => action === 'mock.miss'));
});

test('Thinkcar answers recorded adapter type retries and communication setup with the current sequence and checksum', async (context) => {
  const config = JSON.parse(readFileSync(new URL('./project-thinkcar-example.json', import.meta.url), 'utf8'));
  config.project = { ...config.project, thinkcarMode: 'diag2' };
  config.groups[0].rules = [];
  const client = await connection(context, config, '0');
  await client.open('link');
  const exchanges = [
    ['55aaf0f800050c2701602760', '55aaf8f000050c6701000a6d'],
    ['55aaf0f800050d2701602761', '55aaf8f000050d6701000a6c'],
    ['55aaf0f800050e2701602762', '55aaf8f000050e6701000a6f'],
    ['55aaf0f8000c0727016001ffff0a0900ff01b9', '55aaf8f00005076701ff0093'],
    ['55aaf0f8001a0827016001ffff0a0900ff0160020000e100006003001e01001946', '55aaf8f00005086701ff009c'],
    ['55aaf0f800120f27016105ff010755aa036005ff990003fcae', '55aaf8f0000b0f670100010555aa01000191'],
    ['55aaf0f800121027016105ff010755aa036005ff990003fcb1', '55aaf8f0000b10670100010555aa0100018e'],
    ['55aaf0f800121127016105ff010755aa036005ff990003fcb0', '55aaf8f0000b11670100010555aa0100018f'],
  ];
  for (const [request, response] of exchanges) {
    await client.send(Buffer.from(request, 'hex'));
    await client.receive(Buffer.from(response, 'hex'));
  }
  const { traffic } = client.bridge.snapshot();
  assert.equal(traffic.filter(({ action }) => action === 'mock.hit').length, exchanges.length);
  assert.ok(!traffic.some(({ action }) => action === 'mock.miss'));
});

test('request wildcards work over WS while preserving address, service and payload length checks', async (context) => {
  const config = JSON.parse(readFileSync(new URL('./project-thinkcar-example.json', import.meta.url), 'utf8'));
  config.groups[0].rules = [
    { name: 'VIN with padding', request: '08 FC 00 03 22 F1 90 ?? ?? ?? ??', responses: ['62 F1 90 00'] },
    { name: 'variable data', request: '2E F1 90 **', responses: ['6E F1 90'] },
  ];
  const client = await connection(context, config, '0');
  await client.open('link');
  for (const [request, expected, sequence] of [
    ['08fc000322f19000000000', '62f19000', 1],
    ['08fc000322f190aabbccdd', '62f19000', 255],
    ['2ef190', '6ef190', 0],
    ['2ef190aabbccdd', '6ef190', 2],
  ]) {
    await client.send(vciFrame(Buffer.from(request, 'hex'), sequence));
    await client.receive(vciFrame(Buffer.from(expected, 'hex'), sequence, true));
  }
  for (const changed of ['08fc010322f19000000000', '08fc000322f19100000000', '08fc000322f190000000']) {
    await client.send(vciFrame(Buffer.from(changed, 'hex'), 3));
  }
  await client.send(vciFrame(Buffer.from('2ef190', 'hex'), 4));
  await client.receive(vciFrame(Buffer.from('6ef190', 'hex'), 4, true));
  assert.equal(client.bridge.snapshot().traffic.filter(({ action }) => action === 'mock.miss').length, 3);
});

test('sequence, retries, bad checksums, multiple links and reconnect keep independent state', async (context) => {
  const config = structuredClone(fixture);
  config.groups[0].rules = [
    { name: 'first', request: '21 01', responses: ['61 01 10'], nextState: 'ready' },
    { name: 'second', request: '21 01', responses: ['61 01 20'], when: 'ready' },
  ];
  const client = await connection(context, config);
  await client.open('link');
  await client.open('other');
  const request = frame(Buffer.from('2101', 'hex'), 9);
  const corrupted = Buffer.from(request); corrupted[corrupted.length - 1] ^= 1;
  await client.send(corrupted);
  await client.send(frame(Buffer.from('2102', 'hex'), 8));
  await client.send(request);
  await client.receive(frame(Buffer.from('610110', 'hex'), 9, true));
  await client.send(request);
  await client.receive(frame(Buffer.from('610110', 'hex'), 9, true));
  await client.send(frame(Buffer.from('2101', 'hex'), 10));
  await client.receive(frame(Buffer.from('610120', 'hex'), 10, true));
  await client.send(request, 'other');
  await client.receive(frame(Buffer.from('610110', 'hex'), 9, true));
  await client.rpc('disconnect', { connectionId: 'link' });
  await client.open('fresh');
  await client.send(request, 'fresh');
  await client.receive(frame(Buffer.from('610110', 'hex'), 9, true));
  const actions = client.bridge.snapshot().traffic.map(({ action }) => action);
  assert.ok(actions.includes('protocol.error'));
  assert.ok(actions.includes('mock.miss'));
  assert.ok(actions.includes('scenario.retry'));
});

test('VCI ECU generates OBD replies, carries the VCI sequence, and resends without advancing ECU data', async (context) => {
  const client = await connection(context, ecuFixture);
  await client.open('link');
  await client.open('other');
  const exchange = async (request, response, sequence, link) => {
    await client.send(frame(Buffer.from(request, 'hex'), sequence), link);
    await client.receive(frame(Buffer.from(response, 'hex'), sequence, true));
  };
  await exchange('0100', '410088180001', 1);
  await exchange('010C', '410C0BB8', 2);
  await exchange('010C', '410C0BB8', 2);
  await exchange('010C', '410C1450', 3);
  await exchange('010C', '410C0BB8', 3, 'other');
  await exchange('0902', '490201' + Buffer.from('TESTECU0000000001').toString('hex'), 4);
  await exchange('03', '430201334123', 5);
  await exchange('04', '44', 6);
  await exchange('03', '4300', 7);
  await exchange('07', '4700', 8);
  await exchange('0A', '4A010420', 9);
  await exchange('03', '430201334123', 10, 'other');
});

test('ELM327 projects start without static rules and return framed text for batched commands and multiple ECUs', async (context) => {
  const client = await connection(context, elmFixture);
  await client.open('link');
  await client.open('other');
  const exchange = async (request, response, link) => {
    await client.send(Buffer.from(request), link);
    await client.receive(Buffer.from(response + '\r\r>'));
  };
  await client.send(Buffer.from('AT'));
  await client.send(Buffer.from('Z\rATE0\rATH1\r'));
  await client.receive(Buffer.from('ATZ\rELM327 v1.5\r\r>'));
  await client.receive(Buffer.from('ATE0\rOK\r\r>'));
  await client.receive(Buffer.from('OK\r\r>'));
  await exchange('010C\r', '7E8 04 41 0C 0B B8\r7E9 04 41 0C 0B B8');
  await exchange('010C1\r', '7E8 04 41 0C 14 50');
  await exchange('ATSH 7E1\r', 'OK');
  await exchange('010C\r', '7E9 04 41 0C 0B B8');
  await exchange('03\r', '7E9 04 43 01 07 00');
  await exchange('0902\r', 'NO DATA');
  await exchange('ATSH7E0\r', 'OK');
  await exchange('0902\r', '7E8 10 14 49 02 01 54 45 53\r7E8 21 54 45 43 55 30 30 30\r7E8 22 30 30 30 30 30 30 31');
  await exchange('010CZ\r', '?');
  await exchange('010C\r', '010C\r41 0C 0B B8\r41 0C 0B B8', 'other');
});

test('ECU configuration survives import, previews through the project and yields to explicit rules', () => {
  const bridge = createBridge();
  const source = JSON.stringify(elmFixture);
  const imported = importMock('json', exportMock('json', source));
  assert.deepEqual(imported.settings.ecu, elmFixture.ecu);
  assert.equal(imported.settings.protocol.request.at(-1).hex, '0D');
  assert.throws(() => exportMock('text', source, { bodyOnly: true }), /JSON/);
  bridge.setMock(true, imported.source);
  assert.deepEqual(bridge.mockConfig().ecu, elmFixture.ecu);
  assert.match(bridge.previewMock(source, 'text', 'ATRV').responses[0].text, /12\.6V/);
  const override = structuredClone(ecuFixture);
  override.groups = [{ name: '握手与业务', matchType: 'hex', responseTypes: ['hex'],
    rules: [{ name: '自定义转速', request: '01 0C', responses: ['41 0C 33 44'] }] }];
  assert.equal(bridge.previewMock(JSON.stringify(override), 'hex', '01 0C').responses[0].hex, '41 0C 33 44');
  assert.throws(() => bridge.setMock(true, JSON.stringify({ ...elmFixture, scenario: { retry: 'repeat' } })), /新指令/);
  assert.throws(() => bridge.setMock(true, JSON.stringify({ ...elmFixture, protocol: ecuFixture.protocol })), /需要以/);
});

test('large command bodies span GATT writes and remain complete in persisted searchable history', async (context) => {
  const config = structuredClone(fixture);
  const request = Buffer.alloc(700, 0x12);
  const response = Buffer.concat([Buffer.alloc(1800, 0x34), Buffer.from('deadbeef', 'hex')]);
  config.groups[0].rules = [{ name: 'large', request: request.toString('hex'), responses: [response.toString('hex')] }];
  const client = await connection(context, config);
  await client.open('link');
  await client.send(frame(request, 42));
  await client.receive(frame(response, 42, true));
  const [run] = client.bridge.history.list();
  const frames = client.bridge.history.detail(run.id).frames;
  const full = frames.find(({ action }) => action === 'protocol.response');
  assert.equal(Buffer.from(full.packet.body, 'base64').length, response.length);
  assert.ok(full.json.endsWith('…'));
  assert.equal(client.bridge.history.findFrames(run.id, 'de ad be ef').matches[0].field, 'packet');
  const restored = createHistory();
  restored.restore(JSON.parse(client.bridge.history.serialize()));
  assert.equal(restored.detail(run.id).frames.find(({ packet }) => packet?.body === response.toString('base64')).packet.raw, frame(response, 42, true).toString('base64'));
});

test('closing a link cancels delayed responses and partial-frame receive timers', async (context) => {
  const config = structuredClone(fixture);
  config.protocol.receiveTimeoutMs = 20;
  config.groups[0].rules[0].delayMs = 40;
  const client = await connection(context, config);
  await client.open('link');
  await client.send(recordedRequest);
  await client.rpc('disconnect', { connectionId: 'link' });
  await client.open('partial');
  await client.send(recordedRequest.subarray(0, 10), 'partial');
  await client.rpc('disconnect', { connectionId: 'partial' });
  await pause(65);
  assert.deepEqual(client.events, []);
  assert.ok(!client.bridge.snapshot().traffic.some(({ action }) => action === 'protocol.response' || action === 'protocol.error'));
});

test('multiple delayed responses stay ordered and independent response counters wrap per link', async (context) => {
  const config = structuredClone(fixture);
  config.project.chunkSize = 5;
  config.project.notificationIntervalMs = 1;
  Object.assign(config.protocol.response.find((field) => field.name === 'sequence'), { source: 'counter', initial: 255, step: 1 });
  const responses = [Buffer.alloc(17, 0x11), Buffer.alloc(23, 0x22)];
  config.groups[0].rules = [{ name: 'multiple', request: '01', responses: responses.map((bytes) => bytes.toString('hex')), delayMs: 5 }];
  const client = await connection(context, config);
  for (const id of ['link', 'other']) {
    await client.open(id);
    await client.send(frame(Buffer.from([1]), 42), id);
    await client.receive(frame(responses[0], 255, true));
    await client.receive(frame(responses[1], 0, true));
  }
});

test('a non-VCI project uses custom UUIDs, acknowledged writes, mapped little-endian fields and independent golden frames', async (context) => {
  const request = [
    { name: 'header', type: 'literal', hex: 'A1 B2' },
    { name: 'length', type: 'length', bytes: 1 },
    { name: 'sequence', type: 'uint', bytes: 2, endian: 'le', source: 'counter', initial: 0x1234 },
    { name: 'body', type: 'body' },
    { name: 'check', type: 'checksum', algorithm: 'sum8', from: 'body' },
    { name: 'end', type: 'literal', hex: '0D 0A' },
  ];
  const response = structuredClone(request);
  response[0].hex = 'C3 D4';
  response[2] = { name: 'ack', type: 'uint', bytes: 2, endian: 'le', source: 'request', field: 'sequence', add: 1 };
  const config = { version: 2, project: { ...fixture.project, name: 'Custom SUM8', serviceUuid: '12345678',
    writeCharacteristicUuid: '2a012345-6789-4abc-8def-0123456789ab', notifyCharacteristicUuid: 'AB01', writeProperties: 8, chunkSize: 3 },
  protocol: { name: 'Custom framing', request, response }, scenario: { mode: 'rules' },
  groups: [{ name: 'Bodies', matchType: 'hex', responseTypes: ['text'], rules: [{ name: 'literal UTF-8', request: '00 FF 0D', responses: ['好'] }] }] };
  const client = await connection(context, config);
  await client.rpc('scan.start', { scanId: 'custom', serviceUuids: ['12345678'] });
  const advert = await client.event();
  assert.equal(advert.name, 'Custom SUM8');
  assert.deepEqual(advert.serviceUuids, ['12345678-0000-1000-8000-00805f9b34fb']);
  await client.open('link');
  const { services } = await client.rpc('discover', { connectionId: 'link' });
  assert.deepEqual(services, [{ uuid: '12345678-0000-1000-8000-00805f9b34fb', characteristics: [
    { uuid: '0000ab01-0000-1000-8000-00805f9b34fb', properties: 18 },
    { uuid: config.project.writeCharacteristicUuid, properties: 8 },
  ] }]);
  const target = { connectionId: 'link', serviceUuid: config.project.serviceUuid, characteristicUuid: config.project.writeCharacteristicUuid };
  const goldenRequest = Buffer.from('a1b203341200ff0d0c0d0a', 'hex');
  await assert.rejects(client.rpc('write', { ...target, withResponse: false, value: goldenRequest.toString('base64') }), /Unsupported write type/);
  await assert.rejects(client.rpc('write', { ...target, characteristicUuid: 'FFFF', withResponse: true, value: goldenRequest.toString('base64') }), /Unknown characteristic/);
  await assert.rejects(client.rpc('write', { ...target, withResponse: true, value: Buffer.alloc(513).toString('base64') }), /Invalid value/);
  for (let offset = 0; offset < goldenRequest.length; offset += 2) await client.rpc('write', { ...target, withResponse: true,
    value: goldenRequest.subarray(offset, offset + 2).toString('base64') });
  await client.receive(Buffer.from('c3d4033512e5a5bd470d0a', 'hex'));
  await client.rpc('write', { ...target, withResponse: true, value: Buffer.from('a1b203ffff00ff0d0c0d0a', 'hex').toString('base64') });
  await client.receive(Buffer.from('c3d4030000e5a5bd470d0a', 'hex'));
  assert.equal(client.bridge.snapshot().traffic.filter(({ action }) => action === 'mock.hit').length, 2);
});

for (const longDirection of ['request', 'response']) test(`actual WS accepts a long ${longDirection} with a narrower opposite length field`, async (context) => {
  const layout = (header, bytes) => [{ name: 'header', type: 'literal', hex: header },
    { name: 'length', type: 'length', bytes }, { name: 'body', type: 'body' },
    { name: 'check', type: 'checksum', algorithm: 'sum8', from: 'body' }, { name: 'end', type: 'literal', hex: '0D 0A' }];
  const request = longDirection === 'request' ? Buffer.alloc(700, 0xab) : Buffer.from([1]);
  const response = longDirection === 'response' ? Buffer.alloc(700, 0xcd) : Buffer.from('1020', 'hex');
  const config = { ...structuredClone(fixture), protocol: { name: 'Asymmetric SUM8', maxFrameLength: 2048,
    request: layout('A5', longDirection === 'request' ? 2 : 1), response: layout('5A', longDirection === 'response' ? 2 : 1) },
  groups: [{ name: 'Asymmetric bodies', matchType: 'hex', responseTypes: ['hex'], rules: [
    { name: 'exchange', request: request.toString('hex'), responses: [response.toString('hex')] },
  ] }] };
  const client = await connection(context, config);
  await client.open('link');
  const goldenRequest = longDirection === 'request' ? Buffer.concat([Buffer.from('a502bc', 'hex'), request, Buffer.from('940d0a', 'hex')]) :
    Buffer.from('a50101010d0a', 'hex');
  const goldenResponse = longDirection === 'response' ? Buffer.concat([Buffer.from('5a02bc', 'hex'), response, Buffer.from('8c0d0a', 'hex')]) :
    Buffer.from('5a021020300d0a', 'hex');
  await client.send(goldenRequest);
  await client.receive(goldenResponse);
  const [peer] = client.bridge.snapshot().sessions;
  client.bridge.notify(peer.id, 'link', 'hex', response.toString('hex'));
  await client.receive(goldenResponse);
  const preview = client.bridge.previewMock(JSON.stringify(config), 'hex', request.toString('hex'));
  assert.deepEqual(Buffer.from(preview.responses[0].packet.raw, 'base64'), goldenResponse);
});

test('the same body is exchanged over WS in different project envelopes without leaking protocol settings', async (context) => {
  const first = structuredClone(fixture);
  first.groups[0].rules = [{ name: 'shared body', request: '01', responses: ['10'] }];
  const fields = [{ name: 'header', type: 'literal', hex: 'A5' }, { name: 'length', type: 'length', bytes: 1 },
    { name: 'body', type: 'body' }, { name: 'crc', type: 'checksum', algorithm: 'sum8', from: 'body' },
    { name: 'end', type: 'literal', hex: '0D0A' }];
  const second = { ...structuredClone(first), protocol: { name: 'SUM8 envelope', request: fields, response: fields } };
  for (const [config, request, response] of [[first, frame(Buffer.from([1]), 37), frame(Buffer.from([0x10]), 37, true)],
    [second, Buffer.from('a50101010d0a', 'hex'), Buffer.from('a50110100d0a', 'hex')]]) {
    const client = await connection(context, config);
    await client.open('link');
    await client.send(request);
    await client.receive(response);
    await client.bridge.stop();
  }
});

test('project JSON, TXT body import and repeated tooling commands retain protocol and scene settings', () => {
  const json = JSON.stringify(fixture);
  const imported = importMock('json', exportMock('json', json));
  assert.deepEqual(imported.settings.protocol, fixture.protocol);
  assert.deepEqual(imported.settings.scenario, fixture.scenario);
  assert.throws(() => exportMock('text', json), /JSON/);
  const { groups, ...settings } = fixture;
  const plain = importMock('text', '[COMMAND]\nReq: 21 01\nAns: 61 01\n', 'body.txt', settings);
  assert.deepEqual(JSON.parse(plain.source).protocol, fixture.protocol);
  const tooling = importMock('text', '[BASIC SETTING]\n[COMMAND]\nReq: 21 01\nAns: 61 01 10\nReq: 21 01\nAns: 61 01 20\n', 'steps.txt', settings);
  const session = compileDesktopMock(tooling.source).createSession();
  assert.equal(session.handle(Buffer.from('2101', 'hex')).values[0], 'YQEQ');
  assert.equal(session.handle(Buffer.from('2101', 'hex')).values[0], 'YQEg');
  assert.throws(() => importMock('text', '[BASIC SETTING]\n[COMMAND]\nReq: 21 01\nAns: MN 61 01\n', 'dynamic.txt', settings), /无法解析/);
  assert.equal(importMock('text', '[COMMAND]\nReq: \nAns: \n', 'empty.txt', settings).groups[0].rules[0].request, '');
});
