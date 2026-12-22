// Round 3 P0-3: GATT status codes, characteristic faults and write-rule fail.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compileProfile } from './profile.mjs';
import { compileDevice, createDeviceRuntime } from './device.mjs';
import { createManualClock } from './scheduler.mjs';
import {
  GattError, isGattError,
  ATT_SUCCESS, ATT_INVALID_HANDLE, ATT_READ_NOT_PERMITTED, ATT_WRITE_NOT_PERMITTED, ATT_INSUFFICIENT_AUTHENTICATION,
  ATT_INVALID_OFFSET, ATT_ATTRIBUTE_NOT_FOUND, ATT_INVALID_ATTRIBUTE_VALUE_LENGTH, ATT_UNLIKELY_ERROR,
  GATT_READ_NOT_PERMITTED, GATT_WRITE_NOT_PERMITTED, GATT_INVALID_OFFSET, GATT_ATTRIBUTE_NOT_FOUND,
  GATT_INVALID_ATTRIBUTE_LENGTH, ATT,
} from './gatt-error.mjs';

const u16 = (short) => '0000' + short.toLowerCase() + '-0000-1000-8000-00805f9b34fb';
const base64 = (bytes) => Buffer.from(bytes).toString('base64');

function runtimeFor(compiled, hooks) {
  const clock = createManualClock();
  const events = [];
  const activities = [];
  const runtime = createDeviceRuntime(compiled, {
    clock, hooks,
    emitNotification: (event) => events.push(event),
    emitDisconnected: () => {},
    onActivity: (event) => activities.push(event),
  });
  return { runtime, clock, events, activities };
}

function simpleProfile(extra = {}) {
  return {
    schemaVersion: 3, id: 'custom.simple', name: '简单设备', peripheral: { address: '02:00:00:00:00:91' },
    gatt: { services: [
      { uuid: 'FFF0', characteristics: [
        { uuid: 'FFF1', properties: ['read', 'write', 'writeWithoutResponse', 'notify'], value: 'AA', read: { bytes: [{ u8: 'state.value' }] } },
        { uuid: 'FFF2', properties: ['write', 'writeWithoutResponse'], value: '00' },
      ] },
      { uuid: '180F', characteristics: [{ uuid: '2A19', properties: ['read', 'notify'], value: '55', read: { bytes: [{ u8: 'state.battery' }] } }] },
    ] },
    state: { value: 7, battery: 85 },
    behavior: { streams: [], rules: [] },
    ...extra,
  };
}

function expectGattError(fn, status, message) {
  let caught;
  try { fn(); } catch (error) { caught = error; }
  assert.ok(caught instanceof GattError, 'expected GattError, got ' + (caught ? caught.name + ': ' + caught.message : 'no error'));
  assert.equal(caught instanceof Error, true);
  assert.equal(caught.name, 'GattError');
  assert.equal(caught.gattStatus, status);
  if (message !== undefined) assert.equal(caught.message, message);
  return caught;
}

test('GattError exposes name/gattStatus and gatt-error exports common ATT status constants', () => {
  const error = new GattError(0x05, 'Link is not paired');
  assert.equal(error instanceof Error, true);
  assert.equal(error instanceof GattError, true);
  assert.equal(error.name, 'GattError');
  assert.equal(error.message, 'Link is not paired');
  assert.equal(error.gattStatus, 0x05);
  assert.equal(isGattError(error), true);
  assert.equal(isGattError(new Error('plain')), false);
  assert.equal(Object.hasOwn(error, 'gattStatus'), true);

  // Missing/empty text falls back to a stable 'GATT error 0xNN' message (2-digit uppercase hex).
  assert.equal(new GattError(0x05).message, 'GATT error 0x05');
  assert.equal(new GattError(0x0d, undefined).message, 'GATT error 0x0D');
  assert.equal(new GattError(0x0e, '').message, 'GATT error 0x0E');
  assert.equal(new GattError(0xff).message, 'GATT error 0xFF');
  assert.equal(new GattError(1).message, 'GATT error 0x01');
  for (const bad of [0, 256, -1, 1.5, '5', null, undefined, NaN]) {
    assert.throws(() => new GattError(bad), /1–255/, String(bad));
  }

  assert.equal(ATT_SUCCESS, 0x00);
  assert.equal(ATT_INVALID_HANDLE, 0x01);
  assert.equal(ATT_READ_NOT_PERMITTED, 0x02);
  assert.equal(ATT_WRITE_NOT_PERMITTED, 0x03);
  assert.equal(ATT_INSUFFICIENT_AUTHENTICATION, 0x05);
  assert.equal(ATT_INVALID_OFFSET, 0x07);
  assert.equal(ATT_ATTRIBUTE_NOT_FOUND, 0x0a);
  assert.equal(ATT_INVALID_ATTRIBUTE_VALUE_LENGTH, 0x0d);
  assert.equal(ATT_UNLIKELY_ERROR, 0x0e);
  assert.equal(GATT_READ_NOT_PERMITTED, ATT_READ_NOT_PERMITTED);
  assert.equal(GATT_WRITE_NOT_PERMITTED, ATT_WRITE_NOT_PERMITTED);
  assert.equal(GATT_INVALID_OFFSET, 0x07);
  assert.equal(GATT_ATTRIBUTE_NOT_FOUND, 0x0a);
  assert.equal(GATT_INVALID_ATTRIBUTE_LENGTH, 0x0d);
  assert.equal(ATT.WRITE_NOT_PERMITTED, 0x03);
  assert.equal(ATT.READ_NOT_PERMITTED, 0x02);
  assert.equal(ATT.INVALID_OFFSET, 0x07);
  assert.equal(Object.isFrozen(ATT), true);
});

