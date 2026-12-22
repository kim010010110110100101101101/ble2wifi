// ValueSpec / ScalarSpec for generic DeviceProfile v3.
// Compiled specs are JSON-serializable; evaluation receives
// { state, linkState, payload, current, now, random }.
import { isDeepStrictEqual } from 'node:util';

const NUMERIC_SPECS = {
  u8: { width: 1, kind: 'uint' },
  u16le: { width: 2, kind: 'uint', endian: 'le' },
  u16be: { width: 2, kind: 'uint', endian: 'be' },
  u32le: { width: 4, kind: 'uint', endian: 'le' },
  u32be: { width: 4, kind: 'uint', endian: 'be' },
  i8: { width: 1, kind: 'int' },
  i16le: { width: 2, kind: 'int', endian: 'le' },
  i16be: { width: 2, kind: 'int', endian: 'be' },
  i32le: { width: 4, kind: 'int', endian: 'le' },
  i32be: { width: 4, kind: 'int', endian: 'be' },
  f32le: { width: 4, kind: 'float', endian: 'le' },
  f32be: { width: 4, kind: 'float', endian: 'be' },
  f64le: { width: 8, kind: 'float', endian: 'le' },
  f64be: { width: 8, kind: 'float', endian: 'be' },
};
const NUMERIC_OP_NAMES = Object.keys(NUMERIC_SPECS);
const MAX_BUFFER = 1024 * 1024;
const FORBIDDEN_PATH_SEGMENTS = new Set(['__proto__', 'constructor', 'prototype']);
const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

function hexBuffer(value, label, allowEmpty = true) {
  if (typeof value !== 'string') throw new Error(label + ': Hex 必须是字符串');
  const hex = value.replace(/\s/g, '');
  if ((!hex && !allowEmpty) || hex.length % 2 || !/^[\da-f]*$/i.test(hex)) {
    throw new Error(label + ': Hex 必须由完整字节组成');
  }
  return Buffer.from(hex, 'hex');
}

function normalizeHex(value, label, allowEmpty = true) {
  const bytes = hexBuffer(value, label, allowEmpty);
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0').toUpperCase()).join(' ');
}

// Dot paths address nested JSON state. Segment validation runs before any
// property access so prototype-pollution keys and empty segments are rejected.
export function pathSegments(path, label = '路径') {
  if (typeof path !== 'string' || !path) throw new Error(label + ' 必须为非空字符串');
  const segments = path.split('.');
  for (const segment of segments) {
    if (!segment) throw new Error(label + ' 不能包含空段：' + path);
    if (FORBIDDEN_PATH_SEGMENTS.has(segment)) throw new Error(label + ' 包含不允许的字段名：' + segment);
  }
  return segments;
}

export function getPath(root, path) {
  const segments = pathSegments(path);
  let current = root;
  for (const segment of segments) {
    if (current === null || typeof current !== 'object' || !Object.hasOwn(current, segment)) return undefined;
    current = current[segment];
  }
  return current;
}

export function hasPath(root, path) {
  const segments = pathSegments(path);
  let current = root;
  for (const segment of segments) {
    if (current === null || typeof current !== 'object' || !Object.hasOwn(current, segment)) return false;
    current = current[segment];
  }
  return true;
}

// Create missing intermediate plain objects and assign the leaf in place. The
// returned root is the same object. Existing non-object intermediates are an
// error (never overwritten); defineProperty keeps assignment off prototypes.
export function setPath(root, path, value) {
  const segments = pathSegments(path);
  if (!isPlainObject(root)) throw new Error('setPath 需要普通对象根');
  let current = root;
  for (let index = 0; index < segments.length - 1; index += 1) {
    const segment = segments[index];
    if (Object.hasOwn(current, segment)) {
      const next = current[segment];
      if (!isPlainObject(next)) throw new Error('setPath 路径 ' + path + ' 的中间段 ' + segments.slice(0, index + 1).join('.') + ' 不是普通对象');
      current = next;
    } else {
      const created = {};
      Object.defineProperty(current, segment, { value: created, writable: true, enumerable: true, configurable: true });
      current = created;
    }
  }
  Object.defineProperty(current, segments[segments.length - 1], { value, writable: true, enumerable: true, configurable: true });
  return root;
}

