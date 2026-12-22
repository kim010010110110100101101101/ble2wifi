import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  validateValueSpec, evaluateValue, validateScalarSpec, evaluateScalar,
  valueSpecUsesPayload, scalarSpecUsesPayload, isRelativeScalar,
  getPath, setPath, hasPath, parseSource,
} from './values.mjs';

test('signed integer ops encode and decode from state, linkState and payload with range checks', () => {
  const state = { i8: -1, i16: -2, i32: -3, min16: -32768, min32: -2147483648, max32: 2147483647 };
  assert.equal(evaluateValue({ bytes: [{ i8: 'state.i8' }] }, { state }).toString('hex'), 'ff');
  assert.equal(evaluateValue({ bytes: [{ i16le: 'state.i16' }] }, { state }).toString('hex'), 'feff');
  assert.equal(evaluateValue({ bytes: [{ i16be: 'state.i16' }] }, { state }).toString('hex'), 'fffe');
  assert.equal(evaluateValue({ bytes: [{ i32le: 'state.i32' }] }, { state }).toString('hex'), 'fdffffff');
  assert.equal(evaluateValue({ bytes: [{ i32be: 'state.i32' }] }, { state }).toString('hex'), 'fffffffd');
  assert.equal(evaluateValue({ bytes: [{ i16le: 'state.min16' }] }, { state }).toString('hex'), '0080');
  assert.equal(evaluateValue({ bytes: [{ i32le: 'state.min32' }] }, { state }).toString('hex'), '00000080');
  assert.equal(evaluateValue({ bytes: [{ i32be: 'state.max32' }] }, { state }).toString('hex'), '7fffffff');

  assert.equal(evaluateScalar(validateScalarSpec({ i8: 'payload', offset: 0 }), { payload: Buffer.from([0xff]) }), -1);
  assert.equal(evaluateScalar(validateScalarSpec({ i16le: 'payload', offset: 0 }), { payload: Buffer.from('feff', 'hex') }), -2);
  assert.equal(evaluateScalar(validateScalarSpec({ i16be: 'payload', offset: 0 }), { payload: Buffer.from('fffe', 'hex') }), -2);
  assert.equal(evaluateScalar(validateScalarSpec({ i32le: 'payload', offset: 0 }), { payload: Buffer.from('00000080', 'hex') }), -2147483648);
  assert.equal(evaluateScalar(validateScalarSpec({ i32be: 'payload', offset: 0 }), { payload: Buffer.from('80000000', 'hex') }), -2147483648);
  assert.equal(evaluateScalar(validateScalarSpec({ i32le: 'payload', offset: 0 }), { payload: Buffer.from('ffffff7f', 'hex') }), 2147483647);
  assert.equal(evaluateScalar(validateScalarSpec({ i16le: 'state.i16' }), { state }), -2);
  assert.equal(evaluateScalar(validateScalarSpec({ i32be: 'link.n' }), { linkState: { n: -3 } }), -3);
  assert.equal(evaluateValue({ bytes: [{ i16be: 'link.n' }] }, { linkState: { n: -2 } }).toString('hex'), 'fffe');

  assert.throws(() => evaluateScalar(validateScalarSpec({ i8: 'state.x' }), { state: { x: 128 } }), /-128–127/);
  assert.throws(() => evaluateScalar(validateScalarSpec({ i8: 'state.x' }), { state: { x: -129 } }), /-128–127/);
  assert.throws(() => evaluateScalar(validateScalarSpec({ i16le: 'state.x' }), { state: { x: 32768 } }), /-32768–32767/);
  assert.throws(() => evaluateScalar(validateScalarSpec({ i16le: 'state.x' }), { state: { x: -32769 } }), /-32768–32767/);
  assert.throws(() => evaluateScalar(validateScalarSpec({ i32be: 'state.x' }), { state: { x: 2147483648 } }), /-2147483648–2147483647/);
  assert.throws(() => evaluateScalar(validateScalarSpec({ i32be: 'state.x' }), { state: { x: 1.5 } }), /整数/);
  assert.throws(() => evaluateScalar(validateScalarSpec({ i8: 'state.x' }), { state: { x: '5' } }), /整数/);
  assert.throws(() => evaluateValue({ bytes: [{ i8: 'state.x' }] }, { state: { x: 128 } }), /-128–127/);
  assert.throws(() => evaluateScalar(validateScalarSpec({ i8: 'payload', offset: 1 }), { payload: Buffer.from([1]) }), /越界/);

  assert.throws(() => validateScalarSpec({ i8: 'payload' }), /offset/);
  assert.throws(() => validateScalarSpec({ i8: 'state.x', offset: 0 }), /offset/);
  assert.throws(() => validateScalarSpec({ i8: 'state.x', u8: 'state.y' }), /不支持的属性/);
  assert.throws(() => validateValueSpec({ bytes: [{ i8: 'state.x', u8: 'state.y' }] }), /不支持的属性/);
  assert.equal(valueSpecUsesPayload(validateValueSpec({ bytes: [{ i8: 'payload', offset: 0 }] })), true);
  assert.equal(valueSpecUsesPayload(validateValueSpec({ bytes: [{ bytes: [{ i16be: 'payload', offset: 0 }] }] })), true);
  assert.equal(valueSpecUsesPayload(validateValueSpec({ bytes: [{ i16le: 'state.x' }] })), false);
  assert.equal(valueSpecUsesPayload(validateValueSpec({ bytes: [{ i32be: 'link.x' }] })), false);
  assert.equal(scalarSpecUsesPayload(validateScalarSpec({ i32be: 'payload', offset: 0 })), true);
  assert.equal(scalarSpecUsesPayload(validateScalarSpec({ i32be: 'link.x' })), false);
  assert.equal(scalarSpecUsesPayload(validateScalarSpec({ i16le: 'state.x' })), false);
});

