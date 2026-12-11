import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compileMock, groupMock, payloadBytes } from './mock.mjs';

const text = (value) => ({ type: 'text', value });
const rule = (name, match, response) => ({ name, match, response });

test('Mock matches exact bytes and returns the first rule that matches', () => {
  const mock = compileMock(JSON.stringify([
    rule('ping', text('PING'), text('PONG')),
    rule('second ping', text('PING'), text('ignored')),
    rule('handshake', { type: 'hex', value: 'aa 01' }, { type: 'hex', value: 'AA 81 00' }),
  ]));
  assert.deepEqual(mock.match(Buffer.from('PING')), { name: 'ping', values: ['UE9ORw=='] });
  assert.deepEqual(mock.match(Buffer.from([0xaa, 0x01])), { name: 'handshake', values: ['qoEA'] });
  for (const command of ['ping', 'PING\n', 'PING EXTRA']) assert.equal(mock.match(Buffer.from(command)), null);
});

test('JSON matches all listed top-level fields with typed values and ignores extra fields', () => {
  const mock = compileMock(JSON.stringify([
    rule('admin', { type: 'json', value: { cmd: 'info', admin: true } }, text('admin')),
    rule('guest', { type: 'json', value: { cmd: 'info' } }, text('guest')),
  ]));
  assert.equal(mock.match(Buffer.from('{ "admin":true,"extra":1,"cmd":"info"}')).name, 'admin');
  assert.equal(mock.match(Buffer.from('{"admin":"true","cmd":"info"}')).name, 'guest');
  for (const invalid of ['{"cmd":"info"', '[{"cmd":"info"}]', '{"cmd":1}']) {
    assert.equal(mock.match(Buffer.from(invalid)), null);
  }
  assert.equal(mock.match(Buffer.concat([Buffer.from('{"cmd":"info","x":"'), Buffer.from([255]), Buffer.from('"}') ])), null);
});

test('Hex request wildcards ignore only selected bytes and an explicit variable-length tail', () => {
  const mock = compileMock(JSON.stringify([
    rule('CAN request', { type: 'hex', value: '08 FC 00 03 22 F1 90 ?? ?? ?? ??' }, text('VIN')),
    rule('variable data', { type: 'hex', value: '21 18 02 02 **' }, text('LICENSE')),
  ]));
  for (const padding of ['00000000', 'aaaaaaaa', '55ff7711']) {
    assert.equal(mock.match(Buffer.from('08fc000322f190' + padding, 'hex')).name, 'CAN request');
  }
  for (const different of ['08fc010322f19000000000', '08fc000322f19100000000', '08fc000322f190000000', '08fc000322f1900000000000']) {
    assert.equal(mock.match(Buffer.from(different, 'hex')), null);
  }
  for (const tail of ['', '00', 'abcd'.repeat(40)]) assert.equal(mock.match(Buffer.from('21180202' + tail, 'hex')).name, 'variable data');
  assert.equal(mock.match(Buffer.from('211802', 'hex')), null);
  assert.equal(mock.match(Buffer.from('21180203aabb', 'hex')), null);
});

test('Hex patterns keep rule order and reject malformed or unbounded conditions and wildcard replies', () => {
  const source = (pattern, response = text('OK')) => JSON.stringify([rule('pattern', { type: 'hex', value: pattern }, response)]);
  for (const pattern of ['2?', '?2', '21 ** 18', '21 ***', '**', '??', '?? **']) {
    assert.throws(() => compileMock(source(pattern)), /Hex/);
  }
  assert.throws(() => compileMock(source('21', { type: 'hex', value: '61 ??' })), /Hex/);
  assert.throws(() => compileMock(source('21 18 **'), { maxPayloadBytes: 1 }), /字节/);
  const bounded = compileMock(source('21 **'), { maxPayloadBytes: 2 });
  assert.equal(bounded.match(Buffer.from('210203', 'hex')), null);
  const ordered = compileMock(JSON.stringify([
    rule('first', { type: 'hex', value: '21 ??' }, text('FIRST')),
    rule('exact', { type: 'hex', value: '21 03' }, text('EXACT')),
  ]));
  assert.equal(ordered.match(Buffer.from('2103', 'hex')).name, 'first');
});

test('rule parser rejects malformed JSON, bad Hex, empty conditions, and oversized values', () => {
  assert.throws(() => compileMock('['), /JSON/);
  assert.throws(() => compileMock('{}'), /数组/);
  assert.throws(() => compileMock(JSON.stringify([rule('bad hex', { type: 'hex', value: 'a' }, text('OK'))])), /规则 1.*Hex/);
  assert.throws(() => compileMock(JSON.stringify([rule('empty', { type: 'json', value: {} }, text('OK'))])), /规则 1.*非空对象/);
  assert.throws(() => payloadBytes('text', '汉'.repeat(171)), /512/);
  const sequence = { name: 'sequence', match: text('PING') };
  assert.throws(() => compileMock(JSON.stringify([{ ...sequence, responses: [] }])), /需要 1–16 条响应/);
  assert.throws(() => compileMock(JSON.stringify([{ ...sequence, response: text('OK'), responses: [text('OK')] }])), /只能使用其中一个/);
});

test('group formats apply to every request and to each response position', () => {
  const groups = [{ name: 'Status', matchType: 'json', responseTypes: ['text', 'hex'], rules: [
    { name: 'status', request: { cmd: 'status' }, responses: ['OK', 'A0', 'A1'] },
    { name: 'health', request: { cmd: 'health' }, responses: ['UP', 'B0'] },
  ] }];
  const mock = compileMock(JSON.stringify({ groups }));
  assert.deepEqual(mock.match(Buffer.from('{"cmd":"status","extra":1}')).values, ['T0s=', 'oA==', 'oQ==']);
  assert.deepEqual(mock.match(Buffer.from('{"cmd":"health"}')).values, ['VVA=', 'sA==']);
  groups[0].matchType = ['json'];
  assert.throws(() => compileMock(JSON.stringify({ groups })), /分组 1.*匹配类型/);
});

test('grouping legacy rules preserves precedence across different match formats', () => {
  const command = '{"cmd":"status"}';
  const source = JSON.stringify([
    rule('ping', text('PING'), text('PONG')),
    rule('status fields', { type: 'json', value: { cmd: 'status' } }, text('OK')),
    rule('status exact', text(command), text('SECOND')),
  ]);
  const { groups } = groupMock(source);
  assert.deepEqual(groups.map((group) => group.rules.map(({ name }) => name)), [['ping'], ['status fields'], ['status exact']]);
  assert.deepEqual(compileMock(JSON.stringify({ groups })).match(Buffer.from(command)), compileMock(source).match(Buffer.from(command)));
});
