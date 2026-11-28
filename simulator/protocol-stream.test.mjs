import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compileProtocol } from './protocol.mjs';

function random(seed) {
  let state = seed >>> 0;
  return () => {
    state ^= state << 13; state ^= state >>> 17; state ^= state << 5;
    return state >>> 0;
  };
}

test('72 protocol combinations retain full frames, bodies and counters across seeded fragmented and coalesced writes', () => {
  const sizes = [0, 1, 2, 19, 20, 21, 124, 125, 126, 127, 128, 255, 256, 511, 512];
  const widths = { xor8: 1, sum8: 1, sum16: 2, crc8: 1, crc16: 2, crc32: 4 };
  for (const count of ['body', 'frame', 'afterLength']) for (const endian of ['be', 'le']) {
    for (const [algorithm, width] of Object.entries(widths)) for (const escaped of [false, true]) {
      const label = `${count}/${endian}/${algorithm}/escape=${escaped}`;
      const fields = [
        { name: 'header', type: 'literal', hex: '7E AA' },
        { name: 'length', type: 'length', bytes: 2, count, endian, adjustment: 3 },
        { name: 'sequence', type: 'uint', bytes: 4, endian, source: 'counter', initial: 0xfffffffe, validate: true },
        { name: 'tag', type: 'uint', bytes: 1, value: 0x66 },
        { name: 'body', type: 'body' },
        { name: 'check', type: 'checksum', algorithm, from: 'body', endian },
        { name: 'end', type: 'literal', hex: '7F 0A' },
      ];
      const codec = compileProtocol({ name: label, maxFrameLength: 1024, request: fields, response: fields,
        ...(escaped ? { escape: { byte: 0x7d, xor: 0x20, bytes: [0x7d, 0x7e, 0x7f] } } : {}) });
      const next = random(0x4271);
      const counters = {};
      const packets = sizes.map((size, index) => {
        const body = Buffer.from(Array.from({ length: size }, () => next() % 256));
        const packet = codec.encode('request', body, { counters });
        const overhead = 11 + width;
        const expectedLength = size + (count === 'body' ? 0 : count === 'frame' ? overhead : overhead - 4) + 3;
        assert.equal(endian === 'le' ? packet.frame.readUInt16LE(2) : packet.frame.readUInt16BE(2), expectedLength, label);
        assert.equal(packet.fields.sequence, (0xfffffffe + index) % 0x100000000, label);
        assert.deepEqual(packet.body, body, label);
        return packet;
      });
      const decoder = codec.createDecoder();
      const stream = Buffer.concat(packets.map(({ wire }) => wire));
      const decoded = [];
      for (let offset = 0; offset < stream.length;) {
        const size = 1 + next() % 512;
        decoded.push(...decoder.feed(stream.subarray(offset, offset + size)));
        offset += size;
      }
      assert.equal(decoded.length, packets.length, label);
      assert.equal(decoder.pendingBytes, 0, label);
      for (const [index, result] of decoded.entries()) {
        assert.equal(result.error, undefined, label);
        assert.deepEqual(result.packet.wire, packets[index].wire, label);
        assert.deepEqual(result.packet.body, packets[index].body, label);
        assert.deepEqual(result.packet.fields, packets[index].fields, label);
      }
      const coalesced = codec.createDecoder().feed(stream);
      assert.deepEqual(coalesced.map(({ packet }) => packet.wire), packets.map(({ wire }) => wire), label);
    }
  }
});