test('float ops encode and decode finite numbers and reject non-finite values', () => {
  const state = { f: 1.5, d: -2.25, small: 0.1 };
  assert.equal(evaluateValue({ bytes: [{ f32le: 'state.f' }] }, { state }).toString('hex'), '0000c03f');
  assert.equal(evaluateValue({ bytes: [{ f32be: 'state.f' }] }, { state }).toString('hex'), '3fc00000');
  assert.equal(evaluateValue({ bytes: [{ f64le: 'state.f' }] }, { state }).toString('hex'), '000000000000f83f');
  assert.equal(evaluateValue({ bytes: [{ f64be: 'state.f' }] }, { state }).toString('hex'), '3ff8000000000000');
  assert.equal(evaluateValue({ bytes: [{ f64le: 'state.d' }] }, { state }).toString('hex'), '00000000000002c0');
  assert.equal(evaluateValue({ bytes: [{ f64be: 'state.d' }] }, { state }).toString('hex'), 'c002000000000000');
  const f32 = evaluateValue({ bytes: [{ f32le: 'state.small' }] }, { state });
  assert.equal(f32.toString('hex'), 'cdcccc3d');
  assert.equal(evaluateScalar(validateScalarSpec({ f32le: 'payload', offset: 0 }), { payload: f32 }), Math.fround(0.1));

  assert.equal(evaluateScalar(validateScalarSpec({ f32le: 'payload', offset: 0 }), { payload: Buffer.from('0000c03f', 'hex') }), 1.5);
  assert.equal(evaluateScalar(validateScalarSpec({ f32be: 'payload', offset: 0 }), { payload: Buffer.from('3fc00000', 'hex') }), 1.5);
  assert.equal(evaluateScalar(validateScalarSpec({ f64le: 'payload', offset: 0 }), { payload: Buffer.from('000000000000f83f', 'hex') }), 1.5);
  assert.equal(evaluateScalar(validateScalarSpec({ f64be: 'payload', offset: 0 }), { payload: Buffer.from('3ff8000000000000', 'hex') }), 1.5);
  assert.equal(evaluateScalar(validateScalarSpec({ f32be: 'link.temp' }), { linkState: { temp: 2.5 } }), 2.5);
  assert.equal(evaluateScalar(validateScalarSpec({ f64le: 'state.f' }), { state }), 1.5);
  assert.equal(evaluateValue({ bytes: [{ f32be: 'link.temp' }] }, { linkState: { temp: 2.5 } }).toString('hex'), '40200000');

  for (const bad of [NaN, Infinity, -Infinity, '1.5', null]) {
    assert.throws(() => evaluateScalar(validateScalarSpec({ f32le: 'state.x' }), { state: { x: bad } }), /有限数字/, String(bad));
    assert.throws(() => evaluateValue({ bytes: [{ f64be: 'state.x' }] }, { state: { x: bad } }), /有限数字/, String(bad));
  }
  assert.throws(() => evaluateScalar(validateScalarSpec({ f32le: 'state.x' }), { state: { x: 1e39 } }), /f32/);
  assert.throws(() => evaluateScalar(validateScalarSpec({ f32le: 'payload', offset: 0 }), { payload: Buffer.from('0000c07f', 'hex') }), /非有限/);
  assert.throws(() => evaluateScalar(validateScalarSpec({ f32be: 'payload', offset: 0 }), { payload: Buffer.from('7f800000', 'hex') }), /非有限/);
  assert.throws(() => evaluateScalar(validateScalarSpec({ f64le: 'payload', offset: 0 }), { payload: Buffer.from('000000000000f07f', 'hex') }), /非有限/);
  assert.throws(() => validateScalarSpec({ f32le: 'payload' }), /offset/);
  assert.throws(() => validateScalarSpec({ f64be: 'state.x', offset: 0 }), /offset/);
  assert.equal(valueSpecUsesPayload(validateValueSpec({ bytes: [{ f64be: 'payload', offset: 0 }] })), true);
  assert.equal(valueSpecUsesPayload(validateValueSpec({ bytes: [{ f32le: 'link.x' }] })), false);
  assert.equal(scalarSpecUsesPayload(validateScalarSpec({ f64le: 'payload', offset: 0 })), true);
  assert.equal(scalarSpecUsesPayload(validateScalarSpec({ f32be: 'state.x' })), false);
});