test('characteristic faults are validated, normalized and omitted from legacy profiles', () => {
  const withFaults = (faults) => simpleProfile({
    id: 'custom.faults-shape',
    gatt: { services: [{ uuid: 'FFF0', characteristics: [
      { uuid: 'FFF1', properties: ['read', 'write', 'notify'], value: 'AA', ...(faults === undefined ? {} : { faults }) },
    ] }] },
  });
  const compiled = compileProfile(withFaults({
    read: 0x05,
    write: { status: 0x0d, times: 2, message: 'busy' },
    subscribe: { status: 0x0e, times: 1 },
    descriptorRead: 0x02,
    descriptorWrite: { status: 3 },
  }));
  const normalized = compiled.profile.gatt.services[0].characteristics[0];
  assert.deepEqual(normalized.faults, {
    read: { status: 5 },
    write: { status: 13, times: 2, message: 'busy' },
    subscribe: { status: 14, times: 1 },
    descriptorRead: { status: 2 },
    descriptorWrite: { status: 3 },
  });
  assert.deepEqual(Object.keys(normalized.faults), ['read', 'write', 'subscribe', 'descriptorRead', 'descriptorWrite']);
  assert.deepEqual(compiled.characteristics.get(u16('FFF0') + '/' + u16('FFF1')).faults, normalized.faults);

  // An empty faults object is accepted and omitted, like other optional shapes.
  const empty = compileProfile(withFaults({}));
  assert.equal(Object.hasOwn(empty.profile.gatt.services[0].characteristics[0], 'faults'), false);
  assert.equal(empty.characteristics.get(u16('FFF0') + '/' + u16('FFF1')).faults, null);

  // Legacy profiles keep their exact normalized shape (no faults key anywhere).
  const legacy = compileProfile(simpleProfile());
  assert.equal(Object.hasOwn(legacy.profile.gatt.services[0].characteristics[0], 'faults'), false);
  assert.deepEqual(legacy.profile.gatt.services[0].characteristics[0], { uuid: u16('FFF1'), properties: ['read', 'writeWithoutResponse', 'write', 'notify'], value: 'AA', read: { bytes: [{ u8: 'state.value' }] } });
  assert.equal(legacy.characteristics.get(u16('FFF0') + '/' + u16('FFF1')).faults, null);

  const invalid = [
    [null, /faults 必须为对象/],
    [[], /faults 必须为对象/],
    ['read', /faults 必须为对象/],
    [{ unknown: 5 }, /faults 包含不支持的键：unknown/],
    [{ read: 0 }, /faults\.read.*1–255/],
    [{ read: 256 }, /faults\.read.*1–255/],
    [{ read: -1 }, /faults\.read.*1–255/],
    [{ read: 1.5 }, /faults\.read.*1–255/],
    [{ read: '5' }, /faults\.read.*1–255/],
    [{ read: null }, /faults\.read.*1–255/],
    [{ read: true }, /faults\.read.*1–255/],
    [{ read: { status: 0 } }, /faults\.read\.status 必须为 1–255 的整数/],
    [{ read: { status: 256 } }, /faults\.read\.status 必须为 1–255 的整数/],
    [{ read: { status: 1.5 } }, /faults\.read\.status 必须为 1–255 的整数/],
    [{ read: { status: '5' } }, /faults\.read\.status 必须为 1–255 的整数/],
    [{ read: {} }, /faults\.read\.status 必须为 1–255 的整数/],
    [{ read: { status: 5, times: 0 } }, /faults\.read\.times 必须为正整数/],
    [{ read: { status: 5, times: -1 } }, /faults\.read\.times 必须为正整数/],
    [{ read: { status: 5, times: 1.5 } }, /faults\.read\.times 必须为正整数/],
    [{ read: { status: 5, times: '1' } }, /faults\.read\.times 必须为正整数/],
    [{ read: { status: 5, times: null } }, /faults\.read\.times 必须为正整数/],
    [{ read: { status: 5, foo: true } }, /faults\.read 包含不支持的属性：foo/],
    [{ read: { status: 5, message: '' } }, /faults\.read\.message 必须为非空字符串/],
    [{ read: { status: 5, message: '   ' } }, /faults\.read\.message 必须为非空字符串/],
    [{ read: { status: 5, message: 7 } }, /faults\.read\.message 必须为非空字符串/],
    [{ descriptorRead: { status: 300 } }, /faults\.descriptorRead\.status 必须为 1–255 的整数/],
    [{ descriptorWrite: { status: 5, times: 0 } }, /faults\.descriptorWrite\.times 必须为正整数/],
    [{ subscribe: [] }, /faults\.subscribe.*1–255/],
  ];
  for (const [faults, pattern] of invalid) assert.throws(() => compileProfile(withFaults(faults)), pattern, JSON.stringify(faults));
});