export function parseSource(src, label = '数据源') {
  if (typeof src !== 'string' || !src) throw new Error(label + ' 缺少数据源');
  if (src === 'payload') return { type: 'payload', key: 'payload' };
  if (src.startsWith('state.') && src.length > 6) {
    const key = src.slice(6);
    pathSegments(key, label + ' 的 state 路径');
    return { type: 'state', key };
  }
  if (src.startsWith('link.') && src.length > 5) {
    const key = src.slice(5);
    pathSegments(key, label + ' 的 link 路径');
    return { type: 'link', key };
  }
  throw new Error(label + ' 的数据源必须为 state.<key>、link.<key> 或 payload');
}

function sourceString(source) {
  if (source.type === 'payload') return 'payload';
  return source.type + '.' + source.key;
}

function fieldPrefix(source) {
  return source.type === 'link' ? 'linkState 字段 ' : '状态字段 ';
}

function readSourceValue(ctx, source, label) {
  if (source.type === 'link') {
    const value = getPath(ctx.linkState, source.key);
    if (value === undefined) throw new Error(label + '：linkState 缺少字段 ' + source.key);
    return value;
  }
  const value = getPath(ctx.state, source.key);
  if (value === undefined) throw new Error(label + '：状态缺少字段 ' + source.key);
  return value;
}

function checkInt(n, label, min, max) {
  if (!Number.isInteger(n) || n < min || n > max) throw new Error(label + ' 必须为 ' + min + '–' + max + ' 的整数');
  return n;
}

function opOf(input) {
  return NUMERIC_OP_NAMES.find((key) => Object.hasOwn(input, key));
}

function numericRange(op) {
  const spec = NUMERIC_SPECS[op];
  if (spec.kind === 'uint') return [0, 2 ** (spec.width * 8) - 1];
  return [-(2 ** (spec.width * 8 - 1)), 2 ** (spec.width * 8 - 1) - 1];
}

function readBufferNumeric(buffer, op, offset, label) {
  const spec = NUMERIC_SPECS[op];
  if (!Number.isInteger(offset) || offset < 0 || offset + spec.width > buffer.length) {
    throw new Error(label + ' 读取 payload 越界（offset ' + offset + '，长度 ' + spec.width + '，实际 ' + buffer.length + '）');
  }
  let value;
  switch (op) {
    case 'u8': value = buffer.readUInt8(offset); break;
    case 'u16le': value = buffer.readUInt16LE(offset); break;
    case 'u16be': value = buffer.readUInt16BE(offset); break;
    case 'u32le': value = buffer.readUInt32LE(offset); break;
    case 'u32be': value = buffer.readUInt32BE(offset); break;
    case 'i8': value = buffer.readInt8(offset); break;
    case 'i16le': value = buffer.readInt16LE(offset); break;
    case 'i16be': value = buffer.readInt16BE(offset); break;
    case 'i32le': value = buffer.readInt32LE(offset); break;
    case 'i32be': value = buffer.readInt32BE(offset); break;
    case 'f32le': value = buffer.readFloatLE(offset); break;
    case 'f32be': value = buffer.readFloatBE(offset); break;
    case 'f64le': value = buffer.readDoubleLE(offset); break;
    case 'f64be': value = buffer.readDoubleBE(offset); break;
    default: throw new Error(label + ' 不支持数值类型 ' + op);
  }
  if (spec.kind === 'float' && !Number.isFinite(value)) throw new Error(label + ' 读取到非有限浮点数');
  return value;
}

function encodeNumeric(op, value) {
  const spec = NUMERIC_SPECS[op];
  const out = Buffer.alloc(spec.width);
  switch (op) {
    case 'u8': out.writeUInt8(value, 0); break;
    case 'u16le': out.writeUInt16LE(value, 0); break;
    case 'u16be': out.writeUInt16BE(value, 0); break;
    case 'u32le': out.writeUInt32LE(value, 0); break;
    case 'u32be': out.writeUInt32BE(value, 0); break;
    case 'i8': out.writeInt8(value, 0); break;
    case 'i16le': out.writeInt16LE(value, 0); break;
    case 'i16be': out.writeInt16BE(value, 0); break;
    case 'i32le': out.writeInt32LE(value, 0); break;
    case 'i32be': out.writeInt32BE(value, 0); break;
    case 'f32le': out.writeFloatLE(value, 0); break;
    case 'f32be': out.writeFloatBE(value, 0); break;
    case 'f64le': out.writeDoubleLE(value, 0); break;
    case 'f64be': out.writeDoubleBE(value, 0); break;
    default: throw new Error('不支持的数值类型 ' + op);
  }
  return out;
}