test('bits ScalarSpec extracts little-endian bit fields from state, linkState and payload', () => {
  assert.equal(evaluateScalar(validateScalarSpec({ bits: 'state.flags', bitOffset: 2, width: 3 }), { state: { flags: 0b10110100 } }), 5);
  assert.equal(evaluateScalar(validateScalarSpec({ bits: 'state.reg.flags', bitOffset: 4, width: 8 }), { state: { reg: { flags: 0xabcd } } }), 0xbc);
  assert.equal(evaluateScalar(validateScalarSpec({ bits: 'state.flags', width: 4 }), { state: { flags: 0xb4 } }), 4);
  assert.equal(evaluateScalar(validateScalarSpec({ bits: 'link.flags', bitOffset: 1, width: 2 }), { linkState: { flags: 0b1101 } }), 2);
  assert.equal(evaluateScalar(validateScalarSpec({ bits: 'payload', offset: 0, bitOffset: 4, width: 8 }), { payload: Buffer.from([0x12, 0x34]) }), 0x41);
  assert.equal(evaluateScalar(validateScalarSpec({ bits: 'payload', offset: 1, bitOffset: 2, width: 3 }), { payload: Buffer.from([0x00, 0xb4]) }), 5);
  assert.equal(evaluateScalar(validateScalarSpec({ bits: 'payload', offset: 0, width: 32 }), { payload: Buffer.from('ffffffff', 'hex') }), 0xffffffff);
  assert.equal(evaluateScalar(validateScalarSpec({ bits: 'payload', offset: 0, bitOffset: 7, width: 32 }), { payload: Buffer.from([0xff, 0xff, 0xff, 0xff, 0x01]) }), 0x3ffffff);
  assert.deepEqual(validateScalarSpec({ bits: 'state.flags', width: 4 }), { bits: 'state.flags', bitOffset: 0, width: 4 });
  assert.equal(scalarSpecUsesPayload(validateScalarSpec({ bits: 'payload', offset: 0, width: 4 })), true);
  assert.equal(scalarSpecUsesPayload(validateScalarSpec({ bits: 'state.flags', width: 4 })), false);
  assert.equal(scalarSpecUsesPayload(validateScalarSpec({ bits: 'link.flags', width: 4 })), false);

  const invalid = [
    [{ bits: 'state.flags', width: 4, offset: 0 }, /offset/],
    [{ bits: 'link.flags', width: 4, offset: 0 }, /offset/],
    [{ bits: 'payload', width: 4 }, /offset/],
    [{ bits: 'state.flags' }, /width/],
    [{ bits: 'state.flags', width: 0 }, /width/],
    [{ bits: 'state.flags', width: 33 }, /width/],
    [{ bits: 'state.flags', width: 4, bitOffset: 8 }, /bitOffset/],
    [{ bits: 'state.flags', width: 4, bitOffset: -1 }, /bitOffset/],
    [{ bits: 'state.flags', width: 4, extra: true }, /不支持的属性/],
    [{ bits: 'bogus', width: 4 }, /数据源/],
    [{ bits: 'state.__proto__', width: 4 }, /不允许/],
    [{ bits: 'state.a..b', width: 4 }, /空段/],
  ];
  for (const [spec, pattern] of invalid) assert.throws(() => validateScalarSpec(spec), pattern, JSON.stringify(spec));

  assert.throws(() => evaluateScalar(validateScalarSpec({ bits: 'state.flags', width: 4 }), { state: { flags: -1 } }), /非负整数/);
  assert.throws(() => evaluateScalar(validateScalarSpec({ bits: 'state.flags', width: 4 }), { state: { flags: 1.5 } }), /非负整数/);
  assert.throws(() => evaluateScalar(validateScalarSpec({ bits: 'state.flags', width: 4 }), { state: {} }), /缺少字段/);
  assert.throws(() => evaluateScalar(validateScalarSpec({ bits: 'payload', offset: 0, width: 9 }), { payload: Buffer.from([1]) }), /越界/);
  assert.throws(() => evaluateScalar(validateScalarSpec({ bits: 'payload', offset: 0, width: 4 }), {}), /没有 payload/);
  assert.throws(() => evaluateScalar({ bits: 'payload', width: 4 }, { payload: Buffer.from([1]) }), /offset/);
  assert.throws(() => evaluateScalar(validateScalarSpec({ bits: 'link.flags', width: 4 }), { linkState: {} }), /linkState 缺少字段 flags/);
});

