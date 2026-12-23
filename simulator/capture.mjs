// ble2wifi-capture/v1: JSON WS transcript validation, DeviceProfile draft import and replay.
// Simulator-side helper for the WS v1 protocol; it does not parse btsnoop/HCI captures.
import { createHash } from 'node:crypto';
import { WebSocket } from 'ws';
import { PROPERTY_BITS, PROPERTY_ORDER, compileProfile, deviceIdForId, wireUuid } from './profile.mjs';

export const CAPTURE_FORMAT = 'ble2wifi-capture';
export const CAPTURE_VERSION = 1;
export const CAPTURE_OPS = Object.freeze([
  'scan.start', 'scan.stop', 'connect', 'disconnect', 'discover', 'read', 'write', 'subscribe',
  'pair', 'descriptor.read', 'descriptor.write', 'indication.ack', 'mtu.request',
]);
export const DEFAULT_REPLAY_TIMEOUT_MS = 5000;

const CCCD_UUID = '00002902-0000-1000-8000-00805f9b34fb';
const ENVELOPE_KEYS = new Set(['v', 'kind', 'id']);
const TOP_LEVEL_KEYS = new Set(['format', 'version', 'name', 'peripheral', 'steps']);
const PERIPHERAL_KEYS = new Set(['name', 'address', 'deviceId']);
const STEP_KEYS = new Set(['op', 'fields', 'result', 'events']);
const RESERVED_FIELD_KEYS = new Set(['v', 'kind', 'id', 'op']);
const UUID_PATTERN = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const MAC_PATTERN = /^(?:[0-9A-F]{2}:){5}[0-9A-F]{2}$/i;
const IDENTIFIER_PATTERN = /^[A-Za-z_$][A-Za-z0-9_$]*$/;

export class CaptureError extends Error {
  constructor(message, details = {}) {
    super(message);
    this.name = 'CaptureError';
    if (details !== null && typeof details === 'object') {
      for (const [key, value] of Object.entries(details)) {
        if (key === 'cause') this.cause = value;
        else if (key !== 'name' && key !== 'message') this[key] = value;
      }
    }
  }
}

const isPlainObject = (value) => {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
};

function dataPath(parent, key) {
  return IDENTIFIER_PATTERN.test(key) ? parent + '.' + key : parent + '[' + JSON.stringify(key) + ']';
}

function validationError(path, message) {
  return new CaptureError(path + ' ' + message, { code: 'CAPTURE_INVALID', path });
}

function assertJsonValue(value, path, seen = new Set()) {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw validationError(path, '必须为有限数字');
    return;
  }
  if (Array.isArray(value)) {
    if (seen.has(value)) throw validationError(path, '不能包含循环引用');
    seen.add(value);
    for (let index = 0; index < value.length; index += 1) assertJsonValue(value[index], path + '[' + index + ']', seen);
    seen.delete(value);
    return;
  }
  if (isPlainObject(value)) {
    if (seen.has(value)) throw validationError(path, '不能包含循环引用');
    seen.add(value);
    for (const [key, child] of Object.entries(value)) assertJsonValue(child, dataPath(path, key), seen);
    seen.delete(value);
    return;
  }
  throw validationError(path, '必须为 JSON 值（不支持 undefined、函数、BigInt 等）');
}

function validatePeripheral(input) {
  if (!isPlainObject(input)) throw validationError('capture.peripheral', '必须为对象');
  const unknown = Object.keys(input).filter((key) => !PERIPHERAL_KEYS.has(key));
  if (unknown.length) throw validationError('capture.peripheral', '包含不支持的字段：' + unknown.join('、') + '（允许：name、address、deviceId）');
  const out = {};
  if (input.name !== undefined) {
    if (typeof input.name !== 'string' || !input.name.trim() || input.name.trim().length > 64) {
      throw validationError('capture.peripheral.name', '必须为非空字符串（1–64 个字符）');
    }
    out.name = input.name.trim();
  }
  if (input.address !== undefined) {
    if (typeof input.address !== 'string' || !MAC_PATTERN.test(input.address.trim())) {
      throw validationError('capture.peripheral.address', '必须为合法 MAC 地址（例如 02:00:00:00:00:A0）');
    }
    out.address = input.address.trim().toUpperCase();
  }
  if (input.deviceId !== undefined) {
    if (typeof input.deviceId !== 'string' || !UUID_PATTERN.test(input.deviceId.trim())) {
      throw validationError('capture.peripheral.deviceId', '必须为合法 UUID');
    }
    out.deviceId = input.deviceId.trim().toLowerCase();
  }
  return out;
}

