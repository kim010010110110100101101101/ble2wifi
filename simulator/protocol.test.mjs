import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { checksum, compileProtocol, protocolPresets } from './protocol.mjs';
import { compileMock } from './mock.mjs';

test('CRC implementations agree with published check values for 123456789', () => {
  const bytes = Buffer.from('123456789');
  assert.equal(checksum(bytes, { algorithm: 'crc8' }), 0xf4);
  assert.equal(checksum(bytes, { algorithm: 'crc16' }), 0x29b1);
  assert.equal(checksum(bytes, { algorithm: 'crc16', polynomial: 0x8005, initial: 0xffff, reflectIn: true, reflectOut: true, xorOut: 0 }), 0x4b37);
  assert.equal(checksum(bytes, { algorithm: 'crc32' }), 0xcbf43926);
});

test('VCI body fixtures reconstruct the exact recorded frames and stream at every boundary', () => {
  const codec = compileProtocol(protocolPresets().vci);
  const frames = readFileSync(new URL('../ios/demo/vci-smoke.txt', import.meta.url), 'utf8').trim().split('\n').map((text) => Buffer.from(text, 'hex'));
  for (const [index, frame] of frames.entries()) {
    const direction = index ? 'response' : 'request';
    const packet = codec.decode(direction, frame);
    assert.equal(packet.body.length, frame.length - 8);
    assert.deepEqual(codec.encode(direction, packet.body, { request: packet.fields, counters: { 'request:sequence': 1 } }).wire, frame);
    for (let split = 1; split < frame.length; split++) {
      const decoder = codec.createDecoder(direction);
      assert.deepEqual(decoder.feed(frame.subarray(0, split)), []);
      assert.deepEqual(decoder.feed(frame.subarray(split))[0].packet.body, packet.body);
      assert.equal(decoder.pendingBytes, 0);
    }
  }
});

test('delimiter escaping, checksum coverage and multiple frames survive arbitrary writes', () => {
  const fields = [{ name: 'header', type: 'literal', hex: '7E' }, { name: 'body', type: 'body' },
    { name: 'check', type: 'checksum', algorithm: 'xor8', from: 'body' }, { name: 'end', type: 'literal', hex: '7F' }];
  const profile = { name: 'Escaped', request: fields, response: fields, escape: { byte: 0x7d, xor: 0x20, bytes: [0x7d, 0x7e, 0x7f] } };
  const codec = compileProtocol(profile);
  const body = Buffer.from([0x7e, 0x7d, 0x7f]);
  const packet = codec.encode('request', body);
  assert.equal(packet.wire.toString('hex'), '7e7d5e7d5d7d5f7c7f');
  const decoder = codec.createDecoder();
  const received = [];
  for (const byte of Buffer.concat([packet.wire, packet.wire])) received.push(...decoder.feed(Buffer.from([byte])));
  assert.equal(received.length, 2);
  assert.deepEqual(received.map(({ packet }) => packet.body), [body, body]);
  const alternate = compileProtocol({ ...profile, escape: { ...profile.escape, xor: 1 } });
  assert.deepEqual(alternate.createDecoder().feed(alternate.encode('request', body).wire)[0].packet.body, body);
});

test('length modes, endian fields, counter wrap, reflected CRC and corrupt-frame recovery', () => {
  for (const count of ['body', 'frame', 'afterLength']) {
    const fields = [{ name: 'header', type: 'literal', hex: 'AA 55' },
      { name: 'length', type: 'length', bytes: 2, endian: 'le', count },
      { name: 'sequence', type: 'uint', bytes: 1, source: 'counter', initial: 255 },
      { name: 'body', type: 'body' },
      { name: 'crc', type: 'checksum', algorithm: 'crc16', endian: 'le', from: 'body', polynomial: 0x8005,
        initial: 0xffff, reflectIn: true, reflectOut: true }, { name: 'end', type: 'literal', hex: '0D 0A' }];
    const codec = compileProtocol({ name: count, request: fields, response: fields });
    const counters = {};
    const first = codec.encode('request', Buffer.from('123456789'), { counters });
    assert.equal(first.fields.sequence, 255);
    assert.equal(first.end.toString('hex'), '374b0d0a');
    assert.equal(first.fields.length, count === 'body' ? 9 : count === 'frame' ? 18 : 14);
    assert.equal(codec.encode('request', Buffer.from('123456789'), { counters }).fields.sequence, 0);
    const broken = Buffer.from(first.wire);
    broken[broken.length - 4] ^= 1;
    const results = codec.createDecoder().feed(Buffer.concat([broken, first.wire]));
    assert.match(results[0].error, /校验/);
    assert.deepEqual(results[1].packet.body, Buffer.from('123456789'));
  }
});