test('read and write faults consume per-link counters: one-shot exhausts, persistent repeats', () => {
  const profile = simpleProfile({
    id: 'custom.faults-runtime',
    gatt: { services: [{ uuid: 'FFF0', characteristics: [
      { uuid: 'FFF1', properties: ['read', 'write', 'notify'], value: 'AA',
        faults: { read: { status: 0x05, times: 1 }, write: { status: 0x0c, message: 'Write busy' } } },
      { uuid: 'FFF2', properties: ['read', 'write'], value: '00',
        faults: { write: { status: 0x03, times: 2, message: 'Write denied' } } },
    ] }] },
  });
  const compiled = compileDevice(profile);
  let hookCalls = 0;
  const { runtime, activities } = runtimeFor(compiled, {
    onRead() { hookCalls += 1; return undefined; },
  });
  const a = runtime.connect({ deviceId: compiled.peripheral.deviceId, connectionId: 'a' });
  const b = runtime.connect({ deviceId: compiled.peripheral.deviceId, connectionId: 'b' });
  const readA = () => runtime.read(a, { serviceUuid: 'FFF0', characteristicUuid: 'FFF1' }).value;
  const readB = () => runtime.read(b, { serviceUuid: 'FFF0', characteristicUuid: 'FFF1' }).value;

  // One-shot read fault: GattError(0x05) + default message, then the same link succeeds.
  expectGattError(readA, 0x05, 'GATT error 0x05');
  assert.equal(hookCalls, 0, 'fault is raised before onRead and before any value is produced');
  assert.equal(readA(), base64([0xaa]));
  assert.equal(hookCalls, 1);

  // Per-link counters: link b still gets its own one-shot fault, then succeeds too.
  expectGattError(readB, 0x05, 'GATT error 0x05');
  assert.equal(hookCalls, 1);
  assert.equal(readB(), base64([0xaa]));
  assert.equal(hookCalls, 2);

  // Persistent write fault (times omitted): every offset-0 write fails with the custom text.
  const write1 = (token, bytes) => runtime.prepareWrite(token, { serviceUuid: 'FFF0', characteristicUuid: 'FFF1', bytes: Buffer.from(bytes), withResponse: true });
  for (let i = 0; i < 3; i += 1) expectGattError(() => write1(a, [1]), 0x0c, 'Write busy');
  expectGattError(() => write1(b, [1]), 0x0c, 'Write busy');
  assert.equal(runtime.stateSnapshot().value, 7, 'failed writes never reach the rules');

  // Finite write fault (times: 2) is counted per link, not globally.
  const write2 = (token, bytes) => runtime.prepareWrite(token, { serviceUuid: 'FFF0', characteristicUuid: 'FFF2', bytes: Buffer.from(bytes), withResponse: true });
  expectGattError(() => write2(a, [9]), 0x03, 'Write denied');
  expectGattError(() => write2(a, [9]), 0x03, 'Write denied');
  assert.equal(runtime.read(a, { serviceUuid: 'FFF0', characteristicUuid: 'FFF2' }).value, base64([0]), 'failed writes do not update the current value');
  const okA = write2(a, [9]);
  runtime.commitWrite(okA);
  assert.equal(runtime.read(a, { serviceUuid: 'FFF0', characteristicUuid: 'FFF2' }).value, base64([9]));

  // b has its own two faults even though a already exhausted its counter.
  expectGattError(() => write2(b, [9]), 0x03, 'Write denied');
  expectGattError(() => write2(b, [9]), 0x03, 'Write denied');
  runtime.commitWrite(write2(b, [8]));
  assert.equal(runtime.read(a, { serviceUuid: 'FFF0', characteristicUuid: 'FFF2' }).value, base64([8]));

  // commitWrite never re-consumes or re-applies a write fault: a's next write stays clean.
  runtime.commitWrite(write2(a, [7]));
  assert.equal(runtime.read(a, { serviceUuid: 'FFF0', characteristicUuid: 'FFF2' }).value, base64([7]));
  // The persistent fault still fires after all the one-shot counters were exercised.
  expectGattError(() => write1(a, [2]), 0x0c, 'Write busy');
  assert.ok(activities.every((event) => event.action !== 'state.change'));
});