test('nested path helpers get/set/hasPath create safe plain objects and reject prototype pollution', () => {
  const root = { a: { b: 1 }, keep: true };
  assert.equal(getPath(root, 'a.b'), 1);
  assert.equal(getPath(root, 'a.b.c'), undefined);
  assert.equal(getPath(root, 'missing'), undefined);
  assert.equal(getPath(undefined, 'a.b'), undefined);
  assert.equal(getPath({ a: null }, 'a.b'), undefined);
  assert.equal(getPath({ list: [{ v: 3 }] }, 'list.0.v'), 3);
  assert.equal(hasPath(root, 'a.b'), true);
  assert.equal(hasPath(root, 'a.c'), false);
  assert.equal(hasPath(undefined, 'a'), false);

  const target = { keep: 1 };
  assert.equal(setPath(target, 'a.b.c', 7), target);
  assert.deepEqual(target, { keep: 1, a: { b: { c: 7 } } });
  setPath(target, 'a.b.d', 8);
  assert.deepEqual(target.a.b, { c: 7, d: 8 });
  setPath(target, 'a.b.c', 9);
  assert.equal(target.a.b.c, 9);
  assert.equal(getPath(target, 'a.b.d'), 8);
  assert.equal(hasPath(target, 'a.b.d'), true);

  for (const bad of ['__proto__.polluted', 'a.__proto__.polluted', 'constructor.prototype.polluted', 'a.prototype.x', 'a..b', '.a', 'a.', '']) {
    assert.throws(() => setPath({}, bad, 1), /路径|空段|不允许|非空/, bad);
  }
  assert.equal({}.polluted, undefined);
  assert.equal(Object.prototype.polluted, undefined);
  assert.throws(() => setPath({}, 'constructor.prototype.polluted', 1), /不允许/);
  assert.equal(Object.prototype.polluted, undefined);
  assert.throws(() => setPath({ a: 1 }, 'a.b', 2), /中间段.*不是普通对象/);
  assert.throws(() => setPath({ a: [] }, 'a.0', 2), /不是普通对象/);
  assert.throws(() => setPath([], 'a', 1), /普通对象根/);
  assert.throws(() => getPath({}, '__proto__.x'), /不允许/);
  assert.throws(() => hasPath({}, 'a..b'), /空段/);
  assert.equal(getPath({ 'a.b': 1 }, 'a.b'), undefined);
});