function validateStep(input, index) {
  const path = 'capture.steps[' + index + ']';
  if (!isPlainObject(input)) throw validationError(path, '必须为对象');
  const unknown = Object.keys(input).filter((key) => !STEP_KEYS.has(key));
  if (unknown.length) throw validationError(path, '包含不支持的字段：' + unknown.join('、') + '（允许：op、fields、result、events）');
  if (typeof input.op !== 'string' || !input.op.trim()) throw validationError(path + '.op', '必须为非空字符串');
  const op = input.op.trim();
  if (!CAPTURE_OPS.includes(op)) throw validationError(path + '.op', '不支持的操作 ' + JSON.stringify(op) + '（支持：' + CAPTURE_OPS.join('、') + '）');
  const out = { op };
  if (input.fields !== undefined) {
    if (!isPlainObject(input.fields)) throw validationError(path + '.fields', '必须为对象');
    assertJsonValue(input.fields, path + '.fields');
    const reserved = Object.keys(input.fields).filter((key) => RESERVED_FIELD_KEYS.has(key));
    if (reserved.length) throw validationError(path + '.fields', '不能包含协议保留字段：' + reserved.join('、'));
    out.fields = structuredClone(input.fields);
  }
  if (input.result !== undefined) {
    if (!isPlainObject(input.result)) throw validationError(path + '.result', '必须为对象');
    assertJsonValue(input.result, path + '.result');
    if (typeof input.result.ok !== 'boolean') throw validationError(path + '.result.ok', '必填且必须为布尔值');
    out.result = structuredClone(input.result);
  }
  if (input.events !== undefined) {
    if (!Array.isArray(input.events)) throw validationError(path + '.events', '必须为数组');
    out.events = input.events.map((event, eventIndex) => {
      const epath = path + '.events[' + eventIndex + ']';
      if (!isPlainObject(event)) throw validationError(epath, '必须为对象');
      assertJsonValue(event, epath);
      if (typeof event.event !== 'string' || !event.event.trim()) throw validationError(epath + '.event', '必填且必须为非空字符串');
      return structuredClone(event);
    });
  }
  return out;
}

// Strict but friendly validation. Returns a normalized deep copy and throws CaptureError
// (with .code = CAPTURE_INVALID and .path) on the first problem.
export function validateCapture(capture) {
  if (!isPlainObject(capture)) throw validationError('capture', '必须为 JSON 对象');
  const unknown = Object.keys(capture).filter((key) => !TOP_LEVEL_KEYS.has(key));
  if (unknown.length) throw validationError('capture', '包含不支持的字段：' + unknown.join('、') + '（允许：format、version、name、peripheral、steps）');
  if (capture.format !== CAPTURE_FORMAT) throw validationError('capture.format', '必须为 ' + CAPTURE_FORMAT);
  if (capture.version !== CAPTURE_VERSION) throw validationError('capture.version', '必须为数字 1（当前仅支持 ble2wifi-capture/v1）');
  if (typeof capture.name !== 'string' || !capture.name.trim() || capture.name.trim().length > 64) {
    throw validationError('capture.name', '必须为非空字符串（1–64 个字符）');
  }
  if (!Array.isArray(capture.steps) || capture.steps.length === 0) throw validationError('capture.steps', '必须为非空数组');
  const out = { format: CAPTURE_FORMAT, version: CAPTURE_VERSION, name: capture.name.trim() };
  if (capture.peripheral !== undefined) out.peripheral = validatePeripheral(capture.peripheral);
  out.steps = capture.steps.map((step, index) => validateStep(step, index));
  return out;
}

// ---------------------------------------------------------------------------
// captureToProfile: discover/read/scan transcript -> DeviceProfile v3 draft
// ---------------------------------------------------------------------------

function stepLabel(index, op) {
  return '第 ' + (index + 1) + ' 步（' + op + '）';
}

function profileError(message, details = {}) {
  return new CaptureError(message, { code: 'CAPTURE_PROFILE', ...details });
}

function normalizeCaptureUuid(value, label) {
  if (typeof value !== 'string' || !value.trim()) throw profileError(label + ' 必须为非空 UUID 字符串', { path: label });
  try {
    return wireUuid(value);
  } catch (error) {
    throw profileError(label + ' 不是合法 UUID：' + JSON.stringify(value), { path: label, cause: error });
  }
}

function tryWireUuid(value) {
  if (typeof value !== 'string' || !value.trim()) return null;
  try { return wireUuid(value); } catch { return null; }
}

function decodeCaptureBase64(value, label) {
  if (typeof value !== 'string') throw profileError(label + ' 必须为 base64 字符串', { path: label });
  const bytes = Buffer.from(value, 'base64');
  if (bytes.toString('base64') !== value) throw profileError(label + ' 不是有效 base64：' + JSON.stringify(value), { path: label });
  if (!bytes.length) return '';
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0').toUpperCase()).join(' ');
}