test('descriptor and subscribe faults share per-link counters and validate before consuming', () => {
  const profile = simpleProfile({
    id: 'custom.faults-desc-sub',
    gatt: { services: [{ uuid: 'FFF0', characteristics: [
      { uuid: 'FFF1', properties: ['read', 'write', 'notify'], value: 'AA',
        descriptors: [
          { uuid: '2901', value: { text: 'Name' }, readable: true, writable: true },
          { uuid: '2903', value: '0100', readable: true, writable: true },
        ],
        faults: { descriptorRead: { status: 0x05, times: 1 }, descriptorWrite: { status: 0x0c, times: 1 } } },
      { uuid: 'FFF2', properties: ['read', 'notify'], value: 'BB', faults: { subscribe: { status: 0x0e, times: 1 } } },
      { uuid: 'FFF3', properties: ['notify'], value: 'CC', faults: { subscribe: 0x05 } },
      { uuid: 'FFF4', properties: ['read'], value: 'DD' },
    ] }] },
  });
  const compiled = compileDevice(profile);
  const { runtime } = runtimeFor(compiled);
  const a = runtime.connect({ deviceId: compiled.peripheral.deviceId, connectionId: 'a' });
  const b = runtime.connect({ deviceId: compiled.peripheral.deviceId, connectionId: 'b' });
  const descRead = (token, descriptorUuid) => runtime.readDescriptor(token, { serviceUuid: 'FFF0', characteristicUuid: 'FFF1', descriptorUuid });
  const descWrite = (token, descriptorUuid, value) => runtime.writeDescriptor(token, { serviceUuid: 'FFF0', characteristicUuid: 'FFF1', descriptorUuid, value });

  // descriptorRead fault: one-shot per link, shared by every descriptor of the characteristic.
  expectGattError(() => descRead(a, '2901'), 0x05, 'GATT error 0x05');
  assert.equal(descRead(a, '2903').value, base64([1, 0]));
  expectGattError(() => descRead(b, '2903'), 0x05, 'GATT error 0x05');
  assert.equal(Buffer.from(descRead(b, '2901').value, 'base64').toString('utf8'), 'Name');

  // descriptorWrite fault: invalid values fail with 0x0D and do not consume the fault.
  expectGattError(() => descWrite(b, '2901', '%%%'), 0x0d, 'Invalid descriptor value');
  expectGattError(() => descWrite(b, '2901', 5), 0x0d, 'Invalid descriptor value');
  expectGattError(() => descWrite(b, '2901', base64(Buffer.from('Changed'))), 0x0c, 'GATT error 0x0C');
  assert.equal(Buffer.from(descRead(b, '2901').value, 'base64').toString('utf8'), 'Name', 'failed descriptor write leaves the value untouched');
  assert.deepEqual(descWrite(b, '2901', base64(Buffer.from('Changed'))), {});
  assert.equal(Buffer.from(descRead(b, '2901').value, 'base64').toString('utf8'), 'Changed');
  // a still has its own descriptorWrite fault.
  expectGattError(() => descWrite(a, '2901', base64(Buffer.from('Changed'))), 0x0c, 'GATT error 0x0C');
  descWrite(a, '2901', base64(Buffer.from('Changed')));

  // subscribe fault: raised by prepareSubscribe before any subscription state changes.
  const sub = (token, characteristicUuid, enabled = true) => runtime.prepareSubscribe(token, { serviceUuid: 'FFF0', characteristicUuid, enabled });
  expectGattError(() => sub(a, 'FFF2'), 0x0e, 'GATT error 0x0E');
  assert.equal(runtime.linkInfo(a).subscribed, false);
  runtime.commitSubscribe(sub(a, 'FFF2'));
  assert.equal(runtime.linkInfo(a).subscribed, true);
  // b's one-shot subscribe fault is independent of a's subscription.
  expectGattError(() => sub(b, 'FFF2'), 0x0e, 'GATT error 0x0E');
  runtime.commitSubscribe(sub(b, 'FFF2'));
  assert.equal(runtime.linkInfo(b).subscribed, true);

  // Persistent subscribe fault fires on every attempt.
  for (let i = 0; i < 3; i += 1) expectGattError(() => sub(a, 'FFF3'), 0x05, 'GATT error 0x05');
  // Invalid enabled value is rejected before consuming; semantic capability errors take precedence.
  expectGattError(() => sub(a, 'FFF2', 'yes'), 0x0d, 'Unsupported operation');
  expectGattError(() => sub(a, 'FFF4'), 0x03, 'Characteristic does not support notifications');
  expectGattError(() => descRead(a, '2999'), 0x0a, 'Unknown descriptor');
});