test('nested state and linkState sources work for extraction, ascii, scalar state/link forms and parseSource', () => {
  const ctx = {
    state: { a: { b: 0x1234, text: 'AB', flags: 0b1010 } },
    linkState: { a: { b: -2, text: 'CD' } },
    payload: Buffer.from([0x34, 0x12]),
  };
  assert.deepEqual(parseSource('state.a.b'), { type: 'state', key: 'a.b' });
  assert.deepEqual(parseSource('link.a.b'), { type: 'link', key: 'a.b' });
  assert.deepEqual(parseSource('payload'), { type: 'payload', key: 'payload' });
  assert.throws(() => parseSource('state..b'), /空段/);
  assert.throws(() => parseSource('state.__proto__.x'), /不允许/);
  assert.throws(() => parseSource('bogus'), /数据源/);

  assert.equal(evaluateScalar(validateScalarSpec({ u16le: 'state.a.b' }), ctx), 0x1234);
  assert.equal(evaluateScalar(validateScalarSpec({ i16le: 'link.a.b' }), ctx), -2);
  assert.equal(evaluateScalar(validateScalarSpec({ ascii: 'state.a.text' }), ctx), 'AB');
  assert.equal(evaluateScalar(validateScalarSpec({ ascii: 'link.a.text' }), ctx), 'CD');
  assert.equal(evaluateScalar(validateScalarSpec({ state: 'a.b' }), ctx), 0x1234);
  assert.equal(evaluateScalar(validateScalarSpec({ link: 'a.b' }), ctx), -2);
  assert.deepEqual(evaluateScalar(validateScalarSpec({ state: 'a' }), ctx), { b: 0x1234, text: 'AB', flags: 0b1010 });
  assert.deepEqual(evaluateScalar(validateScalarSpec({ link: 'a' }), ctx), { b: -2, text: 'CD' });
  assert.equal(evaluateValue({ bytes: [{ u16le: 'state.a.b' }, { i16le: 'link.a.b' }, { ascii: 'state.a.text' }] }, ctx).toString('hex'), '3412feff4142');
  assert.equal(evaluateValue({ bytes: [{ ascii: 'link.a.text', offset: 1 }] }, ctx).toString('hex'), '44');

  assert.throws(() => evaluateScalar(validateScalarSpec({ u8: 'state.a.missing' }), ctx), /状态缺少字段 a\.missing/);
  assert.throws(() => evaluateScalar(validateScalarSpec({ u8: 'link.a.missing' }), ctx), /linkState 缺少字段 a\.missing/);
  assert.throws(() => evaluateScalar(validateScalarSpec({ state: 'a.missing' }), ctx), /状态缺少字段 a\.missing/);
  assert.throws(() => evaluateScalar(validateScalarSpec({ link: 'a.missing' }), ctx), /linkState 缺少字段 a\.missing/);
  assert.throws(() => evaluateScalar(validateScalarSpec({ link: 'b' }), { state: { b: 1 }, linkState: {} }), /linkState 缺少字段 b/);
  assert.throws(() => evaluateScalar(validateScalarSpec({ state: 'b' }), { state: {}, linkState: { b: 1 } }), /状态缺少字段 b/);
  assert.throws(() => evaluateScalar(validateScalarSpec({ state: 'missing' }), { state: {} }), /状态缺少字段 missing/);
  assert.throws(() => evaluateScalar(validateScalarSpec({ u8: 'state.missing' }), { state: {} }), /状态缺少字段 missing/);
  assert.throws(() => validateScalarSpec({ state: 'a..b' }), /空段/);
  assert.throws(() => validateScalarSpec({ link: '__proto__.x' }), /不允许/);
  assert.throws(() => validateScalarSpec({ state: 'a', link: 'b' }), /state/);
  assert.equal(scalarSpecUsesPayload(validateScalarSpec({ state: 'a.b' })), false);
  assert.equal(scalarSpecUsesPayload(validateScalarSpec({ link: 'a.b' })), false);
  assert.equal(valueSpecUsesPayload(validateValueSpec({ bytes: [{ u16le: 'link.a.b' }] })), false);
});

