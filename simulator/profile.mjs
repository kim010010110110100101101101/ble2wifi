// Generic DeviceProfile v3 compiler (schema, defaults, GATT metadata).
// This module must stay independent from Legacy VCI/Thinkcar/ECU code.
import { createHash } from 'node:crypto';
import { wireUuid } from './uuid.mjs';
import { validateValueSpec, valueSpecUsesPayload } from './values.mjs';
import { compileBehavior } from './behavior.mjs';
import { isGattStatus } from './gatt-error.mjs';

export { wireUuid };
export const PROPERTY_BITS = Object.freeze({ read: 0x02, writeWithoutResponse: 0x04, write: 0x08, notify: 0x10, indicate: 0x20 });
export const PROPERTY_ORDER = ['read', 'writeWithoutResponse', 'write', 'notify', 'indicate'];
export const FAULT_ACTIONS = Object.freeze(['read', 'write', 'subscribe', 'descriptorRead', 'descriptorWrite']);
const MAX_CHUNK = 512;
export const MAX_WRITE_LIMIT = 8192;
const CCCD_UUID = '00002902-0000-1000-8000-00805f9b34fb';
const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const FAULT_KEYS = new Set(['status', 'times', 'message']);

// Characteristic-level fault injection:
// { read|write|subscribe|descriptorRead|descriptorWrite: status(1..255) | {status, times?, message?} }
// times omitted = persistent for every link; times N = fires N times per link.
// The normalized form is always { status, times?, message? } and entries stay ordered by FAULT_ACTIONS.
function normalizeFaults(input, label) {
  if (!isPlainObject(input)) throw new Error(label + ' 必须为对象');
  for (const key of Object.keys(input)) {
    if (!FAULT_ACTIONS.includes(key)) throw new Error(label + ' 包含不支持的键：' + key);
  }
  const out = {};
  for (const action of FAULT_ACTIONS) {
    if (!Object.hasOwn(input, action)) continue;
    const value = input[action];
    const alabel = label + '.' + action;
    if (Number.isInteger(value)) {
      if (!isGattStatus(value)) throw new Error(alabel + ' 的 status 必须为 1–255 的整数');
      out[action] = { status: value };
      continue;
    }
    if (!isPlainObject(value)) throw new Error(alabel + ' 的 status 必须为 1–255 的整数（或 { status, times?, message? } 对象）');
    for (const key of Object.keys(value)) {
      if (!FAULT_KEYS.has(key)) throw new Error(alabel + ' 包含不支持的属性：' + key);
    }
    if (!isGattStatus(value.status)) throw new Error(alabel + '.status 必须为 1–255 的整数');
    const fault = { status: value.status };
    if (value.times !== undefined) {
      if (!Number.isSafeInteger(value.times) || value.times < 1) throw new Error(alabel + '.times 必须为正整数');
      fault.times = value.times;
    }
    if (value.message !== undefined) {
      if (typeof value.message !== 'string' || !value.message.trim()) throw new Error(alabel + '.message 必须为非空字符串');
      fault.message = value.message;
    }
    out[action] = fault;
  }
  return out;
}

export function propertyBits(names) {
  if (!Array.isArray(names)) throw new Error('properties 必须为数组');
  let mask = 0;
  for (const name of names) {
    if (!Object.hasOwn(PROPERTY_BITS, name)) throw new Error('未知的特征属性：' + String(name));
    mask |= PROPERTY_BITS[name];
  }
  return mask;
}

export function deviceIdForId(id) {
  const digest = createHash('sha256').update('ble2wifi:device:' + String(id)).digest();
  digest[6] = (digest[6] & 0x0f) | 0x50;
  digest[8] = (digest[8] & 0x3f) | 0x80;
  const hex = digest.subarray(0, 16).toString('hex');
  return hex.slice(0, 8) + '-' + hex.slice(8, 12) + '-' + hex.slice(12, 16) + '-' + hex.slice(16, 20) + '-' + hex.slice(20, 32);
}

function compactHex(value, label, allowEmpty = false) {
  if (typeof value !== 'string') throw new Error(label + ' 必须为 Hex 字符串');
  const hex = value.replace(/\s/g, '');
  if ((!hex && !allowEmpty) || hex.length % 2 || !/^[\da-f]*$/i.test(hex)) throw new Error(label + ' 必须由完整字节组成');
  return hex.toUpperCase();
}

