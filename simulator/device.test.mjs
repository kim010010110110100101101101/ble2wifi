import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  compileProfile, compileDeviceProfile, deviceIdForId, effectiveWriteLimit, propertyBits, wireUuid,
} from './profile.mjs';
import { compileDevice, createDeviceRuntime } from './device.mjs';
import { compilePack, getPack, listPacks, listBuiltinProfiles, getBuiltinProfile } from './packs.mjs';
import { createManualClock } from './scheduler.mjs';
import { validateValueSpec, evaluateValue, validateScalarSpec, evaluateScalar, valueSpecUsesPayload } from './values.mjs';
import { genericSdkProfile } from './fixtures/generic-sdk-profile.mjs';

const u16 = (short) => '0000' + short.toLowerCase() + '-0000-1000-8000-00805f9b34fb';
const base64 = (bytes) => Buffer.from(bytes).toString('base64');

function minimal(overrides = {}) {
  return {
    schemaVersion: 3,
    id: 'custom.minimal',
    name: '最小设备',
    peripheral: { address: '02:00:00:00:00:90', name: 'Min-90' },
    gatt: { services: [{ uuid: 'FFF0', characteristics: [{ uuid: 'FFF1', properties: ['read', 'write', 'notify'] }] }] },
    ...overrides,
  };
}