function normalizeCaptureProperties(value, label) {
  if (typeof value === 'number') {
    if (!Number.isInteger(value) || value < 0) throw profileError(label + ' 必须为整数位掩码（0x02/0x04/0x08/0x10/0x20 的组合）', { path: label });
    if (value > 0x3e) throw profileError(label + ' 包含不支持的特征属性位：0x' + value.toString(16), { path: label });
    const names = PROPERTY_ORDER.filter((name) => (value & PROPERTY_BITS[name]) !== 0);
    if (!names.length) throw profileError(label + ' 位掩码为空，至少需要一个特征属性', { path: label });
    return names;
  }
  if (Array.isArray(value)) {
    if (!value.length) throw profileError(label + ' 必须至少包含一个特征属性', { path: label });
    const names = new Set();
    for (const item of value) {
      if (typeof item !== 'string' || !Object.hasOwn(PROPERTY_BITS, item)) {
        throw profileError(label + ' 包含不支持的特征属性：' + JSON.stringify(item) + '（支持：' + PROPERTY_ORDER.join('、') + '）', { path: label });
      }
      names.add(item);
    }
    return PROPERTY_ORDER.filter((name) => names.has(name));
  }
  throw profileError(label + ' 必须为数值位掩码（0x02/0x04/0x08/0x10/0x20）或属性名数组', { path: label });
}

function normalizeCaptureDescriptors(list, label) {
  if (!Array.isArray(list)) throw profileError(label + ' 必须为数组', { path: label });
  const descriptors = [];
  const seen = new Set();
  for (let index = 0; index < list.length; index += 1) {
    const dlabel = label + '[' + index + ']';
    const descriptor = list[index];
    if (!isPlainObject(descriptor)) throw profileError(dlabel + ' 必须为对象', { path: dlabel });
    const uuid = normalizeCaptureUuid(descriptor.uuid, dlabel + '.uuid');
    if (uuid === CCCD_UUID) continue;
    if (seen.has(uuid)) throw profileError(label + ' 中出现重复 descriptor UUID：' + uuid, { path: dlabel + '.uuid' });
    seen.add(uuid);
    const readable = descriptor.readable === undefined ? true : descriptor.readable;
    const writable = descriptor.writable === undefined ? false : descriptor.writable;
    if (typeof readable !== 'boolean' || typeof writable !== 'boolean') throw profileError(dlabel + ' 的 readable/writable 必须为布尔值', { path: dlabel });
    descriptors.push({ uuid, value: '', readable, writable });
  }
  return descriptors;
}

function deriveProfileId(names, address, deviceId) {
  for (const name of names) {
    if (typeof name !== 'string') continue;
    let slug = name.normalize('NFKD').toLowerCase().replace(/[^a-z0-9._-]+/g, '-');
    slug = slug.replace(/^[-._]+/, '').replace(/[-._]+$/, '');
    if (slug.length > 64) slug = slug.slice(0, 64);
    if (/^[a-z0-9][a-z0-9._-]{0,63}$/.test(slug)) return slug;
  }
  if (typeof address === 'string') {
    const fromAddress = 'capture-' + address.replace(/:/g, '').toLowerCase();
    if (fromAddress.length <= 64) return fromAddress;
  }
  if (typeof deviceId === 'string') {
    const fromDeviceId = 'capture-' + deviceId.replace(/-/g, '').slice(0, 8).toLowerCase();
    if (/^[a-z0-9][a-z0-9._-]{0,63}$/.test(fromDeviceId)) return fromDeviceId;
  }
  return 'capture';
}

function derivedAddress(seed) {
  const digest = createHash('sha256').update('ble2wifi:capture-address:' + String(seed)).digest();
  const bytes = [0x02, digest[0], digest[1], digest[2], digest[3], digest[4]];
  return bytes.map((byte) => byte.toString(16).padStart(2, '0').toUpperCase()).join(':');
}