function normalizeAddress(value) {
  if (typeof value !== 'string') throw new Error('peripheral.address 必须为大写 MAC 地址');
  const address = value.trim().toUpperCase();
  if (!/^(?:[\dA-F]{2}:){5}[\dA-F]{2}$/.test(address)) throw new Error('peripheral.address 必须为大写 MAC 地址，例如 02:00:00:00:00:42');
  return address;
}

function normalizeUuid(value, label) {
  try { return wireUuid(value); }
  catch (error) { throw new Error(label + '：' + error.message); }
}

function normalizeOptions(input) {
  if (input === undefined) input = {};
  if (!isPlainObject(input)) throw new Error('options 必须为对象');
  const out = { ...input };
  const mtu = input.mtu === undefined ? null : input.mtu;
  if (mtu !== null && (!Number.isInteger(mtu) || mtu < 23 || mtu > 517)) throw new Error('options.mtu 必须为 null 或 23–517 的整数');
  const maxWriteLength = input.maxWriteLength === undefined ? null : input.maxWriteLength;
  if (maxWriteLength !== null && (!Number.isInteger(maxWriteLength) || maxWriteLength < 1 || maxWriteLength > MAX_WRITE_LIMIT)) {
    throw new Error('options.maxWriteLength 必须为 null 或 1–' + MAX_WRITE_LIMIT + ' 的整数');
  }
  const indicationAck = input.indicationAck === undefined ? false : input.indicationAck;
  if (typeof indicationAck !== 'boolean') throw new Error('options.indicationAck 必须为布尔值');
  const pairing = input.pairing === undefined ? 'none' : input.pairing;
  if (pairing !== 'none' && pairing !== 'required') throw new Error('options.pairing 必须为 none 或 required');
  out.mtu = mtu; out.maxWriteLength = maxWriteLength; out.indicationAck = indicationAck; out.pairing = pairing;
  const writeLimit = maxWriteLength !== null ? maxWriteLength : mtu !== null ? Math.min(512, mtu - 3) : 512;
  return { options: out, writeLimit };
}