test('if ScalarSpec deep-compares values, supports numeric comparisons, recursion and strict validation', () => {
  const run = (spec, ctx) => evaluateScalar(validateScalarSpec(spec), ctx);
  const equals = { if: { state: 'mode', equals: { kind: 'auto', level: 2 } }, then: 'yes', else: 'no' };
  assert.equal(run(equals, { state: { mode: { kind: 'auto', level: 2 } } }), 'yes');
  assert.equal(run(equals, { state: { mode: { level: 2, kind: 'auto' } } }), 'yes');
  assert.equal(run(equals, { state: { mode: { kind: 'auto', level: 3 } } }), 'no');
  assert.equal(run({ if: { state: 'x', equals: 1 }, then: 'num', else: 'other' }, { state: { x: '1' } }), 'other');
  assert.equal(run({ if: { state: 'x', notEquals: [1, 2] }, then: 'neq', else: 'eq' }, { state: { x: [1, 2] } }), 'eq');
  assert.equal(run({ if: { state: 'x', notEquals: [1, 2] }, then: 'neq', else: 'eq' }, { state: { x: [1, 3] } }), 'neq');
  assert.equal(run({ if: { state: 'x', equals: null }, then: 1, else: 0 }, { state: { x: null } }), 1);
  assert.equal(run({ if: { state: 'x', equals: 0 }, then: 1, else: 0 }, { state: { x: false } }), 0);

  assert.equal(run({ if: { state: 'n', gt: 10 }, then: 1, else: 0 }, { state: { n: 11 } }), 1);
  assert.equal(run({ if: { state: 'n', gt: 10 }, then: 1, else: 0 }, { state: { n: 10 } }), 0);
  assert.equal(run({ if: { state: 'n', gte: 10 }, then: 1, else: 0 }, { state: { n: 10 } }), 1);
  assert.equal(run({ if: { state: 'n', lt: 0 }, then: 1, else: 0 }, { state: { n: -1 } }), 1);
  assert.equal(run({ if: { state: 'n', lte: 0 }, then: 1, else: 0 }, { state: { n: 0 } }), 1);
  assert.equal(run({ if: { link: 'a.n', gte: 5 }, then: 'link', else: 'no' }, { linkState: { a: { n: 5 } } }), 'link');
  assert.equal(run({ if: { state: 'a.b', equals: 3 }, then: 'nested', else: 'no' }, { state: { a: { b: 3 } } }), 'nested');

  const nested = { if: { state: 'a', equals: 1 }, then: { if: { state: 'b', equals: 2 }, then: 'both', else: 'a-only' }, else: 'none' };
  assert.equal(run(nested, { state: { a: 1, b: 2 } }), 'both');
  assert.equal(run(nested, { state: { a: 1, b: 0 } }), 'a-only');
  assert.equal(run({ if: { state: 'ok', equals: true }, then: { $relative: { add: 1 } }, else: 0 }, { state: { ok: true }, current: 4 }), 5);
  assert.equal(run({ if: { state: 'ok', equals: true }, then: { u8: 'state.a' }, else: 0 }, { state: { ok: false, a: 9 } }), 0);

  const normalized = validateScalarSpec({ if: { state: 'x', equals: { a: [1] } }, then: 1, else: 2 });
  assert.deepEqual(normalized, { if: { state: 'x', equals: { a: [1] } }, then: 1, else: 2 });

  const invalid = [
    [{ if: { state: 'x', equals: 1 }, then: 1 }, /else/],
    [{ if: { state: 'x', equals: 1 }, else: 1 }, /then/],
    [{ if: { state: 'x', gt: '5' }, then: 1, else: 2 }, /有限数字/],
    [{ if: { state: 'x', gt: NaN }, then: 1, else: 2 }, /有限数字/],
    [{ if: { state: 'x' }, then: 1, else: 2 }, /equals/],
    [{ if: { state: 'x', equals: 1, gt: 2 }, then: 1, else: 2 }, /只能包含/],
    [{ if: { state: 'x', link: 'y', equals: 1 }, then: 1, else: 2 }, /只能包含/],
    [{ if: { equals: 1 }, then: 1, else: 2 }, /只能包含/],
    [{ if: { state: 'x', equals: 1, extra: 1 }, then: 1, else: 2 }, /不支持的属性/],
    [{ if: { state: 'x', equals: 1 }, then: 1, else: 2, extra: 3 }, /不支持的属性/],
    [{ if: { state: 'x', equals: 1 }, then: { now: false }, else: 2 }, /now/],
    [{ if: { state: 'x', equals: 1 }, then: 1, else: { random: { min: 2, max: 1 } } }, /min <= max/],
  ];
  for (const [spec, pattern] of invalid) assert.throws(() => validateScalarSpec(spec), pattern, JSON.stringify(spec));

  assert.throws(() => run({ if: { state: 'x', gt: 1 }, then: 1, else: 0 }, { state: { x: 'high' } }), /有限数字/);
  assert.throws(() => run({ if: { state: 'missing', equals: 1 }, then: 1, else: 0 }, { state: {} }), /状态缺少字段 missing/);
  assert.equal(scalarSpecUsesPayload(validateScalarSpec({ if: { state: 'x', equals: 1 }, then: { u8: 'payload', offset: 0 }, else: 0 })), true);
  assert.equal(scalarSpecUsesPayload(validateScalarSpec({ if: { state: 'x', equals: 1 }, then: 1, else: 0 })), false);
  assert.equal(scalarSpecUsesPayload(validateScalarSpec({ if: { state: 'x', equals: 1 }, then: 1, else: { bits: 'payload', offset: 0, width: 4 } })), true);
});