// Convert a validated capture into a DeviceProfile v3 draft that compileProfile accepts.
// options: { id?, name?, address?, deviceId? } override the derived identity fields.
export function captureToProfile(capture, options = {}) {
  if (!isPlainObject(options)) throw profileError('captureToProfile 的 options 必须为对象');
  const unknownOptions = Object.keys(options).filter((key) => !['id', 'name', 'address', 'deviceId'].includes(key));
  if (unknownOptions.length) throw profileError('captureToProfile 的 options 包含不支持的字段：' + unknownOptions.join('、'));
  const normalized = validateCapture(capture);
  const steps = normalized.steps;
  const scanResults = [];
  for (const step of steps) for (const event of step.events ?? []) if (event.event === 'scan.result') scanResults.push(event);
  const hint = normalized.peripheral ?? {};
  let scan = null;
  for (let index = scanResults.length - 1; index >= 0; index -= 1) {
    const event = scanResults[index];
    const matchesDevice = hint.deviceId !== undefined && typeof event.deviceId === 'string' && event.deviceId.trim().toLowerCase() === hint.deviceId;
    const matchesAddress = hint.address !== undefined && typeof event.address === 'string' && event.address.trim().toUpperCase() === hint.address;
    if (matchesDevice || matchesAddress) { scan = event; break; }
  }
  if (scan === null && scanResults.length) scan = scanResults[scanResults.length - 1];
  if (scan === null) scan = {};

  const rawProfileName = options.name !== undefined ? options.name : normalized.name;
  if (typeof rawProfileName !== 'string' || !rawProfileName.trim() || rawProfileName.trim().length > 64) {
    throw profileError('options.name 必须为 1–64 个字符的字符串');
  }
  const profileName = rawProfileName.trim();
  const scanAddress = typeof scan.address === 'string' ? scan.address : undefined;
  const scanDeviceId = typeof scan.deviceId === 'string' ? scan.deviceId : undefined;
  const addressCandidate = options.address !== undefined ? options.address : hint.address !== undefined ? hint.address : scanAddress;
  const deviceIdCandidate = options.deviceId !== undefined ? options.deviceId : hint.deviceId !== undefined ? hint.deviceId : scanDeviceId;
  const namesForId = [normalized.name, hint.name, typeof scan.name === 'string' ? scan.name : undefined];
  const profileId = options.id !== undefined ? options.id : deriveProfileId(namesForId, addressCandidate, deviceIdCandidate);
  if (typeof profileId !== 'string') throw profileError('options.id 必须为字符串');
  let deviceId;
  if (deviceIdCandidate !== undefined) {
    if (typeof deviceIdCandidate !== 'string' || !UUID_PATTERN.test(deviceIdCandidate.trim())) {
      throw profileError('deviceId 必须为合法 UUID：' + JSON.stringify(deviceIdCandidate), { path: 'peripheral.deviceId' });
    }
    deviceId = deviceIdCandidate.trim().toLowerCase();
  } else {
    deviceId = deviceIdForId(profileId);
  }
  let address;
  if (addressCandidate !== undefined) {
    if (typeof addressCandidate !== 'string' || !MAC_PATTERN.test(addressCandidate.trim())) {
      throw profileError('address 必须为合法 MAC 地址：' + JSON.stringify(addressCandidate), { path: 'peripheral.address' });
    }
    address = addressCandidate.trim().toUpperCase();
  } else {
    address = derivedAddress(deviceId);
  }
  let peripheralName;
  if (hint.name !== undefined) peripheralName = hint.name;
  else if (typeof scan.name === 'string' && scan.name.trim()) peripheralName = scan.name.trim().slice(0, 64);
  else peripheralName = profileName;
  const peripheral = { deviceId, address, name: peripheralName };
  if (Number.isInteger(scan.rssi)) peripheral.rssi = scan.rssi;
  if (typeof scan.manufacturerData === 'string') peripheral.manufacturerData = scan.manufacturerData;
  if (Array.isArray(scan.serviceData)) {
    peripheral.serviceData = scan.serviceData.map((entry) => (isPlainObject(entry) ? { uuid: entry.uuid, hex: entry.hex } : entry));
  }
  if (Number.isInteger(scan.txPower)) peripheral.txPower = scan.txPower;
  if (Number.isInteger(scan.appearance)) peripheral.appearance = scan.appearance;

  const profileOptions = {};
  for (const step of steps) {
    if (step.op !== 'connect' || step.result === undefined) continue;
    if (Number.isInteger(step.result.mtu) && step.result.mtu >= 23 && step.result.mtu <= 517) profileOptions.mtu = step.result.mtu;
    if (Number.isInteger(step.result.maxWriteLength) && step.result.maxWriteLength >= 1 && step.result.maxWriteLength <= 8192) {
      profileOptions.maxWriteLength = step.result.maxWriteLength;
    }
  }

  // Characteristic initial values: last read result.value or notification event value.
  const valuesByCharacteristic = new Map();
  const valuesByCharacteristicOnly = new Map();
  for (let stepIndex = 0; stepIndex < steps.length; stepIndex += 1) {
    const step = steps[stepIndex];
    if (step.op === 'read' && step.result !== undefined && step.result.ok !== false && typeof step.result.value === 'string') {
      const serviceUuid = tryWireUuid(step.fields?.serviceUuid);
      const characteristicUuid = tryWireUuid(step.fields?.characteristicUuid);
      if (serviceUuid !== null && characteristicUuid !== null) {
        valuesByCharacteristic.set(serviceUuid + '/' + characteristicUuid, decodeCaptureBase64(step.result.value, stepLabel(stepIndex, 'read') + ' result.value'));
      }
    }
    if (step.events === undefined) continue;
    for (let eventIndex = 0; eventIndex < step.events.length; eventIndex += 1) {
      const event = step.events[eventIndex];
      if (event.event !== 'notification' || typeof event.value !== 'string') continue;
      const characteristicUuid = tryWireUuid(event.characteristicUuid);
      if (characteristicUuid === null) continue;
      const serviceUuid = event.serviceUuid === undefined ? null : tryWireUuid(event.serviceUuid);
      if (event.serviceUuid !== undefined && serviceUuid === null) continue;
      const decoded = decodeCaptureBase64(event.value, stepLabel(stepIndex, 'notification') + ' events[' + eventIndex + '].value');
      if (serviceUuid !== null) valuesByCharacteristic.set(serviceUuid + '/' + characteristicUuid, decoded);
      else valuesByCharacteristicOnly.set(characteristicUuid, decoded);
    }
  }

  const discoverIndexes = [];
  for (let index = 0; index < steps.length; index += 1) if (steps[index].op === 'discover') discoverIndexes.push(index);
  let discoverIndex = -1;
  for (let cursor = discoverIndexes.length - 1; cursor >= 0; cursor -= 1) {
    const candidate = steps[discoverIndexes[cursor]];
    if (candidate.result !== undefined && Array.isArray(candidate.result.services)) { discoverIndex = discoverIndexes[cursor]; break; }
  }
  if (discoverIndex === -1) {
    const last = discoverIndexes.length ? discoverIndexes[discoverIndexes.length - 1] : null;
    const suffix = last === null ? '（抓包中没有 discover 步骤）' : '（' + stepLabel(last, 'discover') + ' 的 result.services 缺失或不是数组）';
    throw profileError('captureToProfile 需要带 result.services 的 discover 步骤' + suffix, last === null ? {} : { stepIndex: last, op: 'discover' });
  }
  const servicesInput = steps[discoverIndex].result.services;
  if (servicesInput.length === 0) throw profileError(stepLabel(discoverIndex, 'discover') + ' 的 result.services 为空，无法还原 GATT', { stepIndex: discoverIndex, op: 'discover' });
  const gattServices = servicesInput.map((serviceInput, serviceIndex) => {
    const slabel = 'discover result.services[' + serviceIndex + ']';
    if (!isPlainObject(serviceInput)) throw profileError(slabel + ' 必须为对象', { path: slabel });
    const serviceUuid = normalizeCaptureUuid(serviceInput.uuid, slabel + '.uuid');
    if (!Array.isArray(serviceInput.characteristics)) throw profileError(slabel + '.characteristics 必须为数组', { path: slabel + '.characteristics' });
    const characteristics = serviceInput.characteristics.map((characteristicInput, characteristicIndex) => {
      const clabel = slabel + '.characteristics[' + characteristicIndex + ']';
      if (!isPlainObject(characteristicInput)) throw profileError(clabel + ' 必须为对象', { path: clabel });
      const characteristicUuid = normalizeCaptureUuid(characteristicInput.uuid, clabel + '.uuid');
      const properties = normalizeCaptureProperties(characteristicInput.properties, clabel + '.properties');
      let value = valuesByCharacteristic.get(serviceUuid + '/' + characteristicUuid);
      if (value === undefined) value = valuesByCharacteristicOnly.get(characteristicUuid);
      if (value === undefined) value = '';
      const descriptors = normalizeCaptureDescriptors(characteristicInput.descriptors === undefined ? [] : characteristicInput.descriptors, clabel + '.descriptors');
      const characteristic = { uuid: characteristicUuid, properties, value };
      if (descriptors.length) characteristic.descriptors = descriptors;
      return characteristic;
    });
    return { uuid: serviceUuid, characteristics };
  });

  const draft = {
    schemaVersion: 3,
    id: profileId,
    name: profileName,
    description: 'Generated from ble2wifi-capture capture "' + normalized.name + '"',
    peripheral,
    ...(Object.keys(profileOptions).length ? { options: profileOptions } : {}),
    gatt: { services: gattServices },
    state: {},
    behavior: {},
  };
  try {
    compileProfile(draft);
  } catch (error) {
    throw profileError('captureToProfile 生成的 DeviceProfile 未通过 compileProfile 校验：' + error.message, { cause: error });
  }
  return draft;
}