// Numeric source extraction shared by ValueSpec byte items and ScalarSpec ops.
// State/link values keep JS number semantics (signed ints, finite floats).
function numericFromSource(op, src, offset, ctx, label) {
  const spec = NUMERIC_SPECS[op];
  if (src === 'payload') {
    if (offset === undefined) throw new Error(label + ' 读取 payload 必须指定 offset');
    if (!Buffer.isBuffer(ctx.payload)) throw new Error(label + '：当前事件没有 payload');
    return readBufferNumeric(ctx.payload, op, offset, label);
  }
  const source = parseSource(src, label);
  const value = readSourceValue(ctx, source, label);
  if (spec.kind === 'float') {
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      throw new Error(label + '：' + fieldPrefix(source) + src + ' 必须为有限数字');
    }
    if (spec.width === 4 && !Number.isFinite(Math.fround(value))) {
      throw new Error(label + '：' + fieldPrefix(source) + src + ' 超出 f32 有限范围');
    }
    return value;
  }
  const [min, max] = numericRange(op);
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
    throw new Error(label + '：' + fieldPrefix(source) + src + ' 必须为 ' + min + '–' + max + ' 的整数');
  }
  return value;
}

function normalizeNumeric(input, label) {
  const op = opOf(input);
  if (!op) return null;
  const allowed = new Set([op, 'offset']);
  if (Object.keys(input).some((key) => !allowed.has(key))) throw new Error(label + ' 的整数字段包含不支持的属性');
  const source = parseSource(input[op], label);
  const out = { [op]: sourceString(source) };
  if (source.type === 'payload') {
    if (input.offset === undefined) throw new Error(label + ' 读取 payload 必须指定 offset');
    out.offset = checkInt(input.offset, label + '.offset', 0, MAX_BUFFER);
  } else if (input.offset !== undefined) {
    throw new Error(label + ' 读取 state 时不支持 offset');
  }
  return out;
}

function normalizeAscii(input, label) {
  if (!Object.hasOwn(input, 'ascii')) return null;
  const allowed = new Set(['ascii', 'offset', 'length']);
  if (Object.keys(input).some((key) => !allowed.has(key))) throw new Error(label + ' 的 ascii 字段包含不支持的属性');
  const source = parseSource(input.ascii, label);
  const out = { ascii: sourceString(source) };
  if (source.type === 'payload' && input.offset === undefined) throw new Error(label + ' 读取 payload 必须指定 offset');
  if (input.offset !== undefined) out.offset = checkInt(input.offset, label + '.offset', 0, MAX_BUFFER);
  if (input.length !== undefined) out.length = checkInt(input.length, label + '.length', 1, 65535);
  return out;
}

function normalizeByteItem(input, label) {
  if (Number.isInteger(input)) {
    if (input < 0 || input > 255) throw new Error(label + ' 需要 0–255 的整数或字段对象');
    return input;
  }
  if (!isPlainObject(input)) throw new Error(label + ' 需要 0–255 的整数或字段对象');
  if (Object.hasOwn(input, 'bytes')) {
    if (Object.keys(input).length !== 1 || !Array.isArray(input.bytes)) throw new Error(label + ' 嵌套 bytes 只能包含 bytes 数组');
    return { bytes: normalizeByteItems(input.bytes, label + '.bytes') };
  }
  const numeric = normalizeNumeric(input, label);
  if (numeric) return numeric;
  const ascii = normalizeAscii(input, label);
  if (ascii) return ascii;
  throw new Error(label + ' 需要整数、u8/u16le/u16be/u32le/u32be、i8/i16le/i16be/i32le/i32be、f32le/f32be/f64le/f64be、ascii 或嵌套 bytes 对象');
}

function normalizeByteItems(items, label) {
  if (!Array.isArray(items)) throw new Error(label + ' 必须为数组');
  if (items.length > 65536) throw new Error(label + ' 过长');
  return items.map((item, index) => normalizeByteItem(item, label + '[' + index + ']'));
}