function compileGatt(input) {
  if (!isPlainObject(input) || !Array.isArray(input.services)) throw new Error('gatt.services 必须为数组');
  if (input.services.length > 64) throw new Error('gatt.services 最多 64 个服务');
  const services = [];
  const characteristics = new Map();
  const serviceUuids = [];
  const seenServices = new Set();
  for (const [serviceIndex, serviceInput] of input.services.entries()) {
    const slabel = 'gatt.services[' + serviceIndex + ']';
    if (!isPlainObject(serviceInput)) throw new Error(slabel + ' 必须为对象');
    if (typeof serviceInput.uuid !== 'string' || !serviceInput.uuid.trim()) throw new Error(slabel + '.uuid 必填');
    const serviceUuid = normalizeUuid(serviceInput.uuid, slabel + '.uuid');
    if (seenServices.has(serviceUuid)) throw new Error('服务 UUID 重复：' + serviceUuid);
    seenServices.add(serviceUuid);
    serviceUuids.push(serviceUuid);
    if (!Array.isArray(serviceInput.characteristics)) throw new Error(slabel + '.characteristics 必须为数组');
    if (serviceInput.characteristics.length > 64) throw new Error(slabel + '.characteristics 最多 64 个特征');
    const seenCharacteristics = new Set();
    const normalizedCharacteristics = [];
    const discoverCharacteristics = [];
    for (const [characteristicIndex, characteristicInput] of serviceInput.characteristics.entries()) {
      const clabel = slabel + '.characteristics[' + characteristicIndex + ']';
      if (!isPlainObject(characteristicInput)) throw new Error(clabel + ' 必须为对象');
      if (typeof characteristicInput.uuid !== 'string' || !characteristicInput.uuid.trim()) throw new Error(clabel + '.uuid 必填');
      const characteristicUuid = normalizeUuid(characteristicInput.uuid, clabel + '.uuid');
      if (seenCharacteristics.has(characteristicUuid)) throw new Error('同一服务内特征 UUID 重复：' + characteristicUuid);
      seenCharacteristics.add(characteristicUuid);
      if (!Array.isArray(characteristicInput.properties) || !characteristicInput.properties.length) {
        throw new Error(clabel + '.properties 必须为非空数组');
      }
      const names = new Set();
      for (const name of characteristicInput.properties) {
        if (typeof name !== 'string' || !Object.hasOwn(PROPERTY_BITS, name)) throw new Error(clabel + '.properties 包含不支持的特征属性：' + String(name));
        names.add(name);
      }
      const propertyNames = PROPERTY_ORDER.filter((name) => names.has(name));
      let mask = 0;
      for (const name of propertyNames) mask |= PROPERTY_BITS[name];
      const value = validateValueSpec(characteristicInput.value === undefined ? '' : characteristicInput.value, clabel + '.value');
      if (valueSpecUsesPayload(value)) throw new Error(clabel + '.value 不能引用 payload（仅写入事件的规则 notify.value 可使用）');
      let readSpec = null;
      if (characteristicInput.read !== undefined) readSpec = validateValueSpec(characteristicInput.read, clabel + '.read');
      if (readSpec !== null && valueSpecUsesPayload(readSpec)) throw new Error(clabel + '.read 不能引用 payload（仅写入事件的规则 notify.value 可使用）');
      const faults = characteristicInput.faults === undefined ? null : normalizeFaults(characteristicInput.faults, clabel + '.faults');
      const normalizedFaults = faults !== null && Object.keys(faults).length ? faults : null;
      const descriptors = new Map();
      const normalizedDescriptors = [];
      const descriptorsInput = characteristicInput.descriptors === undefined ? [] : characteristicInput.descriptors;
      if (!Array.isArray(descriptorsInput) || descriptorsInput.length > 32) throw new Error(clabel + '.descriptors 必须为最多 32 项的数组');
      for (const [descriptorIndex, descriptorInput] of descriptorsInput.entries()) {
        const dlabel = clabel + '.descriptors[' + descriptorIndex + ']';
        if (!isPlainObject(descriptorInput)) throw new Error(dlabel + ' 必须为对象');
        if (typeof descriptorInput.uuid !== 'string' || !descriptorInput.uuid.trim()) throw new Error(dlabel + '.uuid 必填');
        const descriptorUuid = normalizeUuid(descriptorInput.uuid, dlabel + '.uuid');
        if (descriptorUuid === CCCD_UUID) throw new Error(dlabel + ' 不能声明 CCCD 0x2902（CCCD 由 SDK/桥的订阅逻辑自动合成）');
        if (descriptors.has(descriptorUuid)) throw new Error('同一特征的 descriptor UUID 重复：' + descriptorUuid);
        const readable = descriptorInput.readable === undefined ? true : descriptorInput.readable;
        const writable = descriptorInput.writable === undefined ? false : descriptorInput.writable;
        if (typeof readable !== 'boolean' || typeof writable !== 'boolean') throw new Error(dlabel + ' 的 readable/writable 必须为布尔值');
        const descriptorValue = validateValueSpec(descriptorInput.value === undefined ? '' : descriptorInput.value, dlabel + '.value');
        if (valueSpecUsesPayload(descriptorValue)) throw new Error(dlabel + '.value 不能引用 payload（仅写入事件的规则 notify.value 可使用）');
        let descriptorReadSpec = null;
        if (descriptorInput.read !== undefined) {
          descriptorReadSpec = validateValueSpec(descriptorInput.read, dlabel + '.read');
          if (valueSpecUsesPayload(descriptorReadSpec)) throw new Error(dlabel + '.read 不能引用 payload（仅写入事件的规则 notify.value 可使用）');
        }
        const normalizedDescriptor = { uuid: descriptorUuid, value: descriptorValue, readable, writable,
          ...(descriptorReadSpec !== null ? { read: descriptorReadSpec } : {}) };
        descriptors.set(descriptorUuid, normalizedDescriptor);
        normalizedDescriptors.push(normalizedDescriptor);
      }
      const key = serviceUuid + '/' + characteristicUuid;
      const normalizedCharacteristic = {
        ...characteristicInput, uuid: characteristicUuid, properties: propertyNames, value,
        ...(readSpec !== null ? { read: readSpec } : {}),
        ...(normalizedDescriptors.length ? { descriptors: normalizedDescriptors } : {}),
      };
      if (readSpec === null) delete normalizedCharacteristic.read;
      if (normalizedFaults !== null) normalizedCharacteristic.faults = normalizedFaults;
      else delete normalizedCharacteristic.faults;
      normalizedCharacteristics.push(normalizedCharacteristic);
      const discoverCharacteristic = { uuid: characteristicUuid, properties: mask };
      if (normalizedDescriptors.length) {
        discoverCharacteristic.descriptors = normalizedDescriptors.map((descriptor) => ({ uuid: descriptor.uuid, readable: descriptor.readable, writable: descriptor.writable }));
      }
      discoverCharacteristics.push(discoverCharacteristic);
      characteristics.set(key, {
        serviceUuid, characteristicUuid, key, serviceIndex, characteristicIndex, mask, propertyNames,
        valueSpec: value, readSpec, faults: normalizedFaults,
        descriptors, descriptorOrder: normalizedDescriptors.map((descriptor) => descriptor.uuid),
      });
    }
    services.push({ ...serviceInput, uuid: serviceUuid, characteristics: normalizedCharacteristics });
    // discover payload is stored separately below to keep exact wire shape (no extra protocol fields).
    services[services.length - 1].__discover = discoverCharacteristics;
  }
  const discoverServices = services.map((service) => ({ uuid: service.uuid, characteristics: service.__discover }));
  for (const service of services) delete service.__discover;
  return { services: discoverServices, gatt: { ...input, services }, characteristics, serviceUuids };
}