// ---------------------------------------------------------------------------
// replayCapture: send WS v1 requests in order and compare results/events
// ---------------------------------------------------------------------------

function stripEnvelope(value) {
  if (!isPlainObject(value)) return value;
  const out = {};
  for (const [key, child] of Object.entries(value)) {
    if (!ENVELOPE_KEYS.has(key)) out[key] = child;
  }
  return out;
}

function joinJsonPath(base, key) {
  return IDENTIFIER_PATTERN.test(key) ? base + '.' + key : base + '[' + JSON.stringify(key) + ']';
}

// Deep subset comparison: expected object fields must exist and match; expected arrays must
// have the same length and match item by item; extra object keys in actual are allowed.
function firstMismatch(expected, actual, path = '$') {
  if (expected === null || typeof expected !== 'object') {
    return Object.is(expected, actual) ? null : { path, expected, actual };
  }
  if (Array.isArray(expected)) {
    if (!Array.isArray(actual)) return { path, expected, actual };
    if (expected.length !== actual.length) return { path, expected, actual };
    for (let index = 0; index < expected.length; index += 1) {
      const mismatch = firstMismatch(expected[index], actual[index], path + '[' + index + ']');
      if (mismatch !== null) return mismatch;
    }
    return null;
  }
  if (!isPlainObject(actual)) return { path, expected, actual };
  for (const key of Object.keys(expected)) {
    const childPath = joinJsonPath(path, key);
    if (!Object.hasOwn(actual, key)) return { path: childPath, expected: expected[key], actual: undefined, missing: true };
    const mismatch = firstMismatch(expected[key], actual[key], childPath);
    if (mismatch !== null) return mismatch;
  }
  return null;
}