test('write rules with fail validate, reject matching payloads in checkWrite, and never re-apply on commitWrite', () => {
  const withRule = (rule) => simpleProfile({ id: 'custom.rule-fail', behavior: { streams: [], rules: [rule] } });
  const rejectRule = { name: 'reject', characteristic: 'FFF0/FFF2', match: { type: 'hex', value: 'FF' }, fail: { status: 5 } };
  const compiledRule = compileProfile(withRule(rejectRule));
  assert.deepEqual(compiledRule.profile.behavior.rules[0].fail, { status: 5 });
  assert.deepEqual(compiledRule.profile.behavior.rules[0].match, { type: 'hex', value: 'FF' });
  assert.equal(compiledRule.rules[0].fail.status, 5);
  assert.equal(compiledRule.rules[0].fail.message, undefined);
  const legacyRule = compileProfile(withRule({ name: 'ok', characteristic: 'FFF0/FFF2', set: { value: 1 } }));
  assert.equal(Object.hasOwn(legacyRule.profile.behavior.rules[0], 'fail'), false);

  const invalid = [
    [{ ...rejectRule, fail: null }, /fail 必须为对象/],
    [{ ...rejectRule, fail: 5 }, /fail 必须为对象/],
    [{ ...rejectRule, fail: {} }, /fail\.status 必须为 1–255 的整数/],
    [{ ...rejectRule, fail: { status: 0 } }, /fail\.status 必须为 1–255 的整数/],
    [{ ...rejectRule, fail: { status: 256 } }, /fail\.status 必须为 1–255 的整数/],
    [{ ...rejectRule, fail: { status: 5.5 } }, /fail\.status 必须为 1–255 的整数/],
    [{ ...rejectRule, fail: { status: '5' } }, /fail\.status 必须为 1–255 的整数/],
    [{ ...rejectRule, fail: { status: 5, message: '' } }, /fail\.message 必须为非空字符串/],
    [{ ...rejectRule, fail: { status: 5, message: 7 } }, /fail\.message 必须为非空字符串/],
    [{ ...rejectRule, fail: { status: 5, times: 1 } }, /fail 包含不支持的属性：times/],
    [{ ...rejectRule, characteristic: 'FFF0/FFF1', on: 'read', match: undefined, fail: { status: 5 } }, /fail 仅支持 on:"write"/],
    [{ ...rejectRule, set: { value: 1 } }, /fail 与 set 互斥/],
    [{ ...rejectRule, notify: [{ characteristic: 'FFF0/FFF1', value: '00' }] }, /fail 与 notify 互斥/],
    [{ ...rejectRule, startStreams: ['missing'] }, /fail 与 startStreams 互斥/],
    [{ ...rejectRule, stopStreams: ['missing'] }, /fail 与 stopStreams 互斥/],
    [{ ...rejectRule, disconnect: true }, /fail 与 disconnect 互斥/],
    [{ ...rejectRule, delayMs: 10 }, /fail 与 delayMs 互斥/],
    [{ ...rejectRule, nextState: 'armed' }, /fail 与 nextState 互斥/],
  ];
  for (const [rule, pattern] of invalid) assert.throws(() => compileProfile(withRule(rule)), pattern, JSON.stringify(rule));
  for (const extra of [{ set: {} }, { notify: [] }, { startStreams: [] }, { stopStreams: [] }, { disconnect: false }]) {
    assert.equal(compileProfile(withRule({ ...rejectRule, ...extra })).profile.behavior.rules[0].fail.status, 5, JSON.stringify(extra));
  }
  assert.equal(compileProfile(withRule({ ...rejectRule, whenState: 'armed' })).profile.behavior.rules[0].whenState, 'armed');

  const profile = {
    schemaVersion: 3, id: 'custom.rule-fail-runtime', name: 'Rule Fail Runtime', peripheral: { address: '02:00:00:00:00:b9' },
    gatt: { services: [{ uuid: 'FFF0', characteristics: [
      { uuid: 'FFF1', properties: ['read', 'write', 'notify'], value: '01', read: { bytes: [{ u8: 'state.value' }] } },
      { uuid: 'FFF2', properties: ['write'], value: '00', faults: { write: { status: 0x0c, times: 1, message: 'Write fault' } } },
    ] }] },
    state: { value: 1, hits: 0, armed: false },
    // Rule order is significant (first match wins): fail rules that should reject sit before the catch-all,
    // while 'shadowed reject CC' sits after it and therefore must never fire for CC.
    behavior: { streams: [], rules: [
      { name: 'arm', characteristic: 'FFF0/FFF1', match: { type: 'hex', value: 'A1' }, set: { armed: true }, nextState: 'armed' },
      { name: 'reject FF', characteristic: 'FFF0/FFF1', match: { type: 'hex', value: 'FF' }, fail: { status: 0x05, message: 'Rejected by device' } },
      { name: 'armed reject', characteristic: 'FFF0/FFF1', match: { type: 'hex', value: 'BB' }, whenState: 'armed', fail: { status: 0x0e } },
      { name: 'catch-all', characteristic: 'FFF0/FFF1', match: { type: 'any' }, set: { hits: { add: 1 } },
        notify: [{ characteristic: 'FFF0/FFF1', value: { bytes: [{ u8: 'state.hits' }] } }] },
      { name: 'shadowed reject CC', characteristic: 'FFF0/FFF1', match: { type: 'hex', value: 'CC' }, fail: { status: 0x03, message: 'Shadowed fail' } },
      { name: 'fault then fail', characteristic: 'FFF0/FFF2', match: { type: 'hex', value: 'FF' }, fail: { status: 0x03 } },
    ] },
  };
  const compiled = compileDevice(profile);
  assert.equal(Object.hasOwn(compiled.profile.behavior.rules[0], 'fail'), false);
  assert.deepEqual(compiled.profile.behavior.rules[1].fail, { status: 5, message: 'Rejected by device' });
  assert.deepEqual(compiled.profile.behavior.rules[2].fail, { status: 14 });
  assert.equal(Object.hasOwn(compiled.profile.behavior.rules[3], 'fail'), false);
  assert.deepEqual(compiled.profile.behavior.rules[4].fail, { status: 3, message: 'Shadowed fail' });
  assert.deepEqual(compiled.profile.behavior.rules[5].fail, { status: 3 });
  const { runtime, clock, events, activities } = runtimeFor(compiled);
  const token = runtime.connect({ deviceId: compiled.peripheral.deviceId });
  const writeRequest = (payload, extra = {}) => ({ serviceUuid: 'FFF0', characteristicUuid: 'FFF1', withResponse: true, value: base64(payload), ...extra });
  const failEvents = () => activities.filter((event) => event.action === 'behavior.fail');
  runtime.commitSubscribe(runtime.prepareSubscribe(token, { serviceUuid: 'FFF0', characteristicUuid: 'FFF1', enabled: true }));

  // (a) A fail rule before the catch-all rejects matching payloads from checkWrite.
  expectGattError(() => runtime.checkWrite(token, writeRequest([0xff])), 0x05, 'Rejected by device');
  assert.equal(failEvents().length, 1);
  assert.equal(failEvents()[0].frame.rule, 'reject FF');
  assert.equal(failEvents()[0].frame.status, 0x05);
  assert.equal(failEvents()[0].frame.characteristic, 'FFF0/FFF1');
  // A direct runtime caller may pass pre-decoded bytes too.
  expectGattError(() => runtime.checkWrite(token, { serviceUuid: 'FFF0', characteristicUuid: 'FFF1', bytes: Buffer.from([0xff]) }), 0x05, 'Rejected by device');
  assert.equal(failEvents().length, 2);

  // (b) A non-fail rule before a fail rule wins: CC is not rejected; scanning stops at catch-all and
  // commitWrite applies that first rule. The later 'shadowed reject CC' fail rule never runs.
  assert.equal(runtime.checkWrite(token, writeRequest([0xcc])), undefined);
  assert.equal(failEvents().length, 2, 'no behavior.fail for CC');
  assert.equal(failEvents().some((event) => event.frame.rule === 'shadowed reject CC'), false);
  runtime.commitWrite(runtime.prepareWrite(token, { serviceUuid: 'FFF0', characteristicUuid: 'FFF1', bytes: Buffer.from([0xcc]), withResponse: true }));
  assert.equal(runtime.stateSnapshot().hits, 1, 'the first matching catch-all rule applied');
  clock.advance(0);
  assert.deepEqual(events.map((event) => event.value), [base64([1])]);
  assert.equal(activities.some((event) => event.action === 'behavior.hit' && event.frame.rule === 'shadowed reject CC'), false);

  // Non-matching payloads, malformed base64 and oversized payloads pass through to the existing validation paths.
  assert.equal(runtime.checkWrite(token, writeRequest([0x01])), undefined);
  assert.equal(runtime.checkWrite(token, { ...writeRequest([0xff]), value: '%%%' }), undefined);
  assert.equal(runtime.checkWrite(token, writeRequest(Buffer.alloc(513, 1))), undefined);
  // Invalid write type is still 0x03 with the legacy text, before fail-rule matching.
  expectGattError(() => runtime.checkWrite(token, { ...writeRequest([0xff]), withResponse: false }), 0x03, 'Unsupported write type');
  expectGattError(() => runtime.checkWrite(token, writeRequest([0xff], { characteristicUuid: 'FFFF' })), 0x0a, 'Unknown characteristic');
  expectGattError(() => runtime.checkWrite(token, writeRequest([0xff], { characteristicUuid: 'FFF2', withResponse: false })), 0x03, 'Unsupported write type');
  // The checkWrite rejection for FFF2 never consumed its one-shot characteristic write fault or applied the fail rule.
  expectGattError(() => runtime.checkWrite(token, { serviceUuid: 'FFF0', characteristicUuid: 'FFF2', withResponse: true, value: base64([0xff]) }), 0x03, 'GATT error 0x03');
  assert.equal(failEvents().at(-1).frame.rule, 'fault then fail');
  expectGattError(() => runtime.prepareWrite(token, { serviceUuid: 'FFF0', characteristicUuid: 'FFF2', bytes: Buffer.from([0xff]), withResponse: true }), 0x0c, 'Write fault');
  // The fail rule keeps rejecting FF; its status comes from the rule, while the one-shot write fault is now exhausted.
  expectGattError(() => runtime.checkWrite(token, { serviceUuid: 'FFF0', characteristicUuid: 'FFF2', withResponse: true, value: base64([0xff]) }), 0x03, 'GATT error 0x03');
  assert.equal(runtime.checkWrite(token, { serviceUuid: 'FFF0', characteristicUuid: 'FFF2', withResponse: true, value: base64([0x02]) }), undefined);

  // Normal write flow: checkWrite passes for non-failing payloads and commitWrite applies the first rule.
  runtime.commitWrite(runtime.prepareWrite(token, { serviceUuid: 'FFF0', characteristicUuid: 'FFF1', bytes: Buffer.from([0x01]), withResponse: true }));
  clock.advance(0);
  assert.equal(runtime.stateSnapshot().hits, 2);
  assert.equal(events.length, 2);
  assert.equal(events.at(-1).value, base64([2]));

  // whenState guards a fail rule: BB passes before arming (falls through to catch-all), fails after the arm rule updates behavior state.
  assert.equal(runtime.checkWrite(token, writeRequest([0xbb])), undefined);
  runtime.commitWrite(runtime.prepareWrite(token, { serviceUuid: 'FFF0', characteristicUuid: 'FFF1', bytes: Buffer.from([0xa1]), withResponse: true }));
  clock.advance(0);
  assert.equal(runtime.stateSnapshot().armed, true);
  assert.equal(runtime.stateSnapshot().hits, 2, 'the first matching arm rule preempts catch-all');
  expectGattError(() => runtime.checkWrite(token, writeRequest([0xbb])), 0x0e, 'GATT error 0x0E');
  assert.equal(failEvents().at(-1).frame.rule, 'armed reject');

  // commitWrite itself never applies fail rules: a direct prepare/commit for FFF2 does not throw or apply the fail.
  const direct = runtime.prepareWrite(token, { serviceUuid: 'FFF0', characteristicUuid: 'FFF2', bytes: Buffer.from([0xff]), withResponse: true });
  const failBefore = failEvents().length;
  const hitBefore = activities.filter((event) => event.action === 'behavior.hit' && event.frame.rule === 'fault then fail').length;
  assert.equal(runtime.commitWrite(direct), undefined);
  assert.equal(failEvents().length, failBefore);
  assert.equal(activities.filter((event) => event.action === 'behavior.hit' && event.frame.rule === 'fault then fail').length, hitBefore);
  assert.equal(activities.at(-1).action, 'behavior.miss');
});

