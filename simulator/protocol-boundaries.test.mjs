import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checksum, compileProtocol, protocolPresets } from './protocol.mjs';

const bytes = (hex) => Buffer.from(hex.replaceAll(' ', ''), 'hex');
const profile = (request, response = request, settings = {}) => ({ name: 'Acceptance', request, response, ...settings });

test('custom header, little-endian request field mapping, SUM8 and terminator match independent vectors', () => {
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
  const codec = compileProtocol(profile(request, response));
  const incoming = bytes('A1 B2 03 34 12 00 FF 0D 0C 0D 0A');
  assert.deepEqual(codec.encode('request', bytes('00 FF 0D')).wire, incoming);
  const decoded = codec.createDecoder().feed(incoming)[0].packet;
  assert.deepEqual(decoded.header, bytes('A1 B2 03 34 12'));
  assert.deepEqual(decoded.body, bytes('00 FF 0D'));
  assert.deepEqual(decoded.end, bytes('0C 0D 0A'));
  assert.deepEqual(codec.encode('response', Buffer.from('好'), { request: decoded.fields }).wire, bytes('C3 D4 03 35 12 E5 A5 BD 47 0D 0A'));
});

test('configurable checksum parameters agree with independent published variant check values', () => {
  const input = Buffer.from('123456789');
  const variants = [
    [{ algorithm: 'xor8' }, 0x31], [{ algorithm: 'sum8' }, 0xdd], [{ algorithm: 'sum16' }, 0x1dd],
    [{ algorithm: 'crc8', polynomial: 0x31, initial: 0, xorOut: 0, reflectIn: true, reflectOut: true }, 0xa1],
    [{ algorithm: 'crc8', polynomial: 0x1d, initial: 0xff, xorOut: 0xff, reflectIn: false, reflectOut: false }, 0x4b],
    [{ algorithm: 'crc16', polynomial: 0x1021, initial: 0, xorOut: 0, reflectIn: false, reflectOut: false }, 0x31c3],
    [{ algorithm: 'crc16', polynomial: 0x1021, initial: 0, xorOut: 0, reflectIn: true, reflectOut: true }, 0x2189],
    [{ algorithm: 'crc16', polynomial: 0x8005, initial: 0, xorOut: 0, reflectIn: true, reflectOut: true }, 0xbb3d],
    [{ algorithm: 'crc16', polynomial: 0x1021, initial: 0xffff, xorOut: 0xffff, reflectIn: true, reflectOut: true }, 0x906e],
    [{ algorithm: 'crc32', polynomial: 0x04c11db7, initial: 0xffffffff, xorOut: 0, reflectIn: false, reflectOut: false }, 0x0376e6e7],
  ];
  for (const [field, expected] of variants) assert.equal(checksum(input, field), expected, JSON.stringify(field));
});

test('empty body is accepted when the complete frame exactly fills its configured maximum', () => {
  const fields = [{ name: 'header', type: 'literal', hex: 'AA' }, { name: 'length', type: 'length', bytes: 1 },
    { name: 'body', type: 'body' }, { name: 'end', type: 'literal', hex: '55' }];
  const codec = compileProtocol(profile(fields, fields, { maxFrameLength: 3 }));
  const packet = codec.encode('request', Buffer.alloc(0));
  assert.deepEqual(packet.wire, bytes('AA 00 55'));
  assert.equal(codec.createDecoder().feed(packet.wire)[0].packet.body.length, 0);
  assert.throws(() => codec.encode('request', bytes('01')), /最大帧长/);
});

test('maximum full frame and length-field width limits are enforced independently of GATT fragments', () => {
  const fields = [{ name: 'header', type: 'literal', hex: 'EE' }, { name: 'length', type: 'length', bytes: 2 },
    { name: 'body', type: 'body' }, { name: 'check', type: 'checksum', algorithm: 'xor8', from: 'body' }];
  const codec = compileProtocol(profile(fields, fields, { maxFrameLength: 65536 }));
  const body = Buffer.alloc(65532, 0x5a);
  const wire = Buffer.concat([bytes('EE FF FC'), body, bytes('00')]);
  assert.deepEqual(codec.encode('request', body).wire, wire);
  const decoder = codec.createDecoder();
  const results = [];
  for (let offset = 0; offset < wire.length; offset += 512) results.push(...decoder.feed(wire.subarray(offset, offset + 512)));
  assert.equal(results.length, 1);
  assert.deepEqual(results[0].packet.body, body);
  assert.equal(decoder.pendingBytes, 0);
  assert.throws(() => codec.encode('request', Buffer.alloc(65533)), /最大帧长/);
  const narrow = structuredClone(fields); narrow[1].bytes = 1;
  const limited = compileProtocol(profile(narrow));
  assert.equal(limited.maxBodyLength, 255);
  assert.throws(() => limited.encode('request', Buffer.alloc(256)), /长度字段/);
});