export function validateValueSpec(input, label = 'ValueSpec') {
  if (typeof input === 'string') return normalizeHex(input, label);
  if (!isPlainObject(input)) throw new Error(label + ' 需要 Hex 字符串或 { text | payload | bytes } 对象');
  const keys = Object.keys(input);
  if (keys.length !== 1) throw new Error(label + ' 必须且只能包含 text、payload 或 bytes 之一');
  if (keys[0] === 'text') {
    if (typeof input.text !== 'string') throw new Error(label + '.text 必须是字符串');
    if (Buffer.byteLength(input.text, 'utf8') > MAX_BUFFER) throw new Error(label + '.text 过长');
    return { text: input.text };
  }
  if (keys[0] === 'payload') {
    if (input.payload !== true) throw new Error(label + '.payload 只能为 true');
    return { payload: true };
  }
  if (keys[0] === 'bytes') return { bytes: normalizeByteItems(input.bytes, label + '.bytes') };
  throw new Error(label + ' 只能包含 text、payload 或 bytes');
}

export const compileValueSpec = validateValueSpec;

// True when a compiled ValueSpec can read the current write payload.
// Such specs are only meaningful for rule notifications; char/initial/read/stream
// values are evaluated outside a write event and must not depend on payload.
export function valueSpecUsesPayload(spec) {
  if (!isPlainObject(spec)) return false;
  if (spec.payload === true) return true;
  if (Array.isArray(spec.bytes)) return spec.bytes.some(byteItemUsesPayload);
  return NUMERIC_OP_NAMES.some((op) => spec[op] === 'payload') || spec.ascii === 'payload';
}

function byteItemUsesPayload(item) {
  if (!isPlainObject(item)) return false;
  if (Array.isArray(item.bytes)) return item.bytes.some(byteItemUsesPayload);
  return NUMERIC_OP_NAMES.some((op) => item[op] === 'payload') || item.ascii === 'payload';
}

function asciiBuffer(src, offset, length, ctx, label) {
  if (src === 'payload') {
    if (offset === undefined) throw new Error(label + ' 读取 payload 必须指定 offset');
    if (!Buffer.isBuffer(ctx.payload)) throw new Error(label + '：当前事件没有 payload');
    if (!Number.isInteger(offset) || offset < 0 || offset > ctx.payload.length) throw new Error(label + ' 读取 payload 越界');
    if (length !== undefined && offset + length > ctx.payload.length) throw new Error(label + ' 读取 payload 越界');
    const bytes = ctx.payload.subarray(offset, length === undefined ? ctx.payload.length : offset + length);
    if (bytes.some((byte) => byte > 0x7f)) throw new Error(label + ' 读取到非 ASCII 字节');
    return bytes;
  }
  const source = parseSource(src, label);
  const value = readSourceValue(ctx, source, label);
  if (typeof value !== 'string') throw new Error(label + ' 需要 ASCII 字符串状态');
  for (const char of value) if (char.codePointAt(0) > 0x7f) throw new Error(label + ' 只能编码 ASCII 字符');
  const start = offset ?? 0;
  const text = length === undefined ? value.slice(start) : value.slice(start, start + length);
  return Buffer.from(text, 'ascii');
}

function evaluateByteItem(item, ctx, label) {
  if (Number.isInteger(item)) return Buffer.from([item]);
  if (isPlainObject(item) && Array.isArray(item.bytes)) return evaluateValueInternal(item, ctx, label);
  const op = opOf(item);
  if (op) {
    const value = numericFromSource(op, item[op], item.offset, ctx, label);
    return encodeNumeric(op, value);
  }
  if (Object.hasOwn(item, 'ascii')) return asciiBuffer(item.ascii, item.offset, item.length, ctx, label);
  throw new Error(label + ' 包含无效字节项');
}