test('runtime semantic failures are GattError with standard ATT statuses and keep legacy texts', () => {
  const profile = simpleProfile({
    id: 'custom.status-map', options: { maxWriteLength: 4, pairing: 'required' },
    gatt: { services: [{ uuid: 'FFF0', characteristics: [
      { uuid: 'FFF1', properties: ['read', 'write', 'notify'], value: 'AA', descriptors: [
        { uuid: '2901', value: { text: 'Name' }, readable: true, writable: false },
        { uuid: '2903', value: '0100', readable: false, writable: true },
      ] },
      { uuid: 'FFF2', properties: ['read'], value: '02' },
      { uuid: 'FFF3', properties: ['write'], value: '03' },
    ] }] },
  });
  const compiled = compileDevice(profile);
  const { runtime } = runtimeFor(compiled);
  const token = runtime.connect({ deviceId: compiled.peripheral.deviceId });
  const read = () => runtime.read(token, { serviceUuid: 'FFF0', characteristicUuid: 'FFF1' });
  const write = (extra = {}) => runtime.prepareWrite(token, { serviceUuid: 'FFF0', characteristicUuid: 'FFF1', bytes: Buffer.from([1]), withResponse: true, ...extra });
  const subscribe = (extra = {}) => runtime.prepareSubscribe(token, { serviceUuid: 'FFF0', characteristicUuid: 'FFF1', enabled: true, ...extra });
  const descRead = (descriptorUuid) => runtime.readDescriptor(token, { serviceUuid: 'FFF0', characteristicUuid: 'FFF1', descriptorUuid });
  const descWrite = (descriptorUuid, value) => runtime.writeDescriptor(token, { serviceUuid: 'FFF0', characteristicUuid: 'FFF1', descriptorUuid, value });

  // Unpaired links fail every GATT operation with 0x05 and keep the legacy text.
  expectGattError(read, 0x05, 'Link is not paired');
  expectGattError(write, 0x05, 'Link is not paired');
  expectGattError(subscribe, 0x05, 'Link is not paired');
  expectGattError(() => descRead('2901'), 0x05, 'Link is not paired');
  expectGattError(() => descWrite('2903', base64([1])), 0x05, 'Link is not paired');
  runtime.pair(token);

  // Unknown characteristic / descriptor -> 0x0A.
  expectGattError(() => runtime.read(token, { serviceUuid: 'FFFF', characteristicUuid: 'FFFF' }), 0x0a, 'Unknown characteristic');
  expectGattError(() => runtime.read(token, { serviceUuid: 'not-a-uuid', characteristicUuid: 'FFF1' }), 0x0a, 'Unknown characteristic');
  expectGattError(() => runtime.prepareWrite(token, { serviceUuid: 'FFF0', characteristicUuid: 'FFFF', bytes: Buffer.from([1]), withResponse: true }), 0x0a, 'Unknown characteristic');
  expectGattError(() => descRead('2999'), 0x0a, 'Unknown descriptor');
  expectGattError(() => descRead('not-a-uuid'), 0x0a, 'Unknown descriptor');
  expectGattError(() => descWrite('2999', base64([1])), 0x0a, 'Unknown descriptor');

  // Read/write permissions and write limits -> 0x02 / 0x03 / 0x0D with legacy messages.
  expectGattError(() => runtime.read(token, { serviceUuid: 'FFF0', characteristicUuid: 'FFF3' }), 0x02, 'Characteristic is not readable');
  expectGattError(() => runtime.prepareWrite(token, { serviceUuid: 'FFF0', characteristicUuid: 'FFF2', bytes: Buffer.from([1]), withResponse: false }), 0x03, 'Unsupported write type');
  expectGattError(() => write({ withResponse: false }), 0x03, 'Unsupported write type');
  expectGattError(() => write({ withResponse: 'yes' }), 0x03, 'Unsupported write type');
  expectGattError(() => write({ bytes: Buffer.alloc(5, 1) }), 0x0d, 'Value exceeds write limit (4 bytes)');
  expectGattError(() => runtime.prepareSubscribe(token, { serviceUuid: 'FFF0', characteristicUuid: 'FFF2', enabled: true }), 0x03, 'Characteristic does not support notifications');
  expectGattError(() => subscribe({ enabled: 'yes' }), 0x0d, 'Unsupported operation');

  // Descriptor permissions and invalid values -> 0x02 / 0x03 / 0x0D.
  expectGattError(() => descRead('2903'), 0x02, 'Descriptor is not readable');
  expectGattError(() => descWrite('2901', base64([1])), 0x03, 'Descriptor is not writable');
  expectGattError(() => descWrite('2903', '%%%'), 0x0d, 'Invalid descriptor value');
  expectGattError(() => runtime.writeDescriptor(token, { serviceUuid: 'FFF0', characteristicUuid: 'FFF1', descriptorUuid: '2903', value: 5 }), 0x0d, 'Invalid descriptor value');
  assert.equal(Buffer.from(descRead('2901').value, 'base64').toString('utf8'), 'Name');
  assert.deepEqual(descWrite('2903', base64([9])), {});

  // Manual notifications and MTU requests use 0x0D for invalid values and 0x0A/0x03 for bad targets.
  expectGattError(() => runtime.notifyManual(token, { value: '%%%' }), 0x0d, 'Invalid notification value');
  expectGattError(() => runtime.notifyManual(token, { value: 5 }), 0x0d, 'Invalid notification value');
  expectGattError(() => runtime.notifyManual(token, { value: base64([1]), target: { serviceUuid: 'FFF0', characteristicUuid: 'FFFF' } }), 0x0a, 'Unknown characteristic');
  expectGattError(() => runtime.notifyManual(token, { value: base64([1]), target: { serviceUuid: 'FFF0', characteristicUuid: 'FFF2' } }), 0x03, 'Notification is not supported');
  expectGattError(() => runtime.notifyManual(token, { value: base64([1]), target: 'bad' }), 0x0d, '通知目标格式无效');
  expectGattError(() => runtime.requestMtu(token, 22), 0x0d, 'requested mtu 必须为 23–517 的整数');
  expectGattError(() => runtime.requestMtu(token, 518), 0x0d, 'requested mtu 必须为 23–517 的整数');
  assert.deepEqual(runtime.requestMtu(token, 100), { mtu: 100, maxWriteLength: 4 });

  // Non-GATT link/session errors keep their plain Error shape without gattStatus.
  let notConnected;
  try { runtime.read('missing-link', { serviceUuid: 'FFF0', characteristicUuid: 'FFF1' }); } catch (error) { notConnected = error; }
  assert.equal(notConnected instanceof GattError, false);
  assert.equal(notConnected.message, 'Not connected');
  assert.equal('gattStatus' in notConnected, false);
  let unknownDevice;
  try { runtime.connect({ deviceId: 'missing', address: 'missing' }); } catch (error) { unknownDevice = error; }
  assert.equal(unknownDevice instanceof GattError, false);
  assert.equal(unknownDevice.message, 'Unknown device');
  // 0x07 is exported for P1 invalid-offset handling; runtime offsets are not implemented in P0.
  assert.equal(ATT_INVALID_OFFSET, 0x07);
});