function formatValue(value) {
  if (value === undefined) return '（缺失）';
  let text;
  try { text = JSON.stringify(value); } catch { text = String(value); }
  if (text === undefined) text = String(value);
  return text.length > 200 ? text.slice(0, 197) + '...' : text;
}

function describeMismatch(mismatch) {
  return mismatch.path + ' 期望 ' + formatValue(mismatch.expected) + '，实际 ' + formatValue(mismatch.actual);
}

function resolveReplayTarget(options) {
  let candidate = options.url !== undefined ? options.url : options.endpoint;
  if (candidate === undefined) {
    throw new CaptureError('replayCapture 需要 options.url 或 options.endpoint（ws:// 地址或 startSimulator 返回的 server）', { code: 'REPLAY_OPTIONS' });
  }
  if (candidate !== null && typeof candidate === 'object' && typeof candidate.address === 'function') {
    let address;
    try { address = candidate.address(); } catch (error) { address = null; }
    if (!address || typeof address !== 'object' || !Number.isInteger(address.port)) {
      throw new CaptureError('options.endpoint server 尚未监听或没有可用的端口', { code: 'REPLAY_OPTIONS' });
    }
    candidate = 'ws://127.0.0.1:' + address.port + '/ble';
  } else if (isPlainObject(candidate) && typeof candidate.url === 'string') {
    candidate = candidate.url;
  } else if (candidate !== null && typeof candidate === 'object' && typeof candidate.href === 'string') {
    candidate = candidate.href;
  }
  if (typeof candidate !== 'string' || !candidate.trim()) {
    throw new CaptureError('options.url / options.endpoint 必须为 ws:// 地址', { code: 'REPLAY_OPTIONS' });
  }
  let text = candidate.trim();
  // Only treat an actual `scheme://` prefix as a scheme. A bare `localhost:8765`
  // or `devbox.local:8765` would otherwise be mistaken for a custom scheme and
  // rejected instead of having the documented default ws:// prefix added.
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) text = 'ws://' + text;
  let parsed;
  try { parsed = new URL(text); } catch {
    throw new CaptureError('WS 地址无效：' + JSON.stringify(candidate), { code: 'REPLAY_OPTIONS' });
  }
  if (parsed.protocol !== 'ws:' && parsed.protocol !== 'wss:') {
    throw new CaptureError('WS 地址必须以 ws:// 或 wss:// 开头：' + JSON.stringify(candidate), { code: 'REPLAY_OPTIONS' });
  }
  if (parsed.pathname === '/' || parsed.pathname === '') parsed.pathname = '/ble';
  return parsed.toString();
}

function openSocket(url, token, timeoutMs) {
  return new Promise((resolve, reject) => {
    let settled = false;
    let timer = null;
    const socket = token === undefined ? new WebSocket(url) : new WebSocket(url, { headers: { Authorization: 'Bearer ' + token } });
    socket.on('error', () => {});
    function cleanup() {
      if (timer !== null) { clearTimeout(timer); timer = null; }
      socket.off('open', onOpen);
      socket.off('error', onError);
      socket.off('close', onClose);
    }
    function onOpen() {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(socket);
    }
    function onError(error) {
      if (settled) return;
      settled = true;
      cleanup();
      const reason = error?.message ?? String(error);
      let hint = '';
      if (reason.includes('401')) hint = '（Bearer token 缺失或错误）';
      else if (reason.includes('404')) hint = '（检查 URL 路径，模拟器默认 /ble）';
      else if (reason.includes('403')) hint = '（服务端拒绝：Origin 或鉴权）';
      reject(new CaptureError('连接 WebSocket 失败：' + url + '：' + reason + hint, { code: 'REPLAY_CONNECTION', cause: error }));
    }
    function onClose(code, reasonBuffer) {
      if (settled) return;
      settled = true;
      cleanup();
      const reasonText = reasonBuffer === undefined ? '' : String(reasonBuffer);
      reject(new CaptureError('WebSocket 在连接完成前关闭（code ' + code + (reasonText ? '，' + reasonText : '') + '）：' + url, { code: 'REPLAY_CONNECTION' }));
    }
    timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      cleanup();
      try { socket.terminate(); } catch { /* ignore */ }
      reject(new CaptureError('连接 WebSocket 超时（' + timeoutMs + 'ms）：' + url, { code: 'REPLAY_CONNECTION' }));
    }, timeoutMs);
    socket.once('open', onOpen);
    socket.once('error', onError);
    socket.once('close', onClose);
  });
}