function evaluateValueInternal(spec, ctx, label) {
  if (typeof spec === 'string') return hexBuffer(spec, label);
  if (isPlainObject(spec) && Object.hasOwn(spec, 'text')) return Buffer.from(spec.text, 'utf8');
  if (isPlainObject(spec) && spec.payload === true) {
    if (!Buffer.isBuffer(ctx.payload)) throw new Error(label + '：当前事件没有 payload');
    return Buffer.from(ctx.payload);
  }
  if (isPlainObject(spec) && Array.isArray(spec.bytes)) {
    return Buffer.concat(spec.bytes.map((item) => evaluateByteItem(item, ctx, label)));
  }
  throw new Error(label + ' 无效');
}

export function evaluateValue(spec, ctx = {}) {
  return evaluateValueInternal(spec, isPlainObject(ctx) ? ctx : {}, 'ValueSpec');
}

// Relative ScalarSpec: { $relative: { add, mod?, min?, max? } } (canonical) or the
// legacy { add, mod?, min?, max? }. It is only meaningful when a target state key
// is known (rule set / stream set); evaluateScalar requires the current value via
// ctx.current and never reads state implicitly by key.
const RELATIVE_SCALAR_KEYS = new Set(['add', 'mod', 'min', 'max']);

export function isRelativeScalar(spec) {
  return isPlainObject(spec) && (Object.hasOwn(spec, '$relative') || Object.hasOwn(spec, 'add'));
}

function normalizeRelativeFields(fields, label) {
  if (!isPlainObject(fields)) throw new Error(label + ' 必须为 { add, mod?, min?, max? } 对象');
  for (const key of Object.keys(fields)) {
    if (!RELATIVE_SCALAR_KEYS.has(key)) throw new Error(label + ' 的相对 ScalarSpec 包含不支持的属性：' + key);
  }
  if (!Number.isSafeInteger(fields.add)) throw new Error(label + '.add 必须为整数（安全整数范围内）');
  const out = { add: fields.add };
  if (fields.mod !== undefined) {
    if (!Number.isSafeInteger(fields.mod) || fields.mod < 1) throw new Error(label + '.mod 必须为正整数（安全整数范围内）');
    out.mod = fields.mod;
  }
  if (fields.min !== undefined) {
    if (!Number.isSafeInteger(fields.min)) throw new Error(label + '.min 必须为整数（安全整数范围内）');
    out.min = fields.min;
  }
  if (fields.max !== undefined) {
    if (!Number.isSafeInteger(fields.max)) throw new Error(label + '.max 必须为整数（安全整数范围内）');
    out.max = fields.max;
  }
  if (out.mod !== undefined && (out.min !== undefined || out.max !== undefined)) {
    throw new Error(label + ' 的 mod 不能与 min/max 同时配置');
  }
  if (out.min !== undefined && out.max !== undefined && out.min > out.max) {
    throw new Error(label + ' 要求 min <= max');
  }
  return out;
}

function normalizeRelativeScalar(input, label) {
  if (Object.hasOwn(input, '$relative')) {
    const unknown = Object.keys(input).find((key) => key !== '$relative');
    if (unknown) throw new Error(label + ' 的 $relative 形式包含不支持的属性：' + unknown);
    return { $relative: normalizeRelativeFields(input.$relative, label + '.$relative') };
  }
  return normalizeRelativeFields(input, label);
}

// True when a compiled ScalarSpec can read the current write payload.
// Only the write-triggered rule path has a payload; stream set must reject it.
export function scalarSpecUsesPayload(spec) {
  if (!isPlainObject(spec)) return false;
  if (NUMERIC_OP_NAMES.some((op) => spec[op] === 'payload')) return true;
  if (spec.ascii === 'payload' || spec.bits === 'payload') return true;
  if (Object.hasOwn(spec, 'if')) return scalarSpecUsesPayload(spec.then) || scalarSpecUsesPayload(spec.else);
  return false;
}

function evaluateRelativeScalar(spec, ctx, label) {
  const normalized = normalizeRelativeScalar(spec, label);
  const fields = Object.hasOwn(normalized, '$relative') ? normalized.$relative : normalized;
  if (!Object.hasOwn(ctx, 'current')) {
    throw new Error(label + ' 的相对算术需要 current 上下文（仅规则 set / stream set 可使用）');
  }
  if (!Number.isSafeInteger(ctx.current)) {
    throw new Error(label + ' 的相对算术 current 必须为整数（安全整数范围内）');
  }
  let result = ctx.current + fields.add;
  if (!Number.isSafeInteger(result)) {
    throw new Error(label + ' 的相对算术结果超出安全整数范围');
  }
  if (fields.mod !== undefined) {
    result = ((result % fields.mod) + fields.mod) % fields.mod;
  } else {
    if (fields.min !== undefined) result = Math.max(result, fields.min);
    if (fields.max !== undefined) result = Math.min(result, fields.max);
  }
  return result;
}