test('now ScalarSpec uses ctx.now (Date.now fallback), adds offset then mod', () => {
  const evalNow = (spec, ctx = {}) => evaluateScalar(validateScalarSpec(spec), ctx);
  assert.equal(evalNow({ now: true }, { now: 1700000000123 }), 1700000000123);
  assert.equal(evalNow({ now: true, offset: -123 }, { now: 1700000000123 }), 1700000000000);
  assert.equal(evalNow({ now: true, mod: 1000 }, { now: 1700000000123 }), 123);
  assert.equal(evalNow({ now: true, offset: 77, mod: 1000 }, { now: 1700000000123 }), 200);
  assert.equal(evalNow({ now: true, mod: 1000 }, { now: -1 }), 999);
  assert.equal(evalNow({ now: true, offset: 500, mod: 1000 }, { now: -1 }), 499);
  assert.equal(evalNow({ now: true, mod: 1 }, { now: 1700000000123 }), 0);
  assert.equal(Number.isInteger(evalNow({ now: true }, { now: 5 })), true);

  const before = Date.now();
  const stamped = evalNow({ now: true });
  const after = Date.now();
  assert.equal(Number.isInteger(stamped), true);
  assert.ok(stamped >= before && stamped <= after);

  assert.throws(() => evalNow({ now: true }, { now: 1.5 }), /整数毫秒/);
  assert.throws(() => evalNow({ now: true }, { now: '1000' }), /整数毫秒/);
  assert.throws(() => evalNow({ now: true, offset: 1.5 }, { now: 1000 }), /offset.*整数/);
  assert.throws(() => evalNow({ now: true, mod: 0 }, { now: 1000 }), /mod.*正整数/);
  assert.throws(() => evalNow({ now: true, mod: -5 }, { now: 1000 }), /mod.*正整数/);
  assert.throws(() => evalNow({ now: false }, { now: 1000 }), /now.*true/);
  assert.throws(() => evalNow({ now: true, other: 1 }, { now: 1000 }), /不支持的属性/);
  assert.deepEqual(validateScalarSpec({ now: true, offset: 5, mod: 10 }), { now: true, offset: 5, mod: 10 });
});

test('random ScalarSpec maps ctx.random() deterministically onto a closed integer range', () => {
  const evalRandom = (spec, random) => evaluateScalar(validateScalarSpec(spec), { random });
  const spec = { random: { min: 10, max: 13 } };
  assert.equal(evalRandom(spec, () => 0), 10);
  assert.equal(evalRandom(spec, () => 0.2499), 10);
  assert.equal(evalRandom(spec, () => 0.25), 11);
  assert.equal(evalRandom(spec, () => 0.5), 12);
  assert.equal(evalRandom(spec, () => 0.75), 13);
  assert.equal(evalRandom(spec, () => 0.999999), 13);
  assert.equal(evalRandom({ random: { min: -2, max: 2 } }, () => 0), -2);
  assert.equal(evalRandom({ random: { min: -2, max: 2 } }, () => 0.999999), 2);
  assert.equal(evalRandom({ random: { min: 7, max: 7 } }, () => 0.42), 7);

  const samples = [0, 0.25, 0.5, 0.75];
  let index = 0;
  const sequence = () => samples[index++];
  assert.deepEqual(samples.map(() => evalRandom(spec, sequence)), [10, 11, 12, 13]);

  assert.throws(() => evaluateScalar(validateScalarSpec(spec), {}), /ctx\.random/);
  assert.throws(() => evaluateScalar(validateScalarSpec(spec), { random: 0.5 }), /ctx\.random/);
  assert.throws(() => evalRandom(spec, () => 1), /\[0, 1\)/);
  assert.throws(() => evalRandom(spec, () => -0.1), /\[0, 1\)/);
  assert.throws(() => evalRandom(spec, () => NaN), /\[0, 1\)/);

  const invalid = [
    [{ random: { min: 2, max: 1 } }, /min <= max/],
    [{ random: { min: 1.5, max: 2 } }, /安全整数/],
    [{ random: { min: 1, max: '2' } }, /安全整数/],
    [{ random: { min: 1 } }, /安全整数/],
    [{ random: { min: 1, max: 2, step: 1 } }, /不支持的属性/],
    [{ random: 5 }, /random.*对象/],
    [{ random: { min: Number.MIN_SAFE_INTEGER, max: Number.MAX_SAFE_INTEGER } }, /范围过大/],
    [{ random: { min: 0, max: 1 }, extra: 1 }, /不支持的属性/],
  ];
  for (const [bad, pattern] of invalid) assert.throws(() => validateScalarSpec(bad), pattern, JSON.stringify(bad));
  assert.deepEqual(validateScalarSpec(spec), { random: { min: 10, max: 13 } });
});