function closeSocket(socket) {
  if (!socket || socket.readyState === WebSocket.CLOSED) return Promise.resolve();
  return new Promise((resolve) => {
    let timer = null;
    let finished = false;
    function finish() {
      if (finished) return;
      finished = true;
      if (timer !== null) clearTimeout(timer);
      resolve();
    }
    socket.on('error', () => {});
    socket.once('close', finish);
    timer = setTimeout(() => {
      try { socket.terminate(); } catch { /* ignore */ }
      finish();
    }, 500);
    try { socket.close(); } catch { finish(); }
  });
}

// Replay a validated capture against a WS v1 endpoint. Options:
// { capture, url | endpoint, token?, timeoutMs? } where endpoint is a ws URL, a
// startSimulator() server instance, or { url }. Returns a summary or throws CaptureError.
export async function replayCapture(options = {}) {
  if (!isPlainObject(options)) throw new CaptureError('replayCapture 需要 options 对象', { code: 'REPLAY_OPTIONS' });
  if (options.capture === undefined) throw new CaptureError('replayCapture 需要 options.capture（抓包 JSON 对象）', { code: 'REPLAY_OPTIONS' });
  const normalized = validateCapture(options.capture);
  const timeoutMs = options.timeoutMs === undefined ? DEFAULT_REPLAY_TIMEOUT_MS : options.timeoutMs;
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 600000) {
    throw new CaptureError('options.timeoutMs 必须为 1–600000 的整数', { code: 'REPLAY_OPTIONS' });
  }
  const token = options.token;
  if (token !== undefined && (typeof token !== 'string' || !token)) {
    throw new CaptureError('options.token 必须为非空字符串', { code: 'REPLAY_OPTIONS' });
  }
  const targetUrl = resolveReplayTarget(options);
  const startedAt = Date.now();
  const socket = await openSocket(targetUrl, token, timeoutMs);
  const resultWaiters = new Map();
  const eventQueue = [];
  let eventWaiter = null;
  let nextId = 0;
  let socketFailure = null;

  function currentStepFailure(waiter, reason) {
    const waiting = waiter.eventName === undefined ? 'result' : '事件 ' + waiter.eventName;
    return new CaptureError(stepLabel(waiter.stepIndex, waiter.op) + '等待 ' + waiting + ' 时连接中断：' + reason, {
      code: 'REPLAY_CONNECTION', stepIndex: waiter.stepIndex, op: waiter.op,
    });
  }

  function failWaiters(reason) {
    for (const [id, waiter] of [...resultWaiters]) {
      resultWaiters.delete(id);
      clearTimeout(waiter.timer);
      waiter.reject(currentStepFailure(waiter, reason));
    }
    if (eventWaiter !== null) {
      const waiter = eventWaiter;
      eventWaiter = null;
      clearTimeout(waiter.timer);
      waiter.reject(currentStepFailure(waiter, reason));
    }
  }

  function onMessage(raw) {
    let frame;
    try { frame = JSON.parse(raw.toString()); } catch { return; }
    if (!isPlainObject(frame)) return;
    if (frame.kind === 'result') {
      const waiter = resultWaiters.get(frame.id);
      if (waiter === undefined) return;
      resultWaiters.delete(frame.id);
      clearTimeout(waiter.timer);
      waiter.resolve(frame);
      return;
    }
    if (frame.kind !== 'event') return;
    eventQueue.push(frame);
    if (eventWaiter === null) return;
    const index = eventQueue.findIndex(eventWaiter.matches);
    if (index === -1) return;
    const [event] = eventQueue.splice(index, 1);
    const waiter = eventWaiter;
    eventWaiter = null;
    clearTimeout(waiter.timer);
    waiter.resolve(event);
  }

  function onSocketError(error) {
    const reason = error?.message ?? String(error);
    if (socketFailure === null) socketFailure = reason;
    failWaiters('WebSocket 连接错误：' + reason);
  }

  function onSocketClose(code, reasonBuffer) {
    const reasonText = reasonBuffer === undefined ? '' : String(reasonBuffer);
    const suffix = code === undefined ? '' : '（code ' + code + (reasonText ? '，' + reasonText : '') + '）';
    if (socketFailure === null) socketFailure = 'WebSocket 已关闭' + suffix;
    failWaiters('WebSocket 已关闭' + suffix);
  }

  socket.on('message', onMessage);
  socket.on('error', onSocketError);
  socket.on('close', onSocketClose);

  function sendStep(step, index) {
    const id = 'capture-' + (++nextId);
    return new Promise((resolve, reject) => {
      if (socket.readyState !== WebSocket.OPEN) {
        reject(new CaptureError(stepLabel(index, step.op) + '无法发送请求：WebSocket 已关闭', { code: 'REPLAY_CONNECTION', stepIndex: index, op: step.op }));
        return;
      }
      const waiter = { stepIndex: index, op: step.op, timer: null, resolve, reject };
      waiter.timer = setTimeout(() => {
        if (resultWaiters.get(id) !== waiter) return;
        resultWaiters.delete(id);
        reject(new CaptureError(stepLabel(index, step.op) + '等待 result 超时（' + timeoutMs + 'ms）', { code: 'REPLAY_RESULT_TIMEOUT', stepIndex: index, op: step.op }));
      }, timeoutMs);
      resultWaiters.set(id, waiter);
      const frame = { v: 1, kind: 'request', id, op: step.op, ...(step.fields ?? {}) };
      try {
        socket.send(JSON.stringify(frame), (error) => {
          if (!error) return;
          if (resultWaiters.get(id) !== waiter) return;
          resultWaiters.delete(id);
          clearTimeout(waiter.timer);
          reject(new CaptureError(stepLabel(index, step.op) + '发送 WS 请求失败：' + error.message, { code: 'REPLAY_CONNECTION', stepIndex: index, op: step.op }));
        });
      } catch (error) {
        if (resultWaiters.get(id) === waiter) {
          resultWaiters.delete(id);
          clearTimeout(waiter.timer);
        }
        reject(new CaptureError(stepLabel(index, step.op) + '发送 WS 请求失败：' + (error?.message ?? String(error)), { code: 'REPLAY_CONNECTION', stepIndex: index, op: step.op }));
      }
    });
  }

  function waitForEvent(expectedEvent, index, op, ordinal) {
    const expected = stripEnvelope(expectedEvent);
    const matches = (frame) => firstMismatch(expected, stripEnvelope(frame)) === null;
    const buffered = eventQueue.findIndex(matches);
    if (buffered !== -1) {
      const [event] = eventQueue.splice(buffered, 1);
      return Promise.resolve(event);
    }
    return new Promise((resolve, reject) => {
      const waiter = { stepIndex: index, op, eventName: expectedEvent.event, matches, resolve, reject, timer: null };
      waiter.timer = setTimeout(() => {
        if (eventWaiter !== waiter) return;
        eventWaiter = null;
        let detail = '';
        let mismatch = null;
        const sameName = eventQueue.find((event) => event.event === expectedEvent.event);
        if (sameName !== undefined) {
          mismatch = firstMismatch(expected, stripEnvelope(sameName));
          if (mismatch !== null) detail = '；已收到同名事件但字段不匹配：' + describeMismatch(mismatch);
        }
        reject(new CaptureError(
          stepLabel(index, op) + '等待第 ' + (ordinal + 1) + ' 个事件 ' + expectedEvent.event + ' 超时（' + timeoutMs + 'ms）' + detail,
          { code: 'REPLAY_EVENT_TIMEOUT', stepIndex: index, op, ...(mismatch === null ? {} : { path: mismatch.path, expected: mismatch.expected, actual: mismatch.actual }) },
        ));
      }, timeoutMs);
      eventWaiter = waiter;
    });
  }

  const details = [];
  let resultChecks = 0;
  let eventChecks = 0;
  try {
    for (let index = 0; index < normalized.steps.length; index += 1) {
      const step = normalized.steps[index];
      const stepStarted = Date.now();
      const resultFrame = await sendStep(step, index);
      let resultChecked = false;
      if (step.result !== undefined) {
        const mismatch = firstMismatch(stripEnvelope(step.result), stripEnvelope(resultFrame));
        if (mismatch !== null) {
          throw new CaptureError(stepLabel(index, step.op) + ' result 不匹配：' + describeMismatch(mismatch), {
            code: 'REPLAY_RESULT_MISMATCH', stepIndex: index, op: step.op, path: mismatch.path, expected: mismatch.expected, actual: mismatch.actual,
          });
        }
        resultChecked = true;
        resultChecks += 1;
      } else if (resultFrame.ok !== true) {
        throw new CaptureError(stepLabel(index, step.op) + ' 返回失败：' + (typeof resultFrame.error === 'string' ? resultFrame.error : 'ok=false'), {
          code: 'REPLAY_UNEXPECTED_RESULT', stepIndex: index, op: step.op,
        });
      }
      let matchedEvents = 0;
      const expectedEvents = step.events ?? [];
      for (let eventIndex = 0; eventIndex < expectedEvents.length; eventIndex += 1) {
        await waitForEvent(expectedEvents[eventIndex], index, step.op, eventIndex);
        matchedEvents += 1;
        eventChecks += 1;
      }
      details.push({ index, op: step.op, resultChecked, eventsMatched: matchedEvents, elapsedMs: Date.now() - stepStarted });
    }
  } finally {
    for (const waiter of resultWaiters.values()) clearTimeout(waiter.timer);
    if (eventWaiter !== null) clearTimeout(eventWaiter.timer);
    socket.off('message', onMessage);
    socket.off('error', onSocketError);
    socket.off('close', onSocketClose);
    await closeSocket(socket);
  }

  return {
    ok: true,
    name: normalized.name,
    url: targetUrl,
    stepCount: normalized.steps.length,
    resultChecks,
    eventChecks,
    unmatchedEvents: eventQueue.length,
    elapsedMs: Date.now() - startedAt,
    steps: details,
  };
}