function normalizeBitsScalar(input, label) {
  const allowed = new Set(['bits', 'offset', 'bitOffset', 'width']);
  const unknown = Object.keys(input).find((key) => !allowed.has(key));
  if (unknown) throw new Error(label + ' 的 bits 提取包含不支持的属性：' + unknown);
  const source = parseSource(input.bits, label + '.bits');
  const out = { bits: sourceString(source) };
  if (source.type === 'payload') {
    if (input.offset === undefined) throw new Error(label + ' 读取 payload 必须指定 offset');
    out.offset = checkInt(input.offset, label + '.offset', 0, MAX_BUFFER);
  } else if (input.offset !== undefined) {
    throw new Error(label + ' 读取 state/link 时不支持 offset');
  }
  out.bitOffset = input.bitOffset === undefined ? 0 : checkInt(input.bitOffset, label + '.bitOffset', 0, 7);
  out.width = checkInt(input.width, label + '.width', 1, 32);
  return out;
}

// Read the little-endian integer spanning the bytes covered by the bit range,
// then shift right by bitOffset and mask to width bits. Up to 5 payload bytes
// are needed for width 32 at bitOffset 7; BigInt keeps bit 31 unsigned.
function evaluateBitsScalar(spec, ctx, label) {
  const width = spec.width;
  const bitOffset = spec.bitOffset ?? 0;
  const mask = (1n << BigInt(width)) - 1n;
  let raw;
  if (spec.bits === 'payload') {
    if (!Buffer.isBuffer(ctx.payload)) throw new Error(label + '：当前事件没有 payload');
    const offset = spec.offset;
    const byteCount = Math.ceil((bitOffset + width) / 8);
    if (!Number.isInteger(offset) || offset < 0 || offset + byteCount > ctx.payload.length) {
      throw new Error(label + ' 读取 payload 越界（offset ' + offset + '，长度 ' + byteCount + '，实际 ' + ctx.payload.length + '）');
    }
    raw = 0n;
    for (let index = byteCount - 1; index >= 0; index -= 1) raw = (raw << 8n) | BigInt(ctx.payload[offset + index]);
  } else {
    const source = parseSource(spec.bits, label);
    const value = readSourceValue(ctx, source, label);
    if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
      throw new Error(label + '：' + fieldPrefix(source) + spec.bits + ' 必须为非负整数（bits 提取）');
    }
    raw = BigInt(value);
  }
  return Number((raw >> BigInt(bitOffset)) & mask);
}

const IF_COMPARISON_OPS = ['equals', 'notEquals', 'gt', 'gte', 'lt', 'lte'];

function normalizeIfCondition(input, label) {
  if (!isPlainObject(input)) throw new Error(label + ' 必须为对象');
  const hasState = Object.hasOwn(input, 'state');
  const hasLink = Object.hasOwn(input, 'link');
  if (hasState === hasLink) throw new Error(label + ' 必须且只能包含 state 或 link 数据源之一');
  const sourceKey = hasState ? 'state' : 'link';
  const path = input[sourceKey];
  if (typeof path !== 'string' || !path) throw new Error(label + '.' + sourceKey + ' 必须为非空字段路径');
  pathSegments(path, label + '.' + sourceKey);
  const ops = IF_COMPARISON_OPS.filter((op) => Object.hasOwn(input, op));
  if (ops.length !== 1) throw new Error(label + ' 必须且只能包含 equals、notEquals、gt、gte、lt 或 lte 之一');
  const op = ops[0];
  const allowed = new Set([sourceKey, op]);
  const unknown = Object.keys(input).find((key) => !allowed.has(key));
  if (unknown) throw new Error(label + ' 包含不支持的属性：' + unknown);
  const out = { [sourceKey]: path };
  if (op === 'equals' || op === 'notEquals') {
    const operand = input[op];
    if (operand === undefined) throw new Error(label + '.' + op + ' 必须为 JSON 值');
    try { out[op] = structuredClone(operand); }
    catch { throw new Error(label + '.' + op + ' 必须为可序列化的 JSON 值'); }
  } else {
    if (typeof input[op] !== 'number' || !Number.isFinite(input[op])) throw new Error(label + '.' + op + ' 必须为有限数字');
    out[op] = input[op];
  }
  return out;
}