test('$relative is the explicit canonical form while legacy { add } stays compatible and is preserved', () => {
  assert.equal(isRelativeScalar({ $relative: { add: 1 } }), true);
  assert.equal(isRelativeScalar({ add: 1 }), true);
  assert.equal(isRelativeScalar({ state: 'x' }), false);
  assert.equal(isRelativeScalar(5), false);

  assert.deepEqual(validateScalarSpec({ $relative: { add: 2, mod: 7 } }), { $relative: { add: 2, mod: 7 } });
  assert.deepEqual(validateScalarSpec({ $relative: { add: 2, min: -3, max: 5 } }), { $relative: { add: 2, min: -3, max: 5 } });
  assert.deepEqual(validateScalarSpec({ add: 2, mod: 7 }), { add: 2, mod: 7 });

  const run = (spec, current) => evaluateScalar(validateScalarSpec(spec), { current });
  assert.equal(run({ $relative: { add: 3 } }, 4), 7);
  assert.equal(run({ $relative: { add: 3, mod: 5 } }, 4), 2);
  assert.equal(run({ $relative: { add: -3, mod: 5 } }, 1), 3);
  assert.equal(run({ $relative: { add: -1, min: 0 } }, 0), 0);
  assert.equal(run({ $relative: { add: 5, max: 10 } }, 8), 10);
  assert.equal(run({ $relative: { add: -5, min: 1, max: 9 } }, 4), 1);
  for (const [add, current, extra] of [[3, 4, {}], [-3, 1, { mod: 5 }], [5, 8, { max: 10 }], [-5, 4, { min: 1, max: 9 }]]) {
    assert.equal(run({ $relative: { add, ...extra } }, current), run({ add, ...extra }, current));
  }

  assert.throws(() => run({ $relative: { add: 1 } }, undefined), /current/);
  assert.throws(() => evaluateScalar(validateScalarSpec({ $relative: { add: 1 } }), { current: 3.5 }), /current.*整数/);
  assert.throws(() => evaluateScalar(validateScalarSpec({ add: 1 }), {}), /current/);
  assert.throws(() => evaluateScalar(validateScalarSpec({ add: 1 }), { current: Number.MAX_SAFE_INTEGER }), /安全整数/);

  const invalid = [
    [{ $relative: { add: 1.5 } }, /add.*整数/],
    [{ $relative: { add: '1' } }, /add.*整数/],
    [{ $relative: { add: 1, mod: 0 } }, /mod.*正整数/],
    [{ $relative: { add: 1, mod: 2, min: 0 } }, /mod.*min/],
    [{ $relative: { add: 1, min: 10, max: 5 } }, /min <= max/],
    [{ $relative: { add: 1, other: 1 } }, /不支持的属性/],
    [{ $relative: { add: 1 }, extra: true }, /不支持的属性/],
    [{ $relative: 5 }, /对象/],
    [{ $relative: null }, /对象/],
    [{ $relative: { add: 1 }, add: 2 }, /不支持的属性/],
    [{ add: 1, $relative: { add: 2 } }, /不支持的属性/],
  ];
  for (const [spec, pattern] of invalid) assert.throws(() => validateScalarSpec(spec), pattern, JSON.stringify(spec));
  assert.throws(() => evaluateScalar({ $relative: { add: 1, mod: 0 } }, { current: 2 }), /mod.*正整数/);
});