test('request and response expose their own representable body limits', () => {
  const request = [{ name: 'length', type: 'length', bytes: 2 }, { name: 'body', type: 'body' }];
  const response = [{ name: 'length', type: 'length', bytes: 1 }, { name: 'body', type: 'body' }];
  const codec = compileProtocol(profile(request, response, { maxFrameLength: 4096 }));
  assert.equal(codec.requestBodyLimit, 4094);
  assert.equal(codec.responseBodyLimit, 255);
  assert.equal(codec.encode('request', Buffer.alloc(700)).body.length, 700);
  assert.equal(codec.encode('response', bytes('01')).body.length, 1);
});

test('counter corrections, negative steps and wrap obey the same rule during encode and stream validation', () => {
  const settings = protocolPresets().vci;
  Object.assign(settings.request[2], { initial: 2, step: -3, add: 5, validate: true });
  const codec = compileProtocol(settings);
  const decoder = codec.createDecoder();
  const counters = {};
  for (const expected of [7, 4, 1, 254]) {
    const encoded = codec.encode('request', bytes('21 01'), { counters });
    assert.equal(encoded.fields.sequence, expected);
    const result = decoder.feed(encoded.wire)[0];
    assert.equal(result.error, undefined);
    assert.equal(result.packet.fields.sequence, expected);
  }
});

test('fixed integer corrections are validated against their encoded value', () => {
  const fields = [{ name: 'tag', type: 'uint', bytes: 1, value: 250, add: 10 },
    { name: 'length', type: 'length', bytes: 1 }, { name: 'body', type: 'body' }];
  const codec = compileProtocol(profile(fields));
  const expected = bytes('04 01 AB');
  assert.deepEqual(codec.encode('request', bytes('AB')).wire, expected);
  assert.equal(codec.createDecoder().feed(expected)[0].packet.fields.tag, 4);
});

test('escaped length and checksum bytes survive every split position', () => {
  const fields = [{ name: 'header', type: 'literal', hex: '7E' }, { name: 'length', type: 'length', bytes: 1 },
    { name: 'body', type: 'body' }, { name: 'check', type: 'checksum', algorithm: 'xor8', from: 'body' },
    { name: 'end', type: 'literal', hex: '7F' }];
  const codec = compileProtocol(profile(fields, fields, { escape: { byte: 0x7d, xor: 0x20, bytes: [0x7d, 0x7e, 0x7f] } }));
  const body = Buffer.alloc(125, 0x7d);
  const wire = Buffer.concat([bytes('7E 7D 5D'), Buffer.from('7d5d'.repeat(125), 'hex'), bytes('7D 5D 7F')]);
  assert.deepEqual(codec.encode('request', body).wire, wire);
  for (let split = 1; split < wire.length; split++) {
    const decoder = codec.createDecoder();
    assert.deepEqual(decoder.feed(wire.subarray(0, split)), []);
    const result = decoder.feed(wire.subarray(split));
    assert.equal(result.length, 1);
    assert.deepEqual(result[0].packet.body, body);
  }
});

test('decoder resynchronizes noise while keeping an overlapping partial header', () => {
  const fields = [{ name: 'header', type: 'literal', hex: 'AA AA 55' }, { name: 'length', type: 'length', bytes: 1 },
    { name: 'body', type: 'body' }];
  const codec = compileProtocol(profile(fields));
  const decoder = codec.createDecoder();
  const first = decoder.feed(bytes('00 13 AA AA'));
  assert.equal(first.filter((entry) => entry.error).length, 1);
  assert.equal(decoder.pendingBytes, 2);
  const results = decoder.feed(bytes('55 02 10 20 AA AA 55 01 30'));
  assert.deepEqual(results.map(({ packet }) => packet.body), [bytes('10 20'), bytes('30')]);
  assert.equal(decoder.pendingBytes, 0);
});

test('delimiter protocols reject unescaped terminators and overlapping terminator prefixes in data', () => {
  const fields = [{ name: 'header', type: 'literal', hex: 'EE' }, { name: 'body', type: 'body' },
    { name: 'end', type: 'literal', hex: 'AB AB' }];
  const codec = compileProtocol(profile(fields));
  assert.throws(() => codec.encode('request', bytes('01 AB AB 02')), /结束符|定界/);
  assert.throws(() => codec.encode('request', bytes('01 AB')), /结束符|定界/);
});

test('invalid reserved names and ambiguous escape delimiters fail at configuration time', () => {
  const body = { name: 'body', type: 'body' };
  assert.throws(() => compileProtocol(profile([{ name: 'frameEnd', type: 'length', bytes: 1 }, body])), /保留|名称/);
  const fields = [{ name: 'header', type: 'literal', hex: 'AA' }, body, { name: 'end', type: 'literal', hex: '7D' }];
  assert.throws(() => compileProtocol(profile(fields, fields, { escape: { byte: 0x7d, xor: 0x20, bytes: [0x7d] } })), /结束符|转义/);
});