function normalizeIfScalar(input, label) {
  const allowed = new Set(['if', 'then', 'else']);
  const unknown = Object.keys(input).find((key) => !allowed.has(key));
  if (unknown) throw new Error(label + ' 的 if 表达式包含不支持的属性：' + unknown);
  if (!Object.hasOwn(input, 'then') || input.then === undefined) throw new Error(label + ' 的 if 表达式缺少 then');
  if (!Object.hasOwn(input, 'else') || input.else === undefined) throw new Error(label + ' 的 if 表达式缺少 else');
  return {
    if: normalizeIfCondition(input.if, label + '.if'),
    then: validateScalarSpec(input.then, label + '.then'),
    else: validateScalarSpec(input.else, label + '.else'),
  };
}

function evaluateIfScalar(spec, ctx, label) {
  const condition = spec.if;
  const isLink = Object.hasOwn(condition, 'link');
  const path = isLink ? condition.link : condition.state;
  const source = { type: isLink ? 'link' : 'state', key: path };
  const value = readSourceValue(ctx, source, label);
  const op = IF_COMPARISON_OPS.find((name) => Object.hasOwn(condition, name));
  let matched;
  if (op === 'equals') matched = isDeepStrictEqual(value, condition.equals);
  else if (op === 'notEquals') matched = !isDeepStrictEqual(value, condition.notEquals);
  else {
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      throw new Error(label + '：条件字段 ' + (isLink ? 'link.' : 'state.') + path + ' 必须为有限数字');
    }
    if (op === 'gt') matched = value > condition.gt;
    else if (op === 'gte') matched = value >= condition.gte;
    else if (op === 'lt') matched = value < condition.lt;
    else matched = value <= condition.lte;
  }
  return evaluateScalarInternal(matched ? spec.then : spec.else, ctx, label);
}

function normalizeNowScalar(input, label) {
  const allowed = new Set(['now', 'offset', 'mod']);
  const unknown = Object.keys(input).find((key) => !allowed.has(key));
  if (unknown) throw new Error(label + ' 的 now 表达式包含不支持的属性：' + unknown);
  if (input.now !== true) throw new Error(label + '.now 只能为 true');
  const out = { now: true };
  if (input.offset !== undefined) {
    if (!Number.isSafeInteger(input.offset)) throw new Error(label + '.offset 必须为整数（安全整数范围内）');
    out.offset = input.offset;
  }
  if (input.mod !== undefined) {
    if (!Number.isSafeInteger(input.mod) || input.mod < 1) throw new Error(label + '.mod 必须为正整数（安全整数范围内）');
    out.mod = input.mod;
  }
  return out;
}

function evaluateNowScalar(spec, ctx, label) {
  const now = ctx.now === undefined ? Date.now() : ctx.now;
  if (!Number.isSafeInteger(now)) throw new Error(label + ' 的 now 上下文必须为整数毫秒');
  let result = now + (spec.offset ?? 0);
  if (!Number.isSafeInteger(result)) throw new Error(label + ' 的 now 结果超出安全整数范围');
  if (spec.mod !== undefined) result = ((result % spec.mod) + spec.mod) % spec.mod;
  return result;
}

function normalizeRandomScalar(input, label) {
  const unknown = Object.keys(input).find((key) => key !== 'random');
  if (unknown) throw new Error(label + ' 的 random 表达式包含不支持的属性：' + unknown);
  const range = input.random;
  if (!isPlainObject(range)) throw new Error(label + '.random 必须为 { min, max } 对象');
  const unknownRange = Object.keys(range).find((key) => key !== 'min' && key !== 'max');
  if (unknownRange) throw new Error(label + '.random 包含不支持的属性：' + unknownRange);
  if (!Number.isSafeInteger(range.min) || !Number.isSafeInteger(range.max)) throw new Error(label + '.random 的 min/max 必须为安全整数');
  if (range.min > range.max) throw new Error(label + '.random 要求 min <= max');
  if (!Number.isSafeInteger(range.max - range.min + 1)) throw new Error(label + '.random 的范围过大（超出安全整数）');
  return { random: { min: range.min, max: range.max } };
}