function runtimeFor(compiled, hooks) {
  const clock = createManualClock();
  const events = [];
  const activities = [];
  const disconnects = [];
  const runtime = createDeviceRuntime(compiled, {
    clock, hooks,
    emitNotification: (event) => events.push(event),
    emitDisconnected: (event) => disconnects.push(event),
    onActivity: (event) => activities.push(event),
  });
  const notifications = () => events.filter((event) => event.value !== undefined || event.ackRequired !== undefined);
  return { runtime, clock, events, activities, disconnects, notifications };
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

test('compileProfile fills v3 defaults, stable identity and normalized GATT', () => {
  const compiled = compileProfile(minimal());
  assert.equal(compiled.profile.id, 'custom.minimal');
  assert.equal(compiled.peripheral.deviceId, deviceIdForId('custom.minimal'));
  assert.match(compiled.peripheral.deviceId, /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/);
  assert.equal(compileProfile(minimal()).peripheral.deviceId, compiled.peripheral.deviceId);
  assert.notEqual(compileProfile(minimal({ id: 'custom.other' })).peripheral.deviceId, compiled.peripheral.deviceId);
  assert.equal(compiled.peripheral.name, 'Min-90');
  assert.equal(compiled.peripheral.rssi, -46);
  assert.deepEqual(compiled.peripheral.serviceUuids, [u16('FFF0')]);
  assert.equal(compiled.profile.peripheral.chunkSize, 20);
  assert.equal(compiled.profile.peripheral.notificationIntervalMs, 0);
  assert.deepEqual(compiled.profile.options, { mtu: null, maxWriteLength: null, indicationAck: false, pairing: 'none' });
  assert.deepEqual(compiled.profile.behavior, { initialState: 'start', streams: [], rules: [] });
  assert.deepEqual(compiled.profile.state, {});
  assert.equal(compiled.writeLimit, 512);
  assert.equal(effectiveWriteLimit({}), 512);
  assert.equal(effectiveWriteLimit({ mtu: 27 }), 24);
  assert.equal(effectiveWriteLimit({ mtu: 27, maxWriteLength: 10 }), 10);
  assert.equal(effectiveWriteLimit({ mtu: 517 }), 512);
  assert.equal(effectiveWriteLimit({ maxWriteLength: 1024 }), 1024);
  assert.deepEqual(compiled.services, [{ uuid: u16('FFF0'), characteristics: [{ uuid: u16('FFF1'), properties: 2 | 8 | 16 }] }]);
  assert.equal(compiled.characteristics.get(u16('FFF0') + '/' + u16('FFF1')).mask, 26);
  assert.equal(compiled.profile.gatt.services[0].characteristics[0].uuid, u16('FFF1'));
  assert.equal(compiled.profile.gatt.services[0].uuid, u16('FFF0'));
  assert.equal(compileDeviceProfile, compileProfile);
  assert.equal(wireUuid('FFF0'), u16('FFF0'));
  assert.equal(propertyBits(['read', 'notify']), 18);
});

test('compileProfile rejects invalid profiles, references and values with clear errors', () => {
  const bad = (label, mutate, pattern) => {
    const profile = minimal();
    profile.gatt.services[0].characteristics.push({ uuid: 'FFF2', properties: ['read'] });
    mutate(profile);
    assert.throws(() => compileProfile(profile), pattern, label);
  };
  assert.throws(() => compileProfile(null), /JSON 对象/);
  bad('schemaVersion', (p) => { p.schemaVersion = 2; }, /schemaVersion/);
  bad('id', (p) => { p.id = 'Bad ID'; }, /设备 id/);
  bad('missing address', (p) => { p.peripheral.address = undefined; }, /address/);
  bad('address', (p) => { p.peripheral.address = '02:00:00:00:00'; }, /address/);
  bad('name', (p) => { p.name = ''; }, /name/);
  bad('gatt', (p) => { p.gatt = {}; }, /gatt.services/);
  bad('duplicate service', (p) => { p.gatt.services.push({ uuid: 'FFF0', characteristics: [] }); }, /服务 UUID 重复/);
  bad('duplicate char', (p) => { p.gatt.services[0].characteristics.push({ uuid: 'FFF1', properties: ['read'] }); }, /特征 UUID 重复/);
  bad('property', (p) => { p.gatt.services[0].characteristics[0].properties = ['read', 'fly']; }, /属性/);
  bad('empty properties', (p) => { p.gatt.services[0].characteristics[0].properties = []; }, /properties/);
  bad('options mtu', (p) => { p.options = { mtu: 5 }; }, /mtu/);
  bad('options maxWriteLength', (p) => { p.options = { maxWriteLength: 8193 }; }, /maxWriteLength/);
  bad('options pairing', (p) => { p.options = { pairing: 'optional' }; }, /pairing/);
  bad('state', (p) => { p.state = []; }, /state/);
  bad('unknown stream characteristic', (p) => { p.behavior = { streams: [{ id: 's', characteristic: 'FFF0/FFFF', everyMs: 10, value: '00' }] }; }, /不存在/);
  bad('stream target not notifiable', (p) => { p.behavior = { streams: [{ id: 's', characteristic: 'FFF0/FFF2', everyMs: 10, value: '00' }] }; }, /不支持通知/);
  bad('stream everyMs', (p) => { p.behavior = { streams: [{ id: 's', characteristic: 'FFF0/FFF1', everyMs: 0, value: '00' }] }; }, /everyMs/);
  bad('stream value payload', (p) => { p.behavior = { streams: [{ id: 's', characteristic: 'FFF0/FFF1', everyMs: 10, value: { payload: true } }] }; }, /payload/);
  bad('characteristic value payload', (p) => { p.gatt.services[0].characteristics[0].value = { payload: true }; }, /payload/);
  bad('characteristic read payload', (p) => { p.gatt.services[0].characteristics[0].read = { bytes: [{ u8: 'payload', offset: 0 }] }; }, /payload/);
  bad('descriptor value payload', (p) => { p.gatt.services[0].characteristics[1].descriptors = [{ uuid: '2901', value: { payload: true } }]; }, /payload/);
  bad('stream start', (p) => { p.behavior = { streams: [{ id: 's', characteristic: 'FFF0/FFF1', start: 'timer', everyMs: 10, value: '00' }] }; }, /start/);
  bad('rule trigger not writable', (p) => { p.behavior = { rules: [{ characteristic: 'FFF0/FFF2', notify: [{ characteristic: 'FFF0/FFF1', value: '00' }] }] }; }, /不支持写入/);
  bad('rule target not notifiable', (p) => { p.behavior = { rules: [{ characteristic: 'FFF0/FFF1', notify: [{ characteristic: 'FFF0/FFF2', value: '00' }] }] }; }, /不支持通知/);
  bad('rule unknown stream', (p) => { p.behavior = { rules: [{ characteristic: 'FFF0/FFF1', startStreams: ['missing'] }] }; }, /不存在的流/);
  bad('rule payload offset', (p) => { p.behavior = { rules: [{ characteristic: 'FFF0/FFF1', set: { value: { u8: 'payload' } } }] }; }, /offset/);
  bad('invalid value spec', (p) => { p.gatt.services[0].characteristics[0].value = { bytes: [256] }; }, /0–255/);
});

test('ValueSpec and ScalarSpec evaluate bytes, state and payload extraction', () => {
  const state = { hr: 72, big: 0x1234, raw: 'AB', text: 'Hi' };
  const payload = Buffer.from([0x10, 0x20, 0x30, 0x41, 0x42, 0x00]);
  assert.equal(evaluateValue('00 48', { state, payload }).toString('hex'), '0048');
  assert.equal(evaluateValue({ text: 'Hi' }, { state, payload }).toString('hex'), '4869');
  assert.equal(evaluateValue({ payload: true }, { state, payload }).toString('hex'), '102030414200');
  const built = evaluateValue(validateValueSpec({ bytes: [1, { u8: 'state.hr' }, { u16be: 'state.big' }, { bytes: [{ u8: 'payload', offset: 1 }] }, { ascii: 'payload', offset: 3, length: 2 }] }), { state, payload });
  assert.equal(built.toString('hex'), '01481234204142');
  assert.equal(evaluateValue({ bytes: [{ ascii: 'state.text' }] }, { state, payload }).toString('hex'), '4869');
  assert.equal(evaluateValue({ bytes: [{ u16le: 'state.big' }, { u32be: 'state.big' }, { u32le: 'state.big' }] }, { state, payload }).toString('hex'), '34120000123434120000');
  assert.equal(evaluateScalar(validateScalarSpec({ u8: 'payload', offset: 1 }), { state, payload }), 0x20);
  assert.equal(evaluateScalar(validateScalarSpec({ u16le: 'state.big' }), { state, payload }), 0x1234);
  assert.equal(evaluateScalar(validateScalarSpec({ ascii: 'payload', offset: 3, length: 2 }), { state, payload }), 'AB');
  assert.equal(evaluateScalar(validateScalarSpec({ ascii: 'state.raw' }), { state, payload }), 'AB');
  assert.equal(evaluateScalar(validateScalarSpec({ state: 'hr' }), { state, payload }), 72);
  assert.deepEqual(evaluateScalar(validateScalarSpec({ nested: true }), { state, payload }), { nested: true });
  assert.equal(evaluateScalar(validateScalarSpec(42), { state, payload }), 42);
  assert.throws(() => evaluateValue({ bytes: [{ u8: 'payload' }] }, { state, payload }), /offset/);
  assert.throws(() => evaluateValue({ bytes: [{ u8: 'payload', offset: 9 }] }, { state, payload }), /越界/);
  assert.throws(() => evaluateValue({ bytes: [{ u16le: 'state.raw' }] }, { state, payload }), /整数/);
  assert.throws(() => evaluateValue({ bytes: [{ ascii: 'payload', offset: 0, length: 1 }] }, { state, payload: Buffer.from([0x80]) }), /非 ASCII/);
  assert.throws(() => evaluateValue({ payload: true }, { state }), /当前事件没有 payload/);
  assert.equal(valueSpecUsesPayload({ bytes: [{ u8: 'state.big' }] }), false);
  assert.equal(valueSpecUsesPayload({ bytes: [{ bytes: [{ ascii: 'payload', offset: 0 }] }] }), true);
  assert.throws(() => evaluateValue({ bytes: [{ u8: 'state.missing' }] }, { state, payload }), /缺少字段/);
  assert.throws(() => evaluateValue({ payload: true }, { state }), /没有 payload/);
  assert.throws(() => validateValueSpec({ bytes: [true] }), /整数或字段/);
  assert.throws(() => validateScalarSpec({ u8: 'payload' }), /offset/);
});

test('runtime supports multi-service discover, dynamic reads, state merge and write-size defaults', () => {
  const compiled = compileDevice(simpleProfile());
  const { runtime, activities } = runtimeFor(compiled);
  assert.throws(() => runtime.connect({ deviceId: 'missing', address: 'missing' }), /Unknown device/);
  const token = runtime.connect({ deviceId: compiled.peripheral.deviceId, address: compiled.peripheral.address, connectionId: 'c1' });
  assert.equal(typeof token, 'string');
  const services = runtime.discover(token);
  assert.equal(services.length, 2);
  assert.deepEqual(services[1], { uuid: u16('180F'), characteristics: [{ uuid: u16('2A19'), properties: 18 }] });
  assert.equal(runtime.read(token, { serviceUuid: 'FFF0', characteristicUuid: 'FFF1' }).value, base64([7]));
  assert.equal(runtime.read(token, { serviceUuid: '180F', characteristicUuid: '2A19' }).value, base64([85]));
  runtime.setState({ value: 9 });
  assert.equal(runtime.read(token, { serviceUuid: 'FFF0', characteristicUuid: 'FFF1' }).value, base64([9]));
  assert.deepEqual(runtime.stateSnapshot(), { value: 9, battery: 85 });
  assert.equal(runtime.linkInfo(token).subscribed, false);
  assert.deepEqual(runtime.linkInfo(token).subscriptions, []);
  assert.throws(() => runtime.read(token, { serviceUuid: 'FFF0', characteristicUuid: 'FFF2' }), /not readable/);
  assert.throws(() => runtime.read(token, { serviceUuid: 'FFFF', characteristicUuid: 'FFFF' }), /Unknown characteristic/);
  assert.throws(() => runtime.read('missing-link', { serviceUuid: 'FFF0', characteristicUuid: 'FFF1' }), /Not connected/);
  assert.throws(() => runtime.prepareWrite(token, { serviceUuid: '180F', characteristicUuid: '2A19', bytes: Buffer.from([1]), withResponse: true }), /Unsupported write type/);
  assert.throws(() => runtime.prepareWrite(token, { serviceUuid: 'FFF0', characteristicUuid: 'FFF1', bytes: Buffer.from([1]), withResponse: 'yes' }), /Unsupported write type/);
  assert.throws(() => runtime.prepareWrite(token, { serviceUuid: 'FFF0', characteristicUuid: 'FFF2', bytes: Buffer.alloc(513), withResponse: false }), /write limit \(512 bytes\)/);
  const ack = runtime.prepareWrite(token, { serviceUuid: 'FFF0', characteristicUuid: 'FFF1', bytes: Buffer.from([0xaa, 0xbb]), withResponse: true });
  runtime.commitWrite(ack);
  assert.equal(runtime.read(token, { serviceUuid: 'FFF0', characteristicUuid: 'FFF1' }).value, base64([9]));
  assert.ok(activities.some((event) => event.action === 'behavior.miss' && event.frame.characteristic === 'FFF0/FFF1'));
  assert.throws(() => runtime.setState(null), /JSON 对象/);
  assert.ok(activities.some((event) => event.action === 'state.change'));
  assert.equal(runtime.linkInfo(token).subscribed, false);
  runtime.disconnect(token);
  assert.throws(() => runtime.discover(token), /Not connected/);
});

test('runtime isolates links while sharing device state, subscriptions and reconnect cleanup', () => {
  const compiled = compileDevice(simpleProfile());
  const { runtime, clock, events } = runtimeFor(compiled);
  const a = runtime.connect({ deviceId: compiled.peripheral.deviceId, connectionId: 'same' });
  const b = runtime.connect({ address: compiled.peripheral.address, connectionId: 'same' });
  assert.notEqual(a, b);
  runtime.commitWrite(runtime.prepareWrite(a, { serviceUuid: 'FFF0', characteristicUuid: 'FFF2', bytes: Buffer.from([1]), withResponse: false }));
  assert.equal(runtime.linkInfo(a).subscribed, false);
  const sub = runtime.prepareSubscribe(a, { serviceUuid: 'FFF0', characteristicUuid: 'FFF1', enabled: true });
  runtime.commitSubscribe(sub);
  assert.equal(runtime.linkInfo(a).subscribed, true);
  assert.equal(runtime.linkInfo(b).subscribed, false);
  assert.deepEqual(runtime.linkInfo(a).subscriptions, [{ serviceUuid: u16('FFF0'), characteristicUuid: u16('FFF1') }]);
  assert.throws(() => runtime.notifyManual(b, { value: base64([0x42]) }), /Link is not subscribed/);
  assert.equal(runtime.linkInfo(b).value, '');
  assert.equal(events.length, 0);
  runtime.notifyManual(a, { value: base64([0x42]) });
  clock.advance(0);
  assert.equal(events.length, 1);
  assert.equal(events[0].value, base64([0x42]));
  // 2A19/FFF1 define a dynamic read from state.value; a notification updates the cached current value,
  // while read still evaluates the read spec (and the device state remains shared across links).
  assert.equal(runtime.read(b, { serviceUuid: 'FFF0', characteristicUuid: 'FFF1' }).value, base64([7]));
  runtime.disconnect(a);
  runtime.setState({ value: 12 });
  assert.equal(runtime.read(b, { serviceUuid: 'FFF0', characteristicUuid: 'FFF1' }).value, base64([12]));
  runtime.disconnect(b);
  const c = runtime.connect({ deviceId: compiled.peripheral.deviceId });
  assert.deepEqual(runtime.linkInfo(c).subscriptions, []);
  assert.equal(runtime.read(c, { serviceUuid: 'FFF0', characteristicUuid: 'FFF1' }).value, base64([12]));
});

test('built-in packs are discoverable and the heart-rate template matches the documented golden values', () => {
  const packs = listPacks();
  assert.deepEqual(packs.map((pack) => pack.id), ['demo.heart-rate-band', 'demo.uart-echo']);
  assert.equal(packs[0].address, '02:00:00:00:00:42');
  assert.equal(packs[0].profile.state.heartRate, 72);
  assert.equal(packs[0].profile.state.battery, 86);
  assert.equal(getPack('demo.heart-rate-band').profile.id, 'demo.heart-rate-band');
  assert.equal(getPack('missing'), undefined);
  assert.equal(listBuiltinProfiles().length, 2);
  assert.equal(getBuiltinProfile('demo.uart-echo').peripheral.name, 'UART-Echo');
  assert.throws(() => getBuiltinProfile('missing'), /未知内置设备/);
  const compiled = compilePack('demo.heart-rate-band');
  const { runtime, clock, events } = runtimeFor(compiled);
  const token = runtime.connect({ deviceId: compiled.peripheral.deviceId });
  const server = runtime.discover(token);
  assert.equal(server.length, 3);
  assert.equal(server.reduce((count, service) => count + service.characteristics.length, 0), 5);
  assert.equal(runtime.read(token, { serviceUuid: '180F', characteristicUuid: '2A19' }).value, base64([86]));
  runtime.commitSubscribe(runtime.prepareSubscribe(token, { serviceUuid: '180D', characteristicUuid: '2A37', enabled: true }));
  clock.advance(0);
  assert.equal(events.length, 1);
  assert.equal(events[0].value, base64([0, 72]));
  runtime.commitWrite(runtime.prepareWrite(token, { serviceUuid: '180D', characteristicUuid: '2A39', bytes: Buffer.from([1, 90]), withResponse: true }));
  clock.advance(0);
  assert.equal(events.at(-1).value, base64([0, 90]));
  assert.equal(runtime.stateSnapshot().heartRate, 90);
  assert.equal(events.every((event) => event.ackRequired === undefined && event.notificationId === undefined), true);
  runtime.close();
});

test('optional write limit (maxWriteLength/mtu) and pairing gate have safe defaults and enforce when enabled', () => {
  const limited = compileDevice(simpleProfile({ options: { maxWriteLength: 4, pairing: 'none' } }));
  assert.equal(limited.writeLimit, 4);
  const { runtime } = runtimeFor(limited);
  const token = runtime.connect({ deviceId: limited.peripheral.deviceId });
  assert.throws(() => runtime.prepareWrite(token, { serviceUuid: 'FFF0', characteristicUuid: 'FFF1', bytes: Buffer.alloc(5, 1), withResponse: false }), /Value exceeds write limit \(4 bytes\)/);
  const ok = runtime.prepareWrite(token, { serviceUuid: 'FFF0', characteristicUuid: 'FFF1', bytes: Buffer.alloc(4, 1), withResponse: false });
  runtime.commitWrite(ok);
  assert.equal(runtime.read(token, { serviceUuid: 'FFF0', characteristicUuid: 'FFF1' }).value, base64([7]));

  const mtuProfile = compileDevice(simpleProfile({ id: 'custom.mtu', options: { mtu: 27 } }));
  assert.equal(mtuProfile.writeLimit, 24);
  const mtuRuntime = runtimeFor(mtuProfile);
  const mtuToken = mtuRuntime.runtime.connect({ deviceId: mtuProfile.peripheral.deviceId });
  assert.throws(() => mtuRuntime.runtime.prepareWrite(mtuToken, { serviceUuid: 'FFF0', characteristicUuid: 'FFF1', bytes: Buffer.alloc(25, 1), withResponse: false }), /Value exceeds MTU payload \(24 bytes\)/);

  const paired = compileDevice(simpleProfile({ id: 'custom.paired', options: { pairing: 'required' } }));
  const pr = runtimeFor(paired);
  const pt = pr.runtime.connect({ deviceId: paired.peripheral.deviceId });
  for (const operation of [
    () => pr.runtime.read(pt, { serviceUuid: 'FFF0', characteristicUuid: 'FFF1' }),
    () => pr.runtime.prepareWrite(pt, { serviceUuid: 'FFF0', characteristicUuid: 'FFF2', bytes: Buffer.from([1]), withResponse: true }),
    () => pr.runtime.prepareSubscribe(pt, { serviceUuid: 'FFF0', characteristicUuid: 'FFF1', enabled: true }),
  ]) assert.throws(operation, /Link is not paired/);
  assert.throws(() => pr.runtime.readDescriptor(pt, { serviceUuid: 'FFF0', characteristicUuid: 'FFF1', descriptorUuid: '2901' }), /Link is not paired/);
  pr.runtime.pair(pt);
  assert.equal(pr.runtime.read(pt, { serviceUuid: 'FFF0', characteristicUuid: 'FFF1' }).value, base64([7]));
  pr.runtime.setState({ battery: 1 });
  assert.throws(() => pr.runtime.setState('bad'), /JSON 对象/);
});

test('custom descriptors use declared values and opt-in ops; default discover shape has no descriptors', () => {
  const plain = compileProfile(simpleProfile());
  assert.deepEqual(plain.services[0].characteristics[0].descriptors, undefined);
  const withDescriptors = simpleProfile({
    id: 'custom.desc',
    gatt: { services: [{ uuid: 'FFF0', characteristics: [
      { uuid: 'FFF1', properties: ['read', 'notify'], value: 'AA',
        descriptors: [
          { uuid: '2901', value: { text: 'Value' }, readable: true, writable: false },
          { uuid: '2903', value: '01 00', readable: true, writable: true },
        ] },
    ] }] },
  });
  const compiled = compileDevice(withDescriptors);
  assert.deepEqual(compiled.services[0].characteristics[0].descriptors,
    [{ uuid: u16('2901'), readable: true, writable: false }, { uuid: u16('2903'), readable: true, writable: true }]);
  const { runtime } = runtimeFor(compiled);
  const token = runtime.connect({ deviceId: compiled.peripheral.deviceId });
  assert.equal(runtime.readDescriptor(token, { serviceUuid: 'FFF0', characteristicUuid: 'FFF1', descriptorUuid: '2901' }).value, base64(Buffer.from('Value')));
  assert.throws(() => runtime.readDescriptor(token, { serviceUuid: 'FFF0', characteristicUuid: 'FFF1', descriptorUuid: '2999' }), /Unknown descriptor/);
  assert.throws(() => runtime.writeDescriptor(token, { serviceUuid: 'FFF0', characteristicUuid: 'FFF1', descriptorUuid: '2901', value: base64([1]) }), /not writable/);
  runtime.writeDescriptor(token, { serviceUuid: 'FFF0', characteristicUuid: 'FFF1', descriptorUuid: '2903', value: base64([2, 0]) });
  assert.equal(runtime.readDescriptor(token, { serviceUuid: 'FFF0', characteristicUuid: 'FFF1', descriptorUuid: '2903' }).value, base64([2, 0]));
  assert.throws(() => runtime.writeDescriptor(token, { serviceUuid: 'FFF0', characteristicUuid: 'FFF1', descriptorUuid: '2903', value: '!!!' }), /Invalid descriptor value/);
  assert.throws(() => compileProfile(simpleProfile({ id: 'custom.cccd', gatt: { services: [{ uuid: 'FFF0', characteristics: [
    { uuid: 'FFF1', properties: ['read'], descriptors: [{ uuid: '2902' }] },
  ] }] } })), /CCCD 0x2902/);
  assert.throws(() => compileProfile(simpleProfile({ id: 'custom.cccd-full', gatt: { services: [{ uuid: 'FFF0', characteristics: [
    { uuid: 'FFF1', properties: ['notify'], descriptors: [{ uuid: '00002902-0000-1000-8000-00805f9b34fb' }] },
  ] }] } })), /CCCD 0x2902/);
  assert.throws(() => compileProfile(simpleProfile({ id: 'custom.desc-dup', gatt: { services: [{ uuid: 'FFF0', characteristics: [
    { uuid: 'FFF1', properties: ['read'], descriptors: [{ uuid: '2901' }, { uuid: '2901' }] },
  ] }] } })), /descriptor UUID 重复/);
});

test('extended advertising fields are opt-in and normalized; defaults stay absent', () => {
  const plain = compileDevice(simpleProfile());
  assert.deepEqual(Object.keys(plain.peripheral).sort(), ['address', 'deviceId', 'name', 'rssi', 'serviceUuids']);
  const plainRuntime = runtimeFor(plain).runtime;
  assert.equal(plainRuntime.matchesScan([]), true);
  assert.equal(plainRuntime.matchesScan(['FFF0']), true);
  assert.equal(plainRuntime.matchesScan(['1234']), false);
  const adv = compileDevice(simpleProfile({ peripheral: { address: '02:00:00:00:00:91', name: 'Adv', manufacturerData: 'ff 01 ab', serviceData: [{ uuid: '180F', hex: '56' }], txPower: -4, appearance: 0x0340, advertiseFlags: 0x1a, serviceSolicitationUuids: ['1812', '1813'] } }));
  const advRuntime = runtimeFor(adv).runtime;
  assert.equal(advRuntime.matchesScan(['180F']), true);
  assert.equal(advRuntime.matchesScan(['FFFF']), false);
  assert.deepEqual(adv.peripheral, { deviceId: adv.profile.peripheral.deviceId, address: '02:00:00:00:00:91', name: 'Adv', rssi: -46,
    serviceUuids: [u16('FFF0'), u16('180F')], manufacturerData: 'FF01AB', serviceData: [{ uuid: u16('180F'), hex: '56' }], txPower: -4, appearance: 0x0340,
    advertiseFlags: 0x1a, serviceSolicitationUuids: [u16('1812'), u16('1813')] });
  assert.deepEqual(adv.profile.peripheral.serviceData, [{ uuid: u16('180F'), hex: '56' }]);
  assert.throws(() => compileProfile(simpleProfile({ peripheral: { address: '02:00:00:00:00:91', manufacturerData: 'FF0' } })), /manufacturerData/);
  assert.throws(() => compileProfile(simpleProfile({ peripheral: { address: '02:00:00:00:00:91', advertiseFlags: 256 } })), /advertiseFlags/);
  assert.throws(() => compileProfile(simpleProfile({ peripheral: { address: '02:00:00:00:00:91', advertiseFlags: 1.5 } })), /advertiseFlags/);
  assert.throws(() => compileProfile(simpleProfile({ peripheral: { address: '02:00:00:00:00:91', serviceSolicitationUuids: ['nope'] } })), /serviceSolicitationUuids/);
});

test('JS hooks can extend a trusted pack runtime and errors stay attached to the link', () => {
  const profile = simpleProfile({ id: 'custom.hooked' });
  const compiled = compileDevice(profile);
  const hooks = {
    onRead({ characteristic }) {
      if (characteristic === 'FFF0/FFF1') return Buffer.from([0x55, 0xaa]);
      return undefined;
    },
    onWrite({ characteristic, bytes, state }) {
      if (characteristic !== 'FFF0/FFF2') return undefined;
      return { set: { value: bytes[0] + 1 }, notify: [{ characteristic: 'FFF0/FFF1', value: Buffer.from([0x99]) }] };
    },
  };
  const { runtime, clock, events } = runtimeFor(compiled, hooks);
  const token = runtime.connect({ deviceId: compiled.peripheral.deviceId });
  clock.advance(0);
  assert.equal(runtime.read(token, { serviceUuid: 'FFF0', characteristicUuid: 'FFF1' }).value, base64([0x55, 0xaa]));
  runtime.commitSubscribe(runtime.prepareSubscribe(token, { serviceUuid: 'FFF0', characteristicUuid: 'FFF1', enabled: true }));
  runtime.commitWrite(runtime.prepareWrite(token, { serviceUuid: 'FFF0', characteristicUuid: 'FFF2', bytes: Buffer.from([4]), withResponse: true }));
  clock.advance(0);
  assert.equal(runtime.stateSnapshot().value, 5);
  assert.ok(events.some((event) => event.value === base64([0x99])));
  const badCompiled = compileDevice(simpleProfile({ id: 'custom.hooked-bad' }));
  const bad = runtimeFor(badCompiled, { onWrite() { throw new Error('boom'); } });
  const token2 = bad.runtime.connect({ deviceId: badCompiled.peripheral.deviceId });
  bad.runtime.commitWrite(bad.runtime.prepareWrite(token2, { serviceUuid: 'FFF0', characteristicUuid: 'FFF2', bytes: Buffer.from([1]), withResponse: true }));
  assert.ok(bad.activities.some((event) => event.action === 'behavior.error' && /boom/.test(event.frame.reason)));

  // Hook effects are all-or-nothing: an invalid later effect must not leave an earlier set applied.
  const atomicProfile = compileDevice(simpleProfile({ id: 'custom.hooked-atomic' }));
  const atomic = runtimeFor(atomicProfile, {
    onWrite() {
      return { set: { value: 123 }, notify: [{ characteristic: 'FFF0/FFFF', value: Buffer.from([1]) }] };
    },
  });
  const token3 = atomic.runtime.connect({ deviceId: atomicProfile.peripheral.deviceId });
  atomic.runtime.commitWrite(atomic.runtime.prepareWrite(token3, { serviceUuid: 'FFF0', characteristicUuid: 'FFF2', bytes: Buffer.from([1]), withResponse: true }));
  assert.equal(atomic.runtime.stateSnapshot().value, 7);
  assert.ok(atomic.activities.some((event) => event.action === 'behavior.error' && /hook 通知目标不存在/.test(event.frame.reason)));
});

test('relative ScalarSpec supports add with mod wrapping, min/max clamps and strict validation', () => {
  const rel = (spec, current) => evaluateScalar(validateScalarSpec(spec), { current });
  assert.equal(rel({ add: 3 }, 4), 7);
  assert.equal(rel({ add: -5 }, 2), -3);
  assert.equal(rel({ add: 0 }, 0), 0);
  assert.equal(rel({ add: 3, mod: 5 }, 4), 2);
  assert.equal(rel({ add: 1, mod: 5 }, 4), 0);
  assert.equal(rel({ add: -3, mod: 5 }, 1), 3);
  assert.equal(rel({ add: -4, mod: 5 }, 0), 1);
  assert.equal(rel({ add: -1, min: 0 }, 0), 0);
  assert.equal(rel({ add: 5, max: 10 }, 8), 10);
  assert.equal(rel({ add: -5, min: 1, max: 9 }, 4), 1);
  assert.equal(rel({ add: 5, min: 1, max: 9 }, 2), 7);
  assert.equal(rel({ add: 5, min: 1, max: 9 }, 8), 9);
  assert.deepEqual(validateScalarSpec({ add: 2, mod: 7 }), { add: 2, mod: 7 });
  assert.deepEqual(validateScalarSpec({ add: 2, min: -3, max: 5 }), { add: 2, min: -3, max: 5 });
  // Existing ScalarSpec literal/extraction forms remain valid and unchanged.
  assert.deepEqual(validateScalarSpec({ nested: true }), { nested: true });
  assert.equal(evaluateScalar(validateScalarSpec({ state: 'hr' }), { state: { hr: 5 } }), 5);
  assert.equal(evaluateScalar(validateScalarSpec({ u8: 'state.hr' }), { state: { hr: 5 } }), 5);

  const invalid = [
    [{ add: 1.5 }, /add.*整数/],
    [{ add: '1' }, /add.*整数/],
    [{ add: 1, mod: 0 }, /mod.*正整数/],
    [{ add: 1, mod: -2 }, /mod.*正整数/],
    [{ add: 1, mod: 1.5 }, /mod.*正整数/],
    [{ add: 1, min: 0.5 }, /min.*整数/],
    [{ add: 1, max: '9' }, /max.*整数/],
    [{ add: 1, mod: 3, min: 0 }, /mod.*min/],
    [{ add: 1, mod: 3, max: 9 }, /mod.*max/],
    [{ add: 1, min: 10, max: 5 }, /min <= max/],
    [{ add: 1, u8: 'state.hr' }, /不支持的属性/],
  ];
  for (const [spec, pattern] of invalid) assert.throws(() => validateScalarSpec(spec), pattern, JSON.stringify(spec));
  assert.throws(() => evaluateScalar(validateScalarSpec({ add: 1 }), {}), /current/);
  assert.throws(() => evaluateScalar(validateScalarSpec({ add: 1 }), { state: { x: 1 } }), /current/);
  assert.throws(() => evaluateScalar(validateScalarSpec({ add: 1 }), { current: '3' }), /current.*整数/);
  assert.throws(() => evaluateScalar(validateScalarSpec({ add: 1 }), { current: 3.5 }), /current.*整数/);
  assert.throws(() => evaluateScalar({ add: 1, mod: 0 }, { current: 2 }), /mod.*正整数/);
  assert.throws(() => validateScalarSpec({ add: Number.MAX_SAFE_INTEGER + 1 }), /安全整数/);
  assert.throws(() => validateScalarSpec({ add: 1, min: Number.MIN_SAFE_INTEGER - 1 }), /安全整数/);
  assert.throws(() => evaluateScalar(validateScalarSpec({ add: 1 }), { current: Number.MAX_SAFE_INTEGER }), /安全整数/);
  assert.throws(() => evaluateScalar(validateScalarSpec({ add: 1 }), { current: Number.MAX_SAFE_INTEGER + 1 }), /安全整数/);
});

test('rule relative set evaluates all keys from pre-write state, wraps/clamps and fails atomically', () => {
  const profile = simpleProfile({
    id: 'custom.relative-rules',
    state: { value: 1, battery: 85, a: 3, b: 10, wrap: 4, clamped: 2, copy: 0, text: 'x' },
    behavior: {
      streams: [],
      rules: [
        { name: 'bump', characteristic: 'FFF0/FFF2', match: { type: 'text', value: 'bump' },
          set: {
            a: { add: 2, max: 9 },
            b: { add: -20, min: 0 },
            wrap: { add: 3, mod: 5 },
            clamped: { add: 5, min: 0, max: 5 },
            copy: { state: 'a' },
          },
          notify: [{ characteristic: 'FFF0/FFF1', value: { bytes: [0xaa, { u8: 'state.a' }] } }] },
        { name: 'missing target', characteristic: 'FFF0/FFF2', match: { type: 'text', value: 'bad' },
          set: { a: { add: 1 }, missing: { add: 1 } },
          notify: [{ characteristic: 'FFF0/FFF1', value: { bytes: [0xbb] } }] },
        { name: 'bad type', characteristic: 'FFF0/FFF2', match: { type: 'text', value: 'bad-type' },
          set: { a: { add: 1 }, text: { add: 1 } },
          notify: [{ characteristic: 'FFF0/FFF1', value: { bytes: [0xcc] } }] },
      ],
    },
  });
  const compiled = compileDevice(profile);
  const { runtime, clock, events, activities } = runtimeFor(compiled);
  const token = runtime.connect({ deviceId: compiled.peripheral.deviceId });
  runtime.commitSubscribe(runtime.prepareSubscribe(token, { serviceUuid: 'FFF0', characteristicUuid: 'FFF1', enabled: true }));
  const send = (text) => {
    runtime.commitWrite(runtime.prepareWrite(token, { serviceUuid: 'FFF0', characteristicUuid: 'FFF2', bytes: Buffer.from(text), withResponse: true }));
    clock.advance(0);
  };
  send('bump');
  assert.deepEqual(runtime.stateSnapshot(), { value: 1, battery: 85, a: 5, b: 0, wrap: 2, clamped: 5, copy: 3, text: 'x' });
  assert.deepEqual(events.map((event) => event.value), [base64([0xaa, 5])]);
  assert.equal(activities.some((event) => event.action === 'state.change' && event.frame.keys.includes('copy')), true);

  send('bump');
  assert.deepEqual(runtime.stateSnapshot(), { value: 1, battery: 85, a: 7, b: 0, wrap: 0, clamped: 5, copy: 5, text: 'x' });
  assert.deepEqual(events.map((event) => event.value), [base64([0xaa, 5]), base64([0xaa, 7])]);

  const before = runtime.stateSnapshot();
  const errorsBefore = activities.filter((event) => event.action === 'behavior.error').length;
  send('bad');
  assert.deepEqual(runtime.stateSnapshot(), before, 'missing relative target rolls back earlier keys');
  send('bad-type');
  assert.deepEqual(runtime.stateSnapshot(), before, 'non-integer current rolls back earlier keys');
  assert.equal(events.length, 2, 'failed rules emit no notifications');
  const errors = activities.filter((event) => event.action === 'behavior.error').slice(errorsBefore);
  assert.equal(errors.length, 2);
  assert.match(errors[0].frame.reason, /规则「missing target」/);
  assert.match(errors[0].frame.reason, /状态缺少字段 missing/);
  assert.match(errors[1].frame.reason, /规则「bad type」/);
  assert.match(errors[1].frame.reason, /current 必须为整数/);
  assert.equal(activities.filter((event) => event.action === 'behavior.hit').length, 2);

  assert.throws(() => compileProfile(simpleProfile({ id: 'custom.relative-bad',
    behavior: { streams: [], rules: [{ characteristic: 'FFF0/FFF2', set: { a: { add: 1, mod: 2, min: 0 } } }] } })), /mod.*min/);
});

test('runtime exposes writeLimit/mtu and requestMtu drives per-link chunkLimit without changing the write limit', () => {
  const defaults = compileDevice(simpleProfile({ id: 'custom.mtu-defaults' }));
  const d = runtimeFor(defaults);
  assert.equal(d.runtime.writeLimit, 512);
  assert.equal(d.runtime.mtu, null);
  const dt = d.runtime.connect({ deviceId: defaults.peripheral.deviceId });
  // No MTU configured: chunkLimit equals writeLimit, so legacy single-block texts are unchanged.
  assert.equal(d.runtime.prepareWrite(dt, { serviceUuid: 'FFF0', characteristicUuid: 'FFF2', bytes: Buffer.alloc(512, 1), withResponse: true }).bytes.length, 512);
  assert.throws(() => d.runtime.prepareWrite(dt, { serviceUuid: 'FFF0', characteristicUuid: 'FFF2', bytes: Buffer.alloc(513, 1), withResponse: true }), /Value exceeds write limit \(512 bytes\)/);
  assert.deepEqual(d.runtime.requestMtu(dt, 100), { mtu: 100, maxWriteLength: 512 });
  assert.deepEqual(d.runtime.requestMtu(dt, 517), { mtu: 517, maxWriteLength: 512 });
  assert.deepEqual(d.runtime.requestMtu(dt, 23), { mtu: 23, maxWriteLength: 512 });
  const mtus = d.activities.filter((event) => event.action === 'mtu.changed');
  assert.equal(mtus.length, 3);
  assert.deepEqual(mtus.map((event) => event.frame), [
    { requested: 100, mtu: 100, maxWriteLength: 512 },
    { requested: 517, mtu: 517, maxWriteLength: 512 },
    { requested: 23, mtu: 23, maxWriteLength: 512 },
  ]);
  // mtu 23 -> chunkLimit 20 on this link only; the device default and other links are untouched.
  assert.throws(() => d.runtime.prepareWrite(dt, { serviceUuid: 'FFF0', characteristicUuid: 'FFF2', bytes: Buffer.alloc(21, 1), withResponse: true }), /Value exceeds MTU payload \(20 bytes\)/);
  const dt2 = d.runtime.connect({ deviceId: defaults.peripheral.deviceId });
  assert.equal(d.runtime.prepareWrite(dt2, { serviceUuid: 'FFF0', characteristicUuid: 'FFF2', bytes: Buffer.alloc(512, 1), withResponse: true }).bytes.length, 512);
  for (const bad of [22, 518, 23.5, '100', null, undefined]) {
    assert.throws(() => d.runtime.requestMtu(dt, bad), /23–517/, String(bad));
  }
  assert.equal(d.activities.filter((event) => event.action === 'mtu.changed').length, 3);
  assert.throws(() => d.runtime.requestMtu('missing-link', 100), /Not connected/);
  d.runtime.disconnect(dt);
  assert.throws(() => d.runtime.requestMtu(dt, 100), /Not connected/);

  const capped = compileDevice(simpleProfile({ id: 'custom.mtu-capped', options: { mtu: 300 } }));
  assert.equal(capped.writeLimit, 297);
  const c = runtimeFor(capped);
  assert.equal(c.runtime.mtu, 300);
  const ct = c.runtime.connect({ deviceId: capped.peripheral.deviceId });
  assert.deepEqual(c.runtime.requestMtu(ct, 517), { mtu: 300, maxWriteLength: 297 });
  assert.deepEqual(c.runtime.requestMtu(ct, 200), { mtu: 200, maxWriteLength: 297 });
  // Requested MTU 200 lowers chunkLimit to 197 while the total write limit stays 297.
  assert.throws(() => c.runtime.prepareWrite(ct, { serviceUuid: 'FFF0', characteristicUuid: 'FFF2', bytes: Buffer.alloc(198, 1), withResponse: true }), /Value exceeds MTU payload \(197 bytes\)/);
  const capOk = c.runtime.prepareWrite(ct, { serviceUuid: 'FFF0', characteristicUuid: 'FFF2', bytes: Buffer.alloc(197, 1), withResponse: true });
  assert.equal(capOk.bytes.length, 197);
  c.runtime.commitWrite(capOk);

  const long = compileDevice(simpleProfile({ id: 'custom.mtu-long', options: { mtu: 517, maxWriteLength: 1024 } }));
  assert.equal(long.writeLimit, 1024);
  const l = runtimeFor(long);
  assert.equal(l.runtime.mtu, 517);
  const lt = l.runtime.connect({ deviceId: long.peripheral.deviceId });
  assert.deepEqual(l.runtime.requestMtu(lt, 517), { mtu: 517, maxWriteLength: 1024 });
  assert.throws(() => l.runtime.requestMtu(lt, 518), /23–517/);
  // Initial mtu 517 -> chunkLimit 514: a single 1024-byte block no longer fits even though writeLimit is 1024.
  assert.throws(() => l.runtime.prepareWrite(lt, { serviceUuid: 'FFF0', characteristicUuid: 'FFF2', bytes: Buffer.alloc(1024, 1), withResponse: true }), /Value exceeds MTU payload \(514 bytes\)/);
  l.runtime.requestMtu(lt, 23);
  assert.throws(() => l.runtime.prepareWrite(lt, { serviceUuid: 'FFF0', characteristicUuid: 'FFF2', bytes: Buffer.alloc(1024, 1), withResponse: true }), /Value exceeds MTU payload \(20 bytes\)/);
  // Fragmented write: 1024 bytes as 297 + 297 + 297 + 133 on a link with mtu 300 (chunkLimit 297).
  assert.deepEqual(l.runtime.requestMtu(lt, 300), { mtu: 300, maxWriteLength: 1024 });
  const fragment = (offset, final, length) => l.runtime.prepareWrite(lt, { serviceUuid: 'FFF0', characteristicUuid: 'FFF2', bytes: Buffer.alloc(length, 1), withResponse: true, offset, final });
  const f0 = fragment(0, false, 297);
  fragment(297, false, 297);
  fragment(594, false, 297);
  const f3 = fragment(891, true, 133);
  assert.equal(f0.final, false);
  assert.equal(f3.final, true);
  assert.equal(f3.bytes.length, 1024);
  l.runtime.commitWrite(f3);
  // Every block fits chunkLimit, but the merged total exceeding the write limit fails on the final block.
  l.runtime.requestMtu(lt, 517); // chunkLimit = min(514, 1024) = 514
  const g0 = fragment(0, false, 514);
  const g1 = fragment(514, false, 510); // pending = 1024 bytes
  assert.equal(g0.bytes.length, 514);
  assert.equal(g1.bytes.length, 510);
  assert.throws(() => fragment(1024, true, 1), /Value exceeds write limit \(1024 bytes\)/);
  // The rejected final block discards the pending fragments, so a fresh write starts at offset 0.
  assert.equal(fragment(0, true, 1).bytes.length, 1);
  assert.deepEqual(l.runtime.requestMtu(lt, 400), { mtu: 400, maxWriteLength: 1024 });
  assert.equal(l.runtime.mtu, 517, 'requestMtu updates only the link, never the device-level mtu');

  const fixture = compileDevice(genericSdkProfile);
  assert.equal(fixture.writeLimit, 1024);
  assert.equal(fixture.options.mtu, 517);
  const f = runtimeFor(fixture);
  assert.equal(f.runtime.writeLimit, 1024);
  assert.equal(f.runtime.mtu, 517);
  const ft = f.runtime.connect({ deviceId: fixture.peripheral.deviceId });
  assert.deepEqual(f.runtime.requestMtu(ft, 517), { mtu: 517, maxWriteLength: 1024 });
});

test('onRead hooks support effects objects, read-triggered notifications and atomic fallback', () => {
  const compiled = compileDevice(simpleProfile({ id: 'custom.onread-effects' }));
  let mode = 'value';
  const { runtime, clock, events, activities } = runtimeFor(compiled, {
    onRead({ characteristic }) {
      if (characteristic !== 'FFF0/FFF1') return undefined;
      if (mode === 'value') return { value: Buffer.from([0x11, 0x22]) };
      if (mode === 'raw') return Buffer.from([0x55, 0xaa]);
      if (mode === 'notify') return { notify: [{ characteristic: '180F/2A19', value: Buffer.from([0x99]) }] };
      if (mode === 'combo') return { value: Buffer.from([0x33]), set: { value: 12 },
        notify: [{ characteristic: '180F/2A19', value: Buffer.from([0x99]) }] };
      if (mode === 'bad-notify') return { set: { value: 99 }, value: Buffer.from([0x44]),
        notify: [{ characteristic: 'FFF0/FFFF', value: Buffer.from([1]) }] };
      if (mode === 'bad-stream') return { set: { value: 97 }, value: Buffer.from([0x44]), startStreams: ['missing'] };
      if (mode === 'bad-value') return { value: 123, set: { value: 98 },
        notify: [{ characteristic: '180F/2A19', value: Buffer.from([1]) }] };
      if (mode === 'throw') throw new Error('onRead boom');
      return undefined;
    },
  });
  const token = runtime.connect({ deviceId: compiled.peripheral.deviceId });
  runtime.commitSubscribe(runtime.prepareSubscribe(token, { serviceUuid: '180F', characteristicUuid: '2A19', enabled: true }));
  const readF1 = () => runtime.read(token, { serviceUuid: 'FFF0', characteristicUuid: 'FFF1' }).value;
  const errorCount = () => activities.filter((event) => event.action === 'behavior.error').length;
  const stateChangeCount = () => activities.filter((event) => event.action === 'state.change').length;

  assert.equal(readF1(), base64([0x11, 0x22]));
  assert.equal(events.length, 0);
  mode = 'raw';
  assert.equal(readF1(), base64([0x55, 0xaa]), 'raw Buffer onRead return keeps working');

  mode = 'notify';
  assert.equal(readF1(), base64([7]), 'missing hook value falls back to the declarative read spec');
  assert.equal(events.length, 0);
  clock.advance(0);
  assert.equal(events.length, 1);
  assert.equal(events[0].value, base64([0x99]));
  assert.equal(events[0].characteristicUuid, u16('2A19'));
  assert.deepEqual(runtime.stateSnapshot(), { value: 7, battery: 85 });

  mode = 'combo';
  const changesBeforeCombo = stateChangeCount();
  assert.equal(readF1(), base64([0x33]));
  assert.deepEqual(runtime.stateSnapshot(), { value: 12, battery: 85 });
  assert.equal(stateChangeCount(), changesBeforeCombo + 1);
  clock.advance(0);
  assert.equal(events.length, 2);
  assert.equal(events[1].value, base64([0x99]));
  mode = 'fallthrough';
  assert.equal(readF1(), base64([12]), 'declarative read sees state written by the hook set');
  assert.equal(events.length, 2);

  const badState = runtime.stateSnapshot();
  const badEvents = events.length;
  const badChanges = stateChangeCount();
  for (const badMode of ['bad-notify', 'bad-stream', 'bad-value']) {
    const before = errorCount();
    mode = badMode;
    assert.equal(readF1(), base64([12]), badMode + ' falls back to the declarative read');
    assert.deepEqual(runtime.stateSnapshot(), badState, badMode + ' must not apply a partial state patch');
    assert.equal(events.length, badEvents, badMode + ' must not queue notifications');
    assert.equal(stateChangeCount(), badChanges, badMode + ' must not record a state change');
    clock.advance(0);
    assert.equal(events.length, badEvents);
    assert.equal(errorCount(), before + 1);
    const error = activities.filter((event) => event.action === 'behavior.error').at(-1);
    assert.equal(error.frame.hook, 'onRead');
    assert.equal(error.frame.reason.length > 0, true);
  }
  assert.match(activities.filter((event) => event.action === 'behavior.error').at(-1).frame.reason, /hook onRead.value/);

  mode = 'throw';
  const beforeThrow = errorCount();
  assert.equal(readF1(), base64([12]));
  assert.equal(errorCount(), beforeThrow + 1);
  assert.match(activities.filter((event) => event.action === 'behavior.error').at(-1).frame.reason, /onRead boom/);
  assert.deepEqual(runtime.stateSnapshot(), badState);
});

test('onConnect and onSubscribe hook effects still apply atomically through the shared path', () => {
  const compiled = compileDevice(simpleProfile({ id: 'custom.hooked-lifecycle' }));
  const hooks = {
    onConnect() {
      return { set: { value: 42 }, notify: [{ characteristic: '180F/2A19', value: Buffer.from([0x61]) }] };
    },
    onSubscribe({ characteristic }) {
      if (characteristic === '180F/2A19') return { set: { battery: 77 }, notify: [{ characteristic: 'FFF0/FFF1', value: Buffer.from([0x62]) }] };
      return undefined;
    },
  };
  const { runtime, clock, events, activities } = runtimeFor(compiled, hooks);
  const token = runtime.connect({ deviceId: compiled.peripheral.deviceId });
  runtime.commitSubscribe(runtime.prepareSubscribe(token, { serviceUuid: '180F', characteristicUuid: '2A19', enabled: true }));
  assert.deepEqual(runtime.stateSnapshot(), { value: 7, battery: 77 }, 'onSubscribe effects apply synchronously after the subscribe result');
  clock.advance(0);
  assert.deepEqual(runtime.stateSnapshot(), { value: 42, battery: 77 });
  assert.equal(events.length, 1);
  assert.equal(events[0].value, base64([0x61]));
  assert.equal(events[0].characteristicUuid, u16('2A19'));
  assert.equal(activities.some((event) => event.action === 'state.change' && event.frame.keys.join() === 'value'), true);
});