export function effectiveWriteLimit(options = {}) {
  if (options.maxWriteLength !== undefined && options.maxWriteLength !== null) return options.maxWriteLength;
  if (options.mtu !== undefined && options.mtu !== null) return Math.min(512, options.mtu - 3);
  return 512;
}

export function compileProfile(input) {
  if (!isPlainObject(input)) throw new Error('DeviceProfile 必须为 JSON 对象');
  let draft;
  try { draft = structuredClone(input); }
  catch { throw new Error('DeviceProfile 必须为可序列化的 JSON 对象'); }
  if (draft.schemaVersion !== 3) throw new Error('DeviceProfile 的 schemaVersion 必须为 3');
  if (typeof draft.id !== 'string' || !/^[a-z0-9][a-z0-9._-]{0,63}$/.test(draft.id)) {
    throw new Error('设备 id 必须为 1–64 位的 [a-z0-9._-]，并以小写字母或数字开头');
  }
  if (typeof draft.name !== 'string' || !draft.name.trim() || draft.name.length > 64) throw new Error('设备 name 必须为 1–64 个字符');
  if (draft.description !== undefined && (typeof draft.description !== 'string' || draft.description.length > 256)) throw new Error('设备 description 必须为不超过 256 字符的字符串');
  if (draft.category !== undefined && (typeof draft.category !== 'string' || draft.category.length > 32)) throw new Error('设备 category 必须为不超过 32 字符的字符串');
  if (!isPlainObject(draft.peripheral)) throw new Error('peripheral 必填且必须为对象');
  const peripheralInput = draft.peripheral;
  const address = normalizeAddress(peripheralInput.address);
  const peripheralName = peripheralInput.name === undefined ? draft.name.trim() : peripheralInput.name;
  if (typeof peripheralName !== 'string' || !peripheralName.trim() || peripheralName.length > 64) throw new Error('peripheral.name 必须为 1–64 个字符');
  let deviceId;
  if (peripheralInput.deviceId === undefined) deviceId = deviceIdForId(draft.id);
  else {
    if (typeof peripheralInput.deviceId !== 'string' || !/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(peripheralInput.deviceId.trim())) {
      throw new Error('peripheral.deviceId 必须为有效 UUID');
    }
    deviceId = peripheralInput.deviceId.trim().toLowerCase();
  }
  const rssi = peripheralInput.rssi === undefined ? -46 : peripheralInput.rssi;
  if (!Number.isInteger(rssi) || rssi < -127 || rssi > 20) throw new Error('peripheral.rssi 必须为 -127–20 的整数');
  const chunkSize = peripheralInput.chunkSize === undefined ? 20 : peripheralInput.chunkSize;
  if (!Number.isInteger(chunkSize) || chunkSize < 1 || chunkSize > MAX_CHUNK) throw new Error('peripheral.chunkSize 必须为 1–512 的整数');
  const notificationIntervalMs = peripheralInput.notificationIntervalMs === undefined ? 0 : peripheralInput.notificationIntervalMs;
  if (!Number.isInteger(notificationIntervalMs) || notificationIntervalMs < 0 || notificationIntervalMs > 60000) {
    throw new Error('peripheral.notificationIntervalMs 必须为 0–60000 的整数');
  }
  const normalizedPeripheral = { ...peripheralInput, deviceId, address, name: peripheralName, rssi, chunkSize, notificationIntervalMs };
  delete normalizedPeripheral.serviceUuids;
  const extras = {};
  if (peripheralInput.manufacturerData !== undefined) {
    extras.manufacturerData = compactHex(peripheralInput.manufacturerData, 'peripheral.manufacturerData', false);
    normalizedPeripheral.manufacturerData = extras.manufacturerData;
  }
  if (peripheralInput.serviceData !== undefined) {
    if (!Array.isArray(peripheralInput.serviceData) || peripheralInput.serviceData.length > 16) throw new Error('peripheral.serviceData 必须为最多 16 项的数组');
    extras.serviceData = peripheralInput.serviceData.map((entry, index) => {
      if (!isPlainObject(entry)) throw new Error('peripheral.serviceData[' + index + '] 必须为对象');
      return { uuid: normalizeUuid(entry.uuid, 'peripheral.serviceData[' + index + '].uuid'),
        hex: compactHex(entry.hex, 'peripheral.serviceData[' + index + '].hex', false) };
    });
    normalizedPeripheral.serviceData = extras.serviceData;
  }
  if (peripheralInput.txPower !== undefined) {
    if (!Number.isInteger(peripheralInput.txPower) || peripheralInput.txPower < -127 || peripheralInput.txPower > 127) throw new Error('peripheral.txPower 必须为 -127–127 的整数');
    extras.txPower = peripheralInput.txPower; normalizedPeripheral.txPower = extras.txPower;
  }
  if (peripheralInput.appearance !== undefined) {
    if (!Number.isInteger(peripheralInput.appearance) || peripheralInput.appearance < 0 || peripheralInput.appearance > 65535) throw new Error('peripheral.appearance 必须为 0–65535 的整数');
    extras.appearance = peripheralInput.appearance; normalizedPeripheral.appearance = extras.appearance;
  }
  if (peripheralInput.advertiseFlags !== undefined) {
    if (!Number.isInteger(peripheralInput.advertiseFlags) || peripheralInput.advertiseFlags < 0 || peripheralInput.advertiseFlags > 255) throw new Error('peripheral.advertiseFlags 必须为 0–255 的整数');
    extras.advertiseFlags = peripheralInput.advertiseFlags; normalizedPeripheral.advertiseFlags = extras.advertiseFlags;
  }
  if (peripheralInput.serviceSolicitationUuids !== undefined) {
    if (!Array.isArray(peripheralInput.serviceSolicitationUuids) || peripheralInput.serviceSolicitationUuids.length > 16) throw new Error('peripheral.serviceSolicitationUuids 必须为最多 16 项的数组');
    extras.serviceSolicitationUuids = peripheralInput.serviceSolicitationUuids.map((entry, index) => normalizeUuid(entry, 'peripheral.serviceSolicitationUuids[' + index + ']'));
    normalizedPeripheral.serviceSolicitationUuids = extras.serviceSolicitationUuids;
  }
  const { options, writeLimit } = normalizeOptions(draft.options);
  const gatt = compileGatt(draft.gatt);
  let state;
  if (draft.state === undefined) state = {};
  else if (!isPlainObject(draft.state)) throw new Error('state 必须为 JSON 对象');
  else state = draft.state;
  // Device state top-level keys may not use the link. prefix reserved for per-link state.
  const stateLinkConflict = Object.keys(state).find((key) => key.startsWith('link.'));
  if (stateLinkConflict !== undefined) throw new Error('state 顶层 key 不能以 link. 开头：' + stateLinkConflict);
  let linkState;
  if (draft.linkState === undefined) linkState = {};
  else if (!isPlainObject(draft.linkState)) throw new Error('linkState 必须为 JSON 对象');
  else linkState = draft.linkState;
  const behavior = compileBehavior(draft.behavior, { characteristics: gatt.characteristics });
  const normalizedProfile = {
    ...draft, schemaVersion: 3, id: draft.id, name: draft.name.trim(),
    description: draft.description ?? '', category: draft.category ?? 'custom',
    peripheral: normalizedPeripheral, options, gatt: gatt.gatt, state, linkState, behavior: behavior.normalized,
  };
  const peripheral = { deviceId, address, name: peripheralName, rssi, serviceUuids: gatt.serviceUuids, ...extras };
  return {
    profile: normalizedProfile,
    peripheral, options, writeLimit, services: gatt.services, characteristics: gatt.characteristics,
    streams: behavior.streams, rules: behavior.rules, initialState: behavior.initialState,
    state: structuredClone(state), linkState: structuredClone(linkState),
  };
}

export const compileDeviceProfile = compileProfile;