function evaluateRandomScalar(spec, ctx, label) {
  if (typeof ctx.random !== 'function') throw new Error(label + ' 的 random 表达式需要 ctx.random() 上下文（0 <= r < 1）');
  const sample = ctx.random();
  if (typeof sample !== 'number' || !Number.isFinite(sample) || sample < 0 || sample >= 1) {
    throw new Error(label + ' 的 ctx.random() 必须返回 [0, 1) 的数字');
  }
  const { min, max } = spec.random;
  const value = min + Math.floor(sample * (max - min + 1));
  if (!Number.isSafeInteger(value) || value < min || value > max) throw new Error(label + ' 的 random 结果超出范围');
  return value;
}

export function validateScalarSpec(input, label = '标量') {
  if (isPlainObject(input)) {
    if (isRelativeScalar(input)) return normalizeRelativeScalar(input, label);
    if (Object.hasOwn(input, 'if')) return normalizeIfScalar(input, label);
    if (Object.hasOwn(input, 'now')) return normalizeNowScalar(input, label);
    if (Object.hasOwn(input, 'random')) return normalizeRandomScalar(input, label);
    if (Object.hasOwn(input, 'bits')) return normalizeBitsScalar(input, label);
    const numeric = normalizeNumeric(input, label);
    if (numeric) return numeric;
    const ascii = normalizeAscii(input, label);
    if (ascii) return ascii;
    if (Object.hasOwn(input, 'state')) {
      const keys = Object.keys(input);
      if (keys.length !== 1 || typeof input.state !== 'string' || !input.state) throw new Error(label + '.state 必须是状态字段名');
      pathSegments(input.state, label + '.state 路径');
      return { state: input.state };
    }
    if (Object.hasOwn(input, 'link')) {
      const keys = Object.keys(input);
      if (keys.length !== 1 || typeof input.link !== 'string' || !input.link) throw new Error(label + '.link 必须是 linkState 字段名');
      pathSegments(input.link, label + '.link 路径');
      return { link: input.link };
    }
  }
  try { return structuredClone(input); }
  catch { throw new Error(label + ' 必须是可序列化为 JSON 的值或受支持的提取表达式'); }
}

export const compileScalarSpec = validateScalarSpec;

function evaluateScalarInternal(spec, ctx, label) {
  if (isPlainObject(spec)) {
    if (isRelativeScalar(spec)) return evaluateRelativeScalar(spec, ctx, label);
    if (Object.hasOwn(spec, 'if')) return evaluateIfScalar(normalizeIfScalar(spec, label), ctx, label);
    if (Object.hasOwn(spec, 'now')) return evaluateNowScalar(normalizeNowScalar(spec, label), ctx, label);
    if (Object.hasOwn(spec, 'random')) return evaluateRandomScalar(normalizeRandomScalar(spec, label), ctx, label);
    if (Object.hasOwn(spec, 'bits')) return evaluateBitsScalar(normalizeBitsScalar(spec, label), ctx, label);
    const op = opOf(spec);
    if (op) return numericFromSource(op, spec[op], spec.offset, ctx, label);
    if (Object.hasOwn(spec, 'ascii')) {
      return asciiBuffer(spec.ascii, spec.offset, spec.length, ctx, label).toString('ascii').replace(/\0+$/, '');
    }
    if (Object.hasOwn(spec, 'state') && Object.keys(spec).length === 1) {
      const value = getPath(ctx.state, spec.state);
      if (value === undefined) throw new Error(label + '：状态缺少字段 ' + spec.state);
      return structuredClone(value);
    }
    if (Object.hasOwn(spec, 'link') && Object.keys(spec).length === 1) {
      const value = getPath(ctx.linkState, spec.link);
      if (value === undefined) throw new Error(label + '：linkState 缺少字段 ' + spec.link);
      return structuredClone(value);
    }
  }
  return structuredClone(spec);
}

export function evaluateScalar(spec, ctx = {}) {
  return evaluateScalarInternal(spec, isPlainObject(ctx) ? ctx : {}, '标量');
}