test('protocol validation rejects ambiguous framing and invalid algorithm parameters', () => {
  const body = { name: 'body', type: 'body' };
  assert.throws(() => compileProtocol({ name: 'bad', request: [body, body], response: [body] }), /名称|指令体/);
  assert.throws(() => compileProtocol({ name: 'bad', request: [{ name: 'head', type: 'literal', hex: 'AA' }, body], response: [body] }), /边界/);
  assert.throws(() => compileProtocol({ ...protocolPresets().vci, request: [...protocolPresets().vci.request.slice(0, -1),
    { name: 'check', type: 'checksum', algorithm: 'crc8', polynomial: 0x100 }] }), /polynomial/);
});

test('VCI payload preset separates message type and subcommand from the editable body', () => {
  const codec = compileProtocol(protocolPresets().vciBody);
  const [requestFrame, responseFrame] = readFileSync(new URL('../ios/demo/vci-smoke.txt', import.meta.url), 'utf8').trim().split('\n').map((hex) => Buffer.from(hex, 'hex'));
  const request = codec.decode('request', requestFrame);
  const response = codec.decode('response', responseFrame);
  assert.deepEqual(request.body, requestFrame.subarray(9, -1));
  assert.equal(request.fields.messageType, 0x21);
  assert.equal(request.fields.subcommand, 1);
  assert.equal(response.fields.messageType, 0x61);
  assert.deepEqual(codec.encode('response', response.body, { request: request.fields }).wire, responseFrame);
  const other = codec.encode('request', request.body, { counters: {} }).frame;
  other[7] = 0x22; other[other.length - 1] ^= 0x21 ^ 0x22;
  const decoded = codec.decode('request', other);
  assert.equal(codec.encode('response', response.body, { request: decoded.fields }).fields.messageType, 0x62);
});

test('optional request counter validation rejects jumps without advancing, and permits exact retries', () => {
  const profile = protocolPresets().vci;
  Object.assign(profile.request[2], { initial: 255, validate: true, allowRepeat: true });
  const codec = compileProtocol(profile);
  const decoder = codec.createDecoder();
  const body = Buffer.from('2101', 'hex');
  const frame = (sequence) => codec.encode('request', body, { counters: { 'request:sequence': sequence } }).wire;
  assert.equal(decoder.feed(frame(255))[0].packet.fields.sequence, 255);
  assert.ok(decoder.feed(frame(1))[0].error.includes('计数器'));
  assert.equal(decoder.feed(frame(0))[0].packet.fields.sequence, 0);
  assert.equal(decoder.feed(frame(0))[0].packet.fields.sequence, 0);
  assert.equal(decoder.feed(frame(1))[0].packet.fields.sequence, 1);
});

test('scenarios retain repeated bodies, isolate sessions, honor states and commit only valid responses', () => {
  const source = JSON.stringify({ groups: [{ name: 'Session', matchType: 'hex', responseTypes: ['hex'], rules: [
    { name: 'first', request: '01', responses: ['10'], nextState: 'ready' },
    { name: 'second', request: '01', responses: ['20'], when: 'ready' },
    { name: 'silent', request: '02', responses: [], noResponse: true },
  ] }] });
  const compiled = compileMock(source);
  const first = compiled.createSession({ mode: 'sequence' });
  const second = compiled.createSession({ mode: 'sequence' });
  assert.ok(first.handle(Buffer.from([2])).error);
  assert.throws(() => first.handle(Buffer.from([1]), () => { throw new Error('encode'); }), /encode/);
  assert.equal(first.step, 0);
  assert.equal(first.handle(Buffer.from([1])).name, 'first');
  assert.equal(first.handle(Buffer.from([1])).name, 'second');
  assert.equal(second.handle(Buffer.from([1])).name, 'first');
  assert.deepEqual(first.handle(Buffer.from([2])).values, []);
  assert.ok(first.handle(Buffer.from([1])).error);
});
