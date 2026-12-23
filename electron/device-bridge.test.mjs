import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFile, writeFile } from 'node:fs/promises';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createActions } from './actions.mjs';
import { createBridge, localHost } from './bridge.mjs';
import { persistDeviceFile, restoreDeviceFile } from './device-storage.mjs';

const HEART_RATE = 'demo.heart-rate-band';
const HR_ADDRESS = '02:00:00:00:00:42';

function uuid16(short) {
  return '0000' + short.toLowerCase() + '-0000-1000-8000-00805f9b34fb';
}

function normalizeUuid(value) {
  const text = String(value).toLowerCase();
  if (/^[0-9a-f]{4}$/.test(text)) return uuid16(text);
  if (/^[0-9a-f]{8}$/.test(text)) return text + '-0000-1000-8000-00805f9b34fb';
  return text;
}

function base64(...bytes) {
  return Buffer.from(bytes).toString('base64');
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function openPort(host = localHost) {
  const probe = createServer().listen(0, host);
  await once(probe, 'listening');
  const { port } = probe.address();
  await new Promise((resolve) => probe.close(resolve));
  return port;
}

async function directory(context) {
  const path = await mkdtemp(join(tmpdir(), 'ble2wifi-device-bridge-'));
  context.after(() => rm(path, { recursive: true, force: true }));
  return path;
}

function protocolClient(socket) {
  let sequence = 0;
  const incoming = [];
  const seen = [];
  let wake;
  socket.addEventListener('message', ({ data }) => {
    const message = JSON.parse(data);
    incoming.push(message);
    seen.push(message);
    wake?.();
  });
  async function take(predicate, timeout = 3000) {
    const deadline = Date.now() + timeout;
    for (;;) {
      const index = incoming.findIndex(predicate);
      if (index >= 0) return incoming.splice(index, 1)[0];
      const remaining = deadline - Date.now();
      if (remaining <= 0) throw new Error('Timed out waiting for WS message');
      await new Promise((resolve) => {
        const timer = setTimeout(() => { if (wake === done) wake = undefined; resolve(); }, remaining);
        const done = () => { clearTimeout(timer); if (wake === done) wake = undefined; resolve(); };
        wake = done;
      });
    }
  }
  return {
    seen,
    pending: () => incoming.slice(),
    drain: () => { incoming.length = 0; },
    request: async (op, fields = {}) => {
      const id = String(++sequence);
      socket.send(JSON.stringify({ v: 1, kind: 'request', id, op, ...fields }));
      return take((message) => message.kind === 'result' && message.id === id);
    },
    event: (predicate = () => true, timeout = 3000) => take((message) => message.kind === 'event' && predicate(message), timeout),
  };
}

async function connectDevice(client, connectionId = 'link') {
  const scanId = 'scan-' + connectionId;
  assert.equal((await client.request('scan.start', { scanId })).ok, true);
  const advert = await client.event((message) => message.event === 'scan.result' && message.scanId === scanId);
  assert.equal((await client.request('connect', { connectionId, deviceId: advert.deviceId })).ok, true);
  return advert;
}

function findService(services, serviceUuid) {
  const target = uuid16(serviceUuid);
  return services.find((service) => normalizeUuid(service.uuid) === target);
}

function findCharacteristic(services, serviceUuid, characteristicUuid) {
  const service = findService(services, serviceUuid);
  assert.ok(service, 'service ' + serviceUuid + ' should exist');
  const target = uuid16(characteristicUuid);
  return service.characteristics.find((item) => normalizeUuid(item.uuid) === target);
}

function supports(characteristic, name) {
  const bit = { read: 2, writeWithoutResponse: 4, write: 8, notify: 16, indicate: 32 }[name];
  if (Array.isArray(characteristic.properties)) return characteristic.properties.includes(name);
  return Boolean(characteristic.properties & bit);
}

function widgetProfile(overrides = {}) {
  return {
    schemaVersion: 3,
    id: 'custom.widget',
    name: '测试传感器',
    description: '快速周期通知与规则测试',
    category: 'custom',
    peripheral: {
      deviceId: '7b2d1e4a-1c2b-4d3e-8f4a-1234567890ab', address: '02:00:00:00:00:77',
      name: 'Widget-77', rssi: -52, chunkSize: 20,
    },
    gatt: {
      services: [
        { uuid: 'FFF0', characteristics: [
          { uuid: 'FFF1', properties: ['read', 'writeWithoutResponse', 'notify'], value: { text: 'boot' } },
          { uuid: 'FFF2', properties: ['write'], value: '00' },
        ] },
        { uuid: '180F', characteristics: [
          { uuid: '2A19', properties: ['read', 'notify'], value: '58', read: { bytes: [{ u8: 'state.battery' }] } },
        ] },
      ],
    },
    state: { battery: 88, label: 'init' },
    behavior: {
      initialState: 'idle',
      streams: [
        { id: 'battery-tick', characteristic: 'FFF0/FFF1', everyMs: 30, delayMs: 0, start: 'subscribe',
          value: { bytes: [0xaa, { u8: 'state.battery' }] } },
      ],
      rules: [
        { name: 'set-battery', characteristic: 'FFF0/FFF2', match: { type: 'hex', value: '01 ??' },
          set: { battery: { u8: 'payload', offset: 1 } },
          notify: [{ characteristic: '180F/2A19', value: { bytes: [{ u8: 'state.battery' }] } }] },
      ],
    },
    ...overrides,
  };
}

function soloProfile() {
  const profile = widgetProfile({
    id: 'custom.solo', name: '单通知特征设备',
    peripheral: {
      deviceId: '8c3e2f5b-2d3c-4e3f-9a5b-1234567890cd', address: '02:00:00:00:00:78',
      name: 'Solo-78', rssi: -54, chunkSize: 20,
    },
  });
  profile.gatt.services = profile.gatt.services.filter((service) => service.uuid === 'FFF0');
  profile.behavior.rules = [];
  return profile;
}

function withIdentity(profile, { id, name, address, deviceId }) {
  const next = structuredClone(profile);
  next.id = id;
  next.name = name;
  next.peripheral.address = address;
  next.peripheral.deviceId = deviceId;
  return next;
}

function secondWidgetProfile() {
  const profile = withIdentity(widgetProfile(), {
    id: 'custom.widget-b', name: '第二台传感器', address: '02:00:00:00:00:87',
    deviceId: '8b2d1e4a-1c2b-4d3e-8f4a-1234567890bc',
  });
  profile.state = { battery: 61, label: 'second' };
  const uart = profile.gatt.services[0];
  uart.uuid = 'ABF0';
  uart.characteristics[0].uuid = 'ABF1';
  uart.characteristics[1].uuid = 'ABF2';
  profile.behavior.streams[0].characteristic = 'ABF0/ABF1';
  profile.behavior.rules[0].characteristic = 'ABF0/ABF2';
  return profile;
}

function hookPackSource({ id = 'pack.hook-demo', name = 'Hook Pack 设备', address = '02:00:00:00:00:91',
  deviceId = 'a1b2c3d4-e5f6-4a7b-8c9d-1234567890ee' } = {}) {
  const profile = {
    schemaVersion: 3, id, name,
    description: '外部 Pack hooks 测试', category: 'custom',
    peripheral: { deviceId, address, name: 'Hook-Pack', rssi: -50, chunkSize: 20 },
    gatt: { services: [{ uuid: 'BAC0', characteristics: [
      { uuid: 'BAC1', properties: ['read', 'notify'], value: '00' },
      { uuid: 'BAC2', properties: ['write'], value: '00' },
    ] }] },
    state: { count: 0 },
  };
  return [
    'export default {',
    '  id: ' + JSON.stringify(id) + ',',
    '  name: ' + JSON.stringify(name) + ',',
    '  description: ' + JSON.stringify('外部 Pack hooks 测试') + ',',
    "  category: 'custom',",
    '  profile: ' + JSON.stringify(profile) + ',',
    '  hooks: {',
    '    onRead(event) { return Buffer.from([0xca, 0xfe, 0x01]); },',
    '    onWrite(event) {',
    '      const value = event.bytes[0] ?? 0;',
    "      return { set: { count: value }, notify: [{ characteristic: 'BAC0/BAC1', value: Buffer.from([0xaa, value]) }] };",
    '    },',
    '  },',
    '};',
  ].join('\n');
}

test('device mode runs a built-in heart-rate device over the real WS protocol', async (context) => {
  const bridge = createBridge();
  const port = await openPort();
  context.after(() => bridge.stop());
  await bridge.start(localHost, port, 'device', HEART_RATE);
  const snapshot = bridge.snapshot();
  assert.equal(snapshot.profile, 'device');
  assert.equal(snapshot.endpoint, 'ws://' + localHost + ':' + port + '/ble');
  assert.equal(snapshot.activeDevice.id, HEART_RATE);
  assert.equal(snapshot.activeDevice.address, HR_ADDRESS);
  assert.equal(snapshot.activeDevice.serviceCount, 3);
  assert.equal(snapshot.activeDevice.characteristicCount, 5);
  assert.equal(snapshot.activeDevice.builtin, true);
  assert.equal(snapshot.activeDevice.source, 'builtin');
  assert.ok(snapshot.devices.some((device) => device.id === HEART_RATE && device.builtin));
  assert.ok(snapshot.devices.every((device) => device.profile === undefined));
  assert.deepEqual(snapshot.deviceState, { heartRate: 72, battery: 86 });
  assert.equal(snapshot.deviceWarning, null);
  assert.equal(snapshot.activeProject, null);

  const socket = new WebSocket(snapshot.endpoint);
  const client = protocolClient(socket);
  await once(socket, 'open');
  assert.equal((await client.request('scan.start', { scanId: 'scan' })).ok, true);
  const advert = await client.event((message) => message.event === 'scan.result');
  assert.equal(advert.address, HR_ADDRESS);
  assert.equal(advert.deviceId, snapshot.activeDevice.deviceId);
  assert.equal(typeof advert.name, 'string');
  assert.equal(advert.serviceUuids.length, 3);
  assert.ok(advert.serviceUuids.map(normalizeUuid).includes(uuid16('180D')));
  assert.equal(advert.manufacturerData, undefined);
  assert.equal((await client.request('connect', { connectionId: 'gatt', deviceId: advert.deviceId })).ok, true);

  const discovered = await client.request('discover', { connectionId: 'gatt' });
  assert.equal(discovered.ok, true);
  const services = discovered.services;
  assert.equal(services.length, 3);
  assert.ok(supports(findCharacteristic(services, '180D', '2A37'), 'notify'));
  assert.ok(supports(findCharacteristic(services, '180D', '2A39'), 'write'));
  assert.ok(supports(findCharacteristic(services, '180F', '2A19'), 'read'));
  assert.ok(supports(findCharacteristic(services, '180F', '2A19'), 'notify'));

  const batteryFields = { connectionId: 'gatt', serviceUuid: uuid16('180F'), characteristicUuid: uuid16('2A19') };
  const battery = await client.request('read', batteryFields);
  assert.equal(battery.ok, true);
  assert.equal(battery.value, base64(86));

  const hrFields = { connectionId: 'gatt', serviceUuid: uuid16('180D'), characteristicUuid: uuid16('2A37') };
  assert.equal((await client.request('subscribe', { ...hrFields, enabled: true })).ok, true);
  const first = await client.event((message) => message.event === 'notification' && normalizeUuid(message.characteristicUuid) === uuid16('2A37'));
  assert.equal(first.value, base64(0x00, 72));
  assert.equal(normalizeUuid(first.serviceUuid), uuid16('180D'));

  const [session] = bridge.snapshot().sessions;
  const target = { serviceUuid: uuid16('180D'), characteristicUuid: uuid16('2A37') };
  bridge.notify(session.id, 'gatt', 'hex', '01 02', target);
  const manual = await client.event((message) => message.event === 'notification' && message.value === base64(0x01, 0x02));
  assert.equal(normalizeUuid(manual.characteristicUuid), uuid16('2A37'));
  const [run] = bridge.history.list();
  assert.ok(bridge.history.detail(run.id).frames.some((frame) => frame.action === 'notification' && frame.value === base64(0x01, 0x02)));

  assert.throws(() => bridge.notify(session.id, 'gatt', 'utf8', 'x', { serviceUuid: uuid16('180D'), characteristicUuid: uuid16('2A39') }), /不支持通知|不存在/);
  assert.throws(() => bridge.notify(session.id, 'gatt', 'utf8', 'x', { serviceUuid: uuid16('180A'), characteristicUuid: uuid16('2A29') }), /不支持通知|不存在/);
  assert.throws(() => bridge.notify(session.id, 'gatt', 'utf8', 'x'), /请选择要通知的特征/);
  assert.throws(() => bridge.notify(session.id, 'gatt', 'utf8', 'x', { serviceUuid: 'nope', characteristicUuid: 'nope' }), /UUID/);

  const applied = bridge.setDeviceState({ heartRate: 80 });
  assert.deepEqual(applied.state, { heartRate: 80, battery: 86 });
  assert.equal(bridge.snapshot().deviceState.heartRate, 80);
  assert.equal(bridge.snapshot().deviceState.battery, 86);
  for (const invalid of [null, [], 'state', 42]) {
    assert.throws(() => bridge.setDeviceState(invalid), /JSON 对象/);
  }
  assert.equal(bridge.snapshot().deviceState.heartRate, 80);
  assert.equal((await client.request('read', batteryFields)).value, base64(86));

  await bridge.stop();
  const stopped = bridge.snapshot();
  assert.equal(stopped.profile, null);
  assert.equal(stopped.activeDevice, null);
  assert.equal(stopped.deviceState, null);
  assert.equal(stopped.endpoint, null);
  assert.equal(stopped.sessions.length, 0);
  assert.ok(stopped.devices.some((device) => device.id === HEART_RATE));
});

test('custom device runs periodic streams, write rules, manual state, and target notifications', async (context) => {
  const path = await directory(context);
  const file = join(path, 'devices.json');
  const bridge = createBridge();
  const actions = createActions({ bridge, persistDevices: (profiles) => persistDeviceFile(file, profiles) });
  const port = await openPort();
  context.after(() => bridge.stop());
  assert.deepEqual(actions.saveDevice(widgetProfile()), { id: 'custom.widget' });
  await bridge.start(localHost, port, 'device', 'custom.widget');
  const active = bridge.snapshot().activeDevice;
  assert.equal(active.id, 'custom.widget');
  assert.equal(active.address, '02:00:00:00:00:77');
  assert.equal(active.serviceCount, 2);
  assert.equal(active.characteristicCount, 3);
  assert.equal(active.builtin, false);
  assert.equal(active.source, 'custom');
  assert.deepEqual(bridge.snapshot().deviceState, { battery: 88, label: 'init' });

  const socket = new WebSocket(bridge.snapshot().endpoint);
  const client = protocolClient(socket);
  await once(socket, 'open');
  const advert = await connectDevice(client, 'link');
  assert.equal(advert.address, '02:00:00:00:00:77');
  const discovered = await client.request('discover', { connectionId: 'link' });
  assert.equal(discovered.services.length, 2);
  const services = discovered.services;
  const tick = findCharacteristic(services, 'FFF0', 'FFF1');
  const control = findCharacteristic(services, 'FFF0', 'FFF2');
  const batteryChar = findCharacteristic(services, '180F', '2A19');
  assert.ok(supports(tick, 'notify') && supports(tick, 'read'));
  assert.ok(supports(control, 'write') && !supports(control, 'notify'));
  assert.ok(supports(batteryChar, 'read') && supports(batteryChar, 'notify'));

  const tickFields = { connectionId: 'link', serviceUuid: uuid16('FFF0'), characteristicUuid: uuid16('FFF1') };
  const controlFields = { connectionId: 'link', serviceUuid: uuid16('FFF0'), characteristicUuid: uuid16('FFF2') };
  const batteryFields = { connectionId: 'link', serviceUuid: uuid16('180F'), characteristicUuid: uuid16('2A19') };
  const isTick = (message) => message.event === 'notification' && normalizeUuid(message.characteristicUuid) === uuid16('FFF1');
  const isBattery = (message) => message.event === 'notification' && normalizeUuid(message.characteristicUuid) === uuid16('2A19');

  assert.equal((await client.request('read', batteryFields)).value, base64(88));
  assert.equal((await client.request('subscribe', { ...tickFields, enabled: true })).ok, true);
  const first = await client.event(isTick);
  assert.equal(first.value, base64(0xaa, 88));
  const second = await client.event(isTick);
  assert.equal(second.value, base64(0xaa, 88));
  assert.equal((await client.request('read', tickFields)).value, base64(0xaa, 88));

  // Writing the control point before subscribing to 2A19 updates state and the dynamic read only.
  assert.equal((await client.request('write', { ...controlFields, withResponse: true, value: base64(0x01, 0x5a) })).ok, true);
  assert.equal(bridge.snapshot().deviceState.battery, 90);
  const changed = await client.event((message) => isTick(message) && message.value === base64(0xaa, 90), 1500);
  assert.equal(changed.value, base64(0xaa, 90));
  assert.equal((await client.request('read', batteryFields)).value, base64(90));

  // With 2A19 subscribed the rule notification arrives after the write result.
  assert.equal((await client.request('subscribe', { ...batteryFields, enabled: true })).ok, true);
  const writeResult = await client.request('write', { ...controlFields, withResponse: true, value: base64(0x01, 0x64) });
  assert.equal(writeResult.ok, true);
  const ruleNotification = await client.event((message) => isBattery(message) && message.value === base64(100));
  assert.equal(ruleNotification.value, base64(100));
  assert.ok(client.seen.indexOf(writeResult) < client.seen.indexOf(ruleNotification));
  assert.equal(bridge.snapshot().deviceState.battery, 100);

  const [session] = bridge.snapshot().sessions;
  const subscriptions = bridge.snapshot().sessions[0].links.find((link) => link.id === 'link').subscriptions;
  assert.deepEqual(subscriptions.map((item) => [normalizeUuid(item.serviceUuid), normalizeUuid(item.characteristicUuid)]).sort(),
    [[uuid16('180F'), uuid16('2A19')], [uuid16('FFF0'), uuid16('FFF1')]].sort());

  bridge.notify(session.id, 'link', 'utf8', 'ping', { serviceUuid: uuid16('180F'), characteristicUuid: uuid16('2A19') });
  const manual = await client.event((message) => isBattery(message) && message.value === Buffer.from('ping').toString('base64'));
  assert.equal(manual.value, Buffer.from('ping').toString('base64'));

  // Unsubscribing stops the stream timers and rejects manual notifications to that characteristic.
  assert.equal((await client.request('subscribe', { ...tickFields, enabled: false })).ok, true);
  await sleep(80);
  client.drain();
  await sleep(120);
  assert.equal(client.pending().filter(isTick).length, 0);
  assert.throws(() => bridge.notify(session.id, 'link', 'utf8', 'late', { serviceUuid: uuid16('FFF0'), characteristicUuid: uuid16('FFF1') }), /尚未订阅/);

  // Applying state merges top-level keys and feeds the next read / stream tick.
  const applied = bridge.setDeviceState({ battery: 42, custom: { nested: true } });
  assert.deepEqual(applied.state, { battery: 42, label: 'init', custom: { nested: true } });
  assert.deepEqual(bridge.snapshot().deviceState, { battery: 42, label: 'init', custom: { nested: true } });
  assert.equal((await client.request('read', batteryFields)).value, base64(42));

  // Re-subscribing streams the new state, and disconnecting clears subscriptions while keeping device state.
  assert.equal((await client.request('subscribe', { ...tickFields, enabled: true })).ok, true);
  const afterState = await client.event(isTick);
  assert.equal(afterState.value, base64(0xaa, 42));
  bridge.disconnect(session.id, 'link');
  await client.event((message) => message.event === 'disconnected' && message.connectionId === 'link');
  assert.equal(bridge.snapshot().sessions[0].links.length, 0);
  assert.deepEqual(bridge.snapshot().deviceState.battery, 42);
  await sleep(80);
  client.drain();
  await sleep(90);
  assert.equal(client.pending().filter((message) => message.kind === 'event' && message.event === 'notification').length, 0);

  assert.equal((await client.request('connect', { connectionId: 'link', deviceId: advert.deviceId })).ok, true);
  assert.deepEqual(bridge.snapshot().sessions[0].links[0].subscriptions, []);
  assert.equal((await client.request('read', batteryFields)).value, base64(42));
  await sleep(90);
  assert.equal(client.pending().filter((message) => message.kind === 'event' && message.event === 'notification').length, 0);

  // Stop clears the active snapshot; a fresh run starts from the Profile's initial state.
  await bridge.stop();
  assert.equal(bridge.snapshot().activeDevice, null);
  assert.equal(bridge.snapshot().deviceState, null);
  await bridge.start(localHost, port, 'device', 'custom.widget');
  assert.deepEqual(bridge.snapshot().deviceState, { battery: 88, label: 'init' });
  const secondSocket = new WebSocket(bridge.snapshot().endpoint);
  const secondClient = protocolClient(secondSocket);
  await once(secondSocket, 'open');
  const secondAdvert = await connectDevice(secondClient, 'link-2');
  assert.equal(secondAdvert.address, '02:00:00:00:00:77');
  assert.equal((await secondClient.request('read', { connectionId: 'link-2', serviceUuid: uuid16('180F'), characteristicUuid: uuid16('2A19') })).value, base64(88));
  await bridge.stop();

  // Persisted custom devices restore into a new bridge and can be run by id.
  const restored = createBridge();
  context.after(() => restored.stop());
  assert.equal(restoreDeviceFile(file, restored), undefined);
  assert.equal(restored.snapshot().deviceWarning, null);
  assert.deepEqual(restored.deviceLibrary().devices.filter((device) => !device.builtin).map((device) => device.id), ['custom.widget']);
  await restored.start(localHost, await openPort(), 'device', 'custom.widget');
  assert.equal(restored.snapshot().activeDevice.id, 'custom.widget');
  assert.equal(restored.snapshot().activeDevice.address, '02:00:00:00:00:77');
  await restored.stop();
});

test('single notification characteristics auto-match while legacy modes ignore the target argument', async (context) => {
  const path = await directory(context);
  const file = join(path, 'devices.json');
  const bridge = createBridge();
  const actions = createActions({ bridge, persistDevices: (profiles) => persistDeviceFile(file, profiles) });
  const port = await openPort();
  context.after(() => bridge.stop());
  assert.deepEqual(actions.saveDevice(soloProfile()), { id: 'custom.solo' });
  await bridge.start(localHost, port, 'device', 'custom.solo');

  const socket = new WebSocket(bridge.snapshot().endpoint);
  const client = protocolClient(socket);
  await once(socket, 'open');
  await connectDevice(client, 'solo');
  const fields = { connectionId: 'solo', serviceUuid: uuid16('FFF0'), characteristicUuid: uuid16('FFF1') };
  assert.equal((await client.request('subscribe', { ...fields, enabled: true })).ok, true);
  await client.event((message) => message.event === 'notification' && normalizeUuid(message.characteristicUuid) === uuid16('FFF1'));
  const [session] = bridge.snapshot().sessions;

  bridge.notify(session.id, 'solo', 'utf8', 'ping');
  const auto = await client.event((message) => message.event === 'notification' && message.value === Buffer.from('ping').toString('base64'));
  assert.equal(normalizeUuid(auto.characteristicUuid), uuid16('FFF1'));
  bridge.notify(session.id, 'solo', 'hex', '00 ff', { serviceUuid: uuid16('FFF0'), characteristicUuid: uuid16('FFF1') });
  const explicit = await client.event((message) => message.event === 'notification' && message.value === base64(0x00, 0xff));
  assert.equal(explicit.value, base64(0x00, 0xff));
  assert.throws(() => bridge.notify(session.id, 'solo', 'utf8', 'x', { serviceUuid: uuid16('FFF0'), characteristicUuid: uuid16('FFF2') }), /不支持通知|不存在/);
  assert.throws(() => bridge.notify(session.id, 'solo', 'utf8', 'x', { serviceUuid: uuid16('180F'), characteristicUuid: uuid16('2A19') }), /不支持通知|不存在/);

  assert.equal((await client.request('subscribe', { ...fields, enabled: false })).ok, true);
  assert.throws(() => bridge.notify(session.id, 'solo', 'utf8', 'x'), /尚未订阅/);
  await bridge.stop();
  assert.equal(actions.deleteDevice('custom.solo').id, 'custom.solo');

  // Echo mode: the fifth notify argument is ignored and the legacy 4-argument behavior is unchanged.
  await bridge.start(localHost, port, 'echo');
  assert.equal(bridge.snapshot().profile, 'echo');
  assert.equal(bridge.snapshot().activeDevice, null);
  assert.equal(bridge.snapshot().deviceState, null);
  const legacySocket = new WebSocket(bridge.snapshot().endpoint);
  const legacy = protocolClient(legacySocket);
  await once(legacySocket, 'open');
  const echoAdvert = await connectDevice(legacy, 'echo-link');
  assert.equal(normalizeUuid(echoAdvert.serviceUuids[0]), uuid16('FFF0'));
  const echoFields = { connectionId: 'echo-link', serviceUuid: uuid16('FFF0'), characteristicUuid: uuid16('FFF1') };
  assert.equal((await legacy.request('subscribe', { ...echoFields, enabled: true })).ok, true);
  const [legacySession] = bridge.snapshot().sessions;
  bridge.notify(legacySession.id, 'echo-link', 'utf8', 'legacy', { serviceUuid: uuid16('180F'), characteristicUuid: uuid16('2A19') });
  const legacyNotification = await legacy.event((message) => message.event === 'notification' && message.value === Buffer.from('legacy').toString('base64'));
  assert.equal(legacyNotification.value, Buffer.from('legacy').toString('base64'));
  assert.throws(() => bridge.setDeviceState({ heartRate: 1 }), /仅通用设备模拟/);
  await bridge.stop();
  assert.throws(() => bridge.setDeviceState({ heartRate: 1 }), /仅通用设备模拟/);
});

test('running device edits are restricted while other devices stay editable', async (context) => {
  const path = await directory(context);
  const file = join(path, 'devices.json');
  const bridge = createBridge();
  const actions = createActions({ bridge, persistDevices: (profiles) => persistDeviceFile(file, profiles) });
  const port = await openPort();
  context.after(() => bridge.stop());
  const widget = widgetProfile();
  const other = withIdentity(widget, {
    id: 'custom.other', name: '另一个设备', address: '02:00:00:00:00:79', deviceId: '9d4f3a6c-3e4d-4f50-8b6c-1234567890ef',
  });
  assert.deepEqual(actions.saveDevice(other), { id: 'custom.other' });
  assert.deepEqual(actions.saveDevice(widget), { id: 'custom.widget' });
  await bridge.start(localHost, port, 'device', 'custom.widget');
  const before = await readFile(file, 'utf8');
  assert.throws(() => actions.saveDevice({ ...structuredClone(widget), name: '改名失败' }), /运行中/);
  assert.throws(() => actions.deleteDevice('custom.widget'), /运行中/);
  assert.equal(await readFile(file, 'utf8'), before);
  assert.equal(actions.deviceLibrary().devices.find((device) => device.id === 'custom.widget').name, '测试传感器');

  assert.deepEqual(actions.saveDevice({ ...structuredClone(other), name: '另一个设备-改' }), { id: 'custom.other' });
  assert.equal(actions.deviceLibrary().devices.find((device) => device.id === 'custom.other').name, '另一个设备-改');
  assert.deepEqual(actions.deleteDevice('custom.other'), { id: 'custom.other' });
  assert.equal(actions.deviceLibrary().devices.some((device) => device.id === 'custom.other'), false);
  assert.equal(bridge.snapshot().activeDevice.id, 'custom.widget');

  assert.throws(() => actions.saveDevice(actions.deviceLibrary().devices.find((device) => device.id === HEART_RATE).profile), /内置设备不可修改/);
  assert.throws(() => actions.deleteDevice(HEART_RATE), /内置设备不可删除/);
  assert.throws(() => actions.deleteDevice('custom.missing'), /设备不存在/);

  await bridge.stop();
  assert.deepEqual(actions.saveDevice({ ...structuredClone(widget), name: '测试传感器-改' }), { id: 'custom.widget' });
  assert.equal(actions.deviceLibrary().devices.find((device) => device.id === 'custom.widget').name, '测试传感器-改');
  assert.deepEqual(actions.deleteDevice('custom.widget'), { id: 'custom.widget' });
  assert.equal(actions.deviceLibrary().devices.filter((device) => !device.builtin).length, 0);
});

test('device startup defaults to the first library device and rejects unknown ids', async (context) => {
  const bridge = createBridge();
  const port = await openPort();
  context.after(() => bridge.stop());
  const devices = bridge.deviceLibrary().devices;
  assert.ok(devices.length >= 2);
  assert.ok(devices.every((device) => device.builtin === true && device.source === 'builtin'));
  assert.ok(devices.some((device) => device.id === HEART_RATE));
  const first = devices[0];
  await assert.rejects(bridge.start(localHost, port, 'device', 'missing.device'), /所选设备不存在/);
  assert.equal(bridge.snapshot().endpoint, null);
  assert.equal(bridge.snapshot().profile, null);
  assert.equal(bridge.snapshot().activeDevice, null);
  await bridge.start(localHost, port, 'device');
  assert.equal(bridge.snapshot().activeDevice.id, first.id);
  assert.equal(bridge.snapshot().activeDevice.address, first.address);
  assert.deepEqual(bridge.snapshot().deviceState, structuredClone(first.profile.state ?? {}));
  await assert.rejects(bridge.start(localHost, port, 'device', first.id), /Stop the current listener first/);
  await bridge.stop();
  assert.equal(bridge.snapshot().activeDevice, null);
  assert.equal(bridge.snapshot().deviceState, null);
  const second = devices[1];
  await bridge.start(localHost, port, 'device', second.id);
  assert.equal(bridge.snapshot().activeDevice.id, second.id);
  assert.equal(bridge.snapshot().activeDevice.address, second.address);
  assert.equal(bridge.snapshot().activeDevice.serviceCount, second.serviceCount);
  await bridge.stop();
});

test('multi-device mode exposes activeDevices/deviceStates and isolates setDeviceState by deviceId', async (context) => {
  const path = await directory(context);
  const file = join(path, 'devices.json');
  const bridge = createBridge();
  const actions = createActions({ bridge, persistDevices: (profiles) => persistDeviceFile(file, profiles) });
  const port = await openPort();
  context.after(() => bridge.stop());
  const first = widgetProfile();
  const second = secondWidgetProfile();
  actions.saveDevice(first);
  actions.saveDevice(second);
  await bridge.start(localHost, port, 'device', ['custom.widget', 'custom.widget-b']);

  const snapshot = bridge.snapshot();
  assert.equal(snapshot.profile, 'device');
  assert.equal(snapshot.multiDevice, true);
  assert.equal(snapshot.activeDevices.length, 2);
  assert.deepEqual(snapshot.activeDevices.map((device) => device.id), ['custom.widget', 'custom.widget-b']);
  assert.deepEqual(snapshot.activeDevices.map((device) => device.deviceId), [first.peripheral.deviceId, second.peripheral.deviceId]);
  assert.deepEqual(snapshot.activeDevices.map((device) => device.address), [first.peripheral.address, second.peripheral.address]);
  assert.equal(snapshot.activeDevice.id, 'custom.widget');
  assert.deepEqual(snapshot.activeDevice, snapshot.activeDevices[0]);
  assert.deepEqual(snapshot.deviceStates, {
    [first.peripheral.deviceId]: { battery: 88, label: 'init' },
    [second.peripheral.deviceId]: { battery: 61, label: 'second' },
  });
  assert.deepEqual(snapshot.deviceState, snapshot.deviceStates[first.peripheral.deviceId]);
  assert.ok(snapshot.activeDevices.every((device) => device.profile?.schemaVersion === 3));
  assert.equal(snapshot.activeDevices[0].serviceCount, 2);

  assert.throws(() => bridge.setDeviceState({ battery: 70 }), /必须指定 deviceId/);
  const appliedSecond = actions.setDeviceState({ battery: 70 }, second.peripheral.deviceId);
  assert.equal(appliedSecond.state.battery, 70);
  assert.equal(appliedSecond.deviceId, second.peripheral.deviceId);
  assert.equal(appliedSecond.deviceStates[second.peripheral.deviceId].battery, 70);
  assert.equal(appliedSecond.deviceStates[first.peripheral.deviceId].battery, 88);
  let states = bridge.snapshot().deviceStates;
  assert.equal(states[second.peripheral.deviceId].battery, 70);
  assert.equal(states[first.peripheral.deviceId].battery, 88);
  assert.equal(bridge.snapshot().deviceState.battery, 88);

  // profile.id is accepted as a convenience alias and converted to peripheral.deviceId.
  const appliedFirst = bridge.setDeviceState({ battery: 75 }, 'custom.widget');
  assert.equal(appliedFirst.deviceId, first.peripheral.deviceId);
  assert.equal(bridge.snapshot().deviceState.battery, 75);
  assert.equal(bridge.snapshot().deviceStates[first.peripheral.deviceId].battery, 75);
  assert.equal(bridge.snapshot().deviceStates[second.peripheral.deviceId].battery, 70);

  assert.throws(() => bridge.setDeviceState({ battery: 1 }, 'missing-device'), /不在运行中/);
  assert.throws(() => bridge.setDeviceState(null, first.peripheral.deviceId), /JSON 对象/);
  assert.throws(() => bridge.setDeviceState({ battery: 1 }, 42), /设备 ID 无效/);

  await bridge.stop();
  const stopped = bridge.snapshot();
  assert.equal(stopped.activeDevice, null);
  assert.equal(stopped.deviceState, null);
  assert.deepEqual(stopped.activeDevices, []);
  assert.deepEqual(stopped.deviceStates, {});
  assert.equal(stopped.multiDevice, false);
  assert.throws(() => bridge.setDeviceState({ battery: 1 }, first.peripheral.deviceId), /仅通用设备模拟/);

  // String selection keeps the old single-device path and signature.
  await bridge.start(localHost, port, 'device', 'custom.widget');
  const single = bridge.snapshot();
  assert.equal(single.multiDevice, false);
  assert.equal(single.activeDevices.length, 1);
  assert.equal(single.activeDevice.id, 'custom.widget');
  assert.deepEqual(single.deviceStates, { [first.peripheral.deviceId]: { battery: 88, label: 'init' } });
  assert.deepEqual(single.deviceState, { battery: 88, label: 'init' });
  const singleApplied = bridge.setDeviceState({ battery: 50 });
  assert.deepEqual(singleApplied.state, { battery: 50, label: 'init' });
  assert.equal(bridge.snapshot().deviceStates[first.peripheral.deviceId].battery, 50);
  assert.equal(bridge.snapshot().deviceState.battery, 50);
  await bridge.stop();
});

test('multi-device WS routes scan, connect, reads, writes, and targeted notifications by device', async (context) => {
  const path = await directory(context);
  const bridge = createBridge();
  const actions = createActions({ bridge, persistDevices: (profiles) => persistDeviceFile(join(path, 'devices.json'), profiles) });
  const port = await openPort();
  context.after(() => bridge.stop());
  const first = widgetProfile();
  const second = secondWidgetProfile();
  actions.saveDevice(first);
  actions.saveDevice(second);
  await bridge.start(localHost, port, 'device', ['custom.widget', 'custom.widget-b']);

  const socket = new WebSocket(bridge.snapshot().endpoint);
  const client = protocolClient(socket);
  await once(socket, 'open');
  const scanId = 'multi-scan';
  assert.equal((await client.request('scan.start', { scanId })).ok, true);
  const adverts = [
    await client.event((message) => message.event === 'scan.result' && message.scanId === scanId),
    await client.event((message) => message.event === 'scan.result' && message.scanId === scanId),
  ];
  assert.deepEqual(new Set(adverts.map((advert) => advert.deviceId)), new Set([first.peripheral.deviceId, second.peripheral.deviceId]));
  assert.deepEqual(new Set(adverts.map((advert) => advert.address)), new Set([first.peripheral.address, second.peripheral.address]));

  assert.equal((await client.request('connect', { connectionId: 'first-link', deviceId: first.peripheral.deviceId })).ok, true);
  assert.equal((await client.request('connect', { connectionId: 'second-link', deviceId: second.peripheral.deviceId })).ok, true);
  const links = bridge.snapshot().sessions[0].links;
  assert.equal(links.find((link) => link.id === 'first-link').deviceId, first.peripheral.deviceId);
  assert.equal(links.find((link) => link.id === 'second-link').deviceId, second.peripheral.deviceId);

  const firstServices = (await client.request('discover', { connectionId: 'first-link' })).services;
  const secondServices = (await client.request('discover', { connectionId: 'second-link' })).services;
  assert.ok(findCharacteristic(firstServices, 'FFF0', 'FFF1'));
  assert.ok(supports(findCharacteristic(secondServices, 'ABF0', 'ABF1'), 'notify'));
  assert.equal(findService(secondServices, 'FFF0'), undefined);

  const readBattery = (connectionId) => client.request('read', { connectionId, serviceUuid: uuid16('180F'), characteristicUuid: uuid16('2A19') });
  assert.equal((await readBattery('first-link')).value, base64(88));
  assert.equal((await readBattery('second-link')).value, base64(61));

  assert.equal((await client.request('write', { connectionId: 'first-link', serviceUuid: uuid16('FFF0'), characteristicUuid: uuid16('FFF2'), withResponse: true, value: base64(0x01, 0x5a) })).ok, true);
  assert.equal((await readBattery('first-link')).value, base64(90));
  assert.equal((await readBattery('second-link')).value, base64(61));
  assert.equal(bridge.snapshot().deviceStates[first.peripheral.deviceId].battery, 90);
  assert.equal(bridge.snapshot().deviceStates[second.peripheral.deviceId].battery, 61);

  assert.equal((await client.request('subscribe', { connectionId: 'second-link', serviceUuid: uuid16('ABF0'), characteristicUuid: uuid16('ABF1'), enabled: true })).ok, true);
  const secondTick = await client.event((message) => message.event === 'notification' && normalizeUuid(message.characteristicUuid) === uuid16('ABF1'));
  assert.equal(secondTick.value, base64(0xaa, 61));
  assert.equal((await client.request('subscribe', { connectionId: 'first-link', serviceUuid: uuid16('FFF0'), characteristicUuid: uuid16('FFF1'), enabled: true })).ok, true);
  const firstTick = await client.event((message) => message.event === 'notification' && normalizeUuid(message.characteristicUuid) === uuid16('FFF1'));
  assert.equal(firstTick.value, base64(0xaa, 90));

  const [session] = bridge.snapshot().sessions;
  assert.throws(() => bridge.notify(session.id, 'second-link', 'utf8', 'wrong', { serviceUuid: uuid16('FFF0'), characteristicUuid: uuid16('FFF1') }), /不存在或不支持通知/);
  assert.throws(() => bridge.notify(session.id, 'first-link', 'utf8', 'wrong', { serviceUuid: uuid16('ABF0'), characteristicUuid: uuid16('ABF1') }), /不存在或不支持通知/);
  bridge.notify(session.id, 'second-link', 'utf8', 'second-ping', { serviceUuid: uuid16('ABF0'), characteristicUuid: uuid16('ABF1') });
  const secondManual = await client.event((message) => message.event === 'notification' && message.value === Buffer.from('second-ping').toString('base64'));
  assert.equal(normalizeUuid(secondManual.characteristicUuid), uuid16('ABF1'));
  bridge.notify(session.id, 'first-link', 'utf8', 'first-ping', { serviceUuid: uuid16('FFF0'), characteristicUuid: uuid16('FFF1') });
  const firstManual = await client.event((message) => message.event === 'notification' && message.value === Buffer.from('first-ping').toString('base64'));
  assert.equal(normalizeUuid(firstManual.characteristicUuid), uuid16('FFF1'));

  bridge.setDeviceState({ battery: 70 }, second.peripheral.deviceId);
  assert.equal((await readBattery('second-link')).value, base64(70));
  assert.equal((await readBattery('first-link')).value, base64(90));

  assert.equal((await client.request('subscribe', { connectionId: 'second-link', serviceUuid: uuid16('180F'), characteristicUuid: uuid16('2A19'), enabled: true })).ok, true);
  assert.equal((await client.request('write', { connectionId: 'second-link', serviceUuid: uuid16('ABF0'), characteristicUuid: uuid16('ABF2'), withResponse: true, value: base64(0x01, 0x64) })).ok, true);
  const ruleNotification = await client.event((message) => message.event === 'notification'
    && normalizeUuid(message.characteristicUuid) === uuid16('2A19') && message.value === base64(100));
  assert.equal(ruleNotification.value, base64(100));
  assert.equal(bridge.snapshot().deviceStates[second.peripheral.deviceId].battery, 100);
  assert.equal(bridge.snapshot().deviceStates[first.peripheral.deviceId].battery, 90);
  await bridge.stop();
});

test('multi-device selection validation and running locks cover every active device', async (context) => {
  const path = await directory(context);
  const file = join(path, 'devices.json');
  const bridge = createBridge();
  const actions = createActions({ bridge, persistDevices: (profiles) => persistDeviceFile(file, profiles) });
  const port = await openPort();
  context.after(() => bridge.stop());
  const widget = widgetProfile();
  const second = secondWidgetProfile();
  const spare = withIdentity(widgetProfile(), {
    id: 'custom.spare', name: '备用设备', address: '02:00:00:00:00:89',
    deviceId: '7c2d1e4a-1c2b-4d3e-8f4a-1234567890ad',
  });
  actions.saveDevice(widget);
  actions.saveDevice(second);
  actions.saveDevice(spare);

  await assert.rejects(actions.start(localHost, port, 'device', []), /至少选择一台设备/);
  await assert.rejects(actions.start(localHost, port, 'device', ['custom.widget', 'missing.device']), /所选设备不存在/);
  assert.equal(bridge.snapshot().endpoint, null);

  await bridge.start(localHost, port, 'device', ['custom.widget', 'custom.widget-b']);
  const beforeFile = await readFile(file, 'utf8');
  assert.throws(() => actions.saveDevice({ ...structuredClone(widget), name: '改名失败' }), /运行中/);
  assert.throws(() => actions.saveDevice({ ...structuredClone(second), name: '第二台改名失败' }), /运行中/);
  assert.throws(() => actions.deleteDevice('custom.widget'), /运行中/);
  assert.throws(() => actions.deleteDevice('custom.widget-b'), /运行中/);
  assert.equal(await readFile(file, 'utf8'), beforeFile);

  assert.deepEqual(actions.saveDevice({ ...structuredClone(spare), name: '备用设备-改' }), { id: 'custom.spare' });
  assert.deepEqual(actions.deleteDevice('custom.spare'), { id: 'custom.spare' });

  await bridge.stop();
  assert.deepEqual(actions.saveDevice({ ...structuredClone(second), name: '第二台设备-改' }), { id: 'custom.widget-b' });
  assert.deepEqual(actions.deleteDevice('custom.widget'), { id: 'custom.widget' });

  // A one-element array still uses the multi path, but the single-device state convenience API works.
  await bridge.start(localHost, port, 'device', ['custom.widget-b']);
  const single = bridge.snapshot();
  assert.equal(single.multiDevice, true);
  assert.equal(single.activeDevices.length, 1);
  assert.equal(single.activeDevice.id, 'custom.widget-b');
  assert.equal(single.activeDevices[0].deviceId, second.peripheral.deviceId);
  assert.deepEqual(single.deviceStates, { [second.peripheral.deviceId]: { battery: 61, label: 'second' } });
  assert.equal(bridge.setDeviceState({ battery: 63 }).state.battery, 63);
  assert.equal(bridge.snapshot().deviceStates[second.peripheral.deviceId].battery, 63);
  assert.throws(() => actions.deleteDevice('custom.widget-b'), /运行中/);
  await bridge.stop();
  assert.equal(bridge.snapshot().activeDevices.length, 0);
  assert.deepEqual(actions.deleteDevice('custom.widget-b'), { id: 'custom.widget-b' });
});

test('validateDevice compiles a profile without saving and reports semantic errors', () => {
  const bridge = createBridge();
  const before = bridge.deviceLibrary().devices.length;
  const profile = {
    schemaVersion: 3, id: 'custom.validate-only', name: 'Validate Only',
    peripheral: { address: '02:00:00:00:00:7F' },
    gatt: { services: [{ uuid: 'FFF0', characteristics: [{ uuid: 'FFF1', properties: ['read'], value: '00' }] }] },
    state: {},
  };
  const result = bridge.validateDevice(profile);
  assert.equal(result.id, 'custom.validate-only');
  assert.equal(result.services, 1);
  assert.equal(result.characteristics, 1);
  assert.equal(result.profile.schemaVersion, 3);
  assert.equal(bridge.deviceLibrary().devices.length, before);
  const invalid = structuredClone(profile);
  invalid.behavior = { streams: [{ id: 'bad', characteristic: 'FFF0/FFFF', everyMs: 1000, start: 'subscribe', value: '00' }] };
  assert.throws(() => bridge.validateDevice(invalid), /不存在的特征/);
  assert.equal(bridge.deviceLibrary().devices.length, before);
});

test('external pack with hooks loads into the device library and applies hooks on real WS reads and writes', async (context) => {
  const bridge = createBridge();
  const port = await openPort();
  context.after(() => bridge.stop());
  const source = hookPackSource();
  const loaded = await bridge.loadExternalPackSource(source, 'hook-pack.mjs');

  assert.equal(loaded.id, 'pack.hook-demo');
  assert.equal(loaded.name, 'Hook Pack 设备');
  assert.equal(loaded.builtin, true);
  assert.equal(loaded.source, 'pack');
  assert.equal(loaded.external, true);
  assert.equal(loaded.hookCount, 2);
  assert.equal(loaded.hasHooks, true);
  assert.deepEqual(loaded.hookNames, ['onRead', 'onWrite']);
  assert.equal(loaded.sourceFile, 'hook-pack.mjs');
  assert.equal(loaded.profile.id, 'pack.hook-demo');
  assert.equal(loaded.profile.peripheral.address, '02:00:00:00:00:91');
  assert.equal(Object.hasOwn(loaded, 'hooks'), false);
  assert.equal(JSON.stringify(loaded).includes('onRead(event)'), false);

  const packItem = bridge.deviceLibrary().devices.find((device) => device.id === 'pack.hook-demo');
  assert.ok(packItem);
  assert.equal(packItem.source, 'pack');
  assert.equal(packItem.builtin, true);
  assert.equal(packItem.external, true);
  assert.equal(packItem.hookCount, 2);
  assert.deepEqual(packItem.hookNames, ['onRead', 'onWrite']);
  assert.equal(packItem.profile.id, 'pack.hook-demo');
  assert.equal(Object.hasOwn(packItem, 'hooks'), false);
  assert.ok(bridge.snapshot().devices.some((device) => device.id === 'pack.hook-demo' && device.source === 'pack' && device.hookCount === 2));
  assert.equal(bridge.snapshot().devices.find((device) => device.id === 'pack.hook-demo').profile, undefined);

  assert.throws(() => bridge.saveDevice(loaded.profile), /内置设备不可修改/);
  assert.throws(() => bridge.deleteDevice('pack.hook-demo'), /内置设备不可删除/);
  await assert.rejects(bridge.loadExternalPackSource(source, 'again.mjs'), /设备 ID 已存在/);
  await assert.rejects(bridge.loadExternalPackSource(hookPackSource({ id: 'pack.dup-address', name: '重复地址',
    deviceId: 'a1b2c3d4-e5f6-4a7b-8c9d-1234567890ef' }), 'dup-address.mjs'), /设备地址已被占用/);
  await assert.rejects(bridge.loadExternalPackSource('export default {', 'broken.mjs'), /broken\.mjs/);
  const badHooks = hookPackSource({ id: 'pack.bad-hooks', address: '02:00:00:00:00:95',
    deviceId: 'a1b2c3d4-e5f6-4a7b-8c9d-1234567890f0' }).replace('onRead(event)', 'notAHook(event)');
  await assert.rejects(bridge.loadExternalPackSource(badHooks, 'bad-hooks.mjs'), /notAHook|不支持的 hook/);
  assert.deepEqual(bridge.deviceLibrary().devices.filter((device) => device.source === 'pack').map((device) => device.id), ['pack.hook-demo']);

  await bridge.start(localHost, port, 'device', 'pack.hook-demo');
  const started = bridge.snapshot();
  assert.equal(started.profile, 'device');
  assert.equal(started.activeDevice.id, 'pack.hook-demo');
  assert.equal(started.activeDevice.source, 'pack');
  assert.equal(started.activeDevice.hookCount, 2);
  assert.equal(started.activeDevice.hasHooks, true);
  assert.deepEqual(started.deviceState, { count: 0 });
  const deviceKey = started.activeDevice.deviceId;
  assert.equal(deviceKey, 'a1b2c3d4-e5f6-4a7b-8c9d-1234567890ee');
  assert.deepEqual(started.deviceStates, { [deviceKey]: { count: 0 } });

  const socket = new WebSocket(started.endpoint);
  const client = protocolClient(socket);
  await once(socket, 'open');
  const advert = await connectDevice(client, 'pack-link');
  assert.equal(advert.deviceId, deviceKey);
  const services = (await client.request('discover', { connectionId: 'pack-link' })).services;
  assert.ok(supports(findCharacteristic(services, 'BAC0', 'BAC1'), 'read'));
  assert.ok(supports(findCharacteristic(services, 'BAC0', 'BAC1'), 'notify'));
  assert.ok(supports(findCharacteristic(services, 'BAC0', 'BAC2'), 'write'));

  const readResult = await client.request('read', { connectionId: 'pack-link', serviceUuid: uuid16('BAC0'), characteristicUuid: uuid16('BAC1') });
  assert.equal(readResult.ok, true);
  assert.equal(readResult.value, base64(0xca, 0xfe, 0x01));

  assert.equal((await client.request('subscribe', { connectionId: 'pack-link', serviceUuid: uuid16('BAC0'), characteristicUuid: uuid16('BAC1'), enabled: true })).ok, true);
  assert.equal((await client.request('write', { connectionId: 'pack-link', serviceUuid: uuid16('BAC0'), characteristicUuid: uuid16('BAC2'), withResponse: true, value: base64(0x07) })).ok, true);
  const hookNotification = await client.event((message) => message.event === 'notification'
    && normalizeUuid(message.characteristicUuid) === uuid16('BAC1'));
  assert.equal(hookNotification.value, base64(0xaa, 0x07));
  assert.equal(bridge.snapshot().deviceState.count, 7);
  assert.equal(bridge.snapshot().deviceStates[deviceKey].count, 7);
  assert.equal((await client.request('read', { connectionId: 'pack-link', serviceUuid: uuid16('BAC0'), characteristicUuid: uuid16('BAC1') })).value, base64(0xca, 0xfe, 0x01));

  await bridge.stop();
  assert.equal(bridge.snapshot().activeDevice, null);
  assert.ok(bridge.deviceLibrary().devices.some((device) => device.id === 'pack.hook-demo' && device.source === 'pack'));
});

test('multi-device runs carry pack hooks per device without affecting plain custom devices', async (context) => {
  const bridge = createBridge();
  const actions = createActions({ bridge });
  const port = await openPort();
  context.after(() => bridge.stop());
  assert.deepEqual(actions.saveDevice(widgetProfile()), { id: 'custom.widget' });
  const loaded = await actions.importPackSource(hookPackSource(), 'multi-hook-pack.mjs');
  assert.equal(loaded.id, 'pack.hook-demo');
  await bridge.start(localHost, port, 'device', ['pack.hook-demo', 'custom.widget']);
  const snapshot = bridge.snapshot();
  assert.equal(snapshot.multiDevice, true);
  assert.equal(snapshot.activeDevices.length, 2);
  assert.equal(snapshot.activeDevices[0].id, 'pack.hook-demo');
  assert.equal(snapshot.activeDevices[0].source, 'pack');
  assert.equal(snapshot.activeDevices[0].hookCount, 2);
  assert.equal(snapshot.activeDevices[1].id, 'custom.widget');
  assert.equal(snapshot.activeDevices[1].source, 'custom');
  assert.equal(snapshot.activeDevices[1].hookCount, 0);
  assert.equal(snapshot.activeDevices[1].hasHooks, false);
  assert.equal(snapshot.deviceStates['a1b2c3d4-e5f6-4a7b-8c9d-1234567890ee'].count, 0);
  assert.equal(snapshot.deviceStates['7b2d1e4a-1c2b-4d3e-8f4a-1234567890ab'].battery, 88);

  const socket = new WebSocket(snapshot.endpoint);
  const client = protocolClient(socket);
  await once(socket, 'open');
  assert.equal((await client.request('scan.start', { scanId: 'pack-scan' })).ok, true);
  const adverts = [
    await client.event((message) => message.event === 'scan.result' && message.scanId === 'pack-scan'),
    await client.event((message) => message.event === 'scan.result' && message.scanId === 'pack-scan'),
  ];
  assert.deepEqual(new Set(adverts.map((advert) => advert.deviceId)),
    new Set(['a1b2c3d4-e5f6-4a7b-8c9d-1234567890ee', '7b2d1e4a-1c2b-4d3e-8f4a-1234567890ab']));
  assert.equal((await client.request('connect', { connectionId: 'pack-link', deviceId: 'a1b2c3d4-e5f6-4a7b-8c9d-1234567890ee' })).ok, true);
  assert.equal((await client.request('connect', { connectionId: 'widget-link', deviceId: '7b2d1e4a-1c2b-4d3e-8f4a-1234567890ab' })).ok, true);

  assert.equal((await client.request('read', { connectionId: 'pack-link', serviceUuid: uuid16('BAC0'), characteristicUuid: uuid16('BAC1') })).value, base64(0xca, 0xfe, 0x01));
  assert.equal((await client.request('read', { connectionId: 'widget-link', serviceUuid: uuid16('180F'), characteristicUuid: uuid16('2A19') })).value, base64(88));

  assert.equal((await client.request('subscribe', { connectionId: 'pack-link', serviceUuid: uuid16('BAC0'), characteristicUuid: uuid16('BAC1'), enabled: true })).ok, true);
  assert.equal((await client.request('write', { connectionId: 'pack-link', serviceUuid: uuid16('BAC0'), characteristicUuid: uuid16('BAC2'), withResponse: true, value: base64(0x09) })).ok, true);
  const note = await client.event((message) => message.event === 'notification' && normalizeUuid(message.characteristicUuid) === uuid16('BAC1'));
  assert.equal(note.value, base64(0xaa, 0x09));
  assert.equal(bridge.snapshot().deviceStates['a1b2c3d4-e5f6-4a7b-8c9d-1234567890ee'].count, 9);
  assert.equal(bridge.snapshot().deviceStates['7b2d1e4a-1c2b-4d3e-8f4a-1234567890ab'].battery, 88);
  await bridge.stop();
});

test('pack file loading and importPackSource action share validation and error handling', async (context) => {
  const path = await directory(context);
  const file = join(path, 'file-pack.mjs');
  const bridge = createBridge();
  context.after(() => bridge.stop());
  const actions = createActions({ bridge });
  await writeFile(file, hookPackSource({ id: 'pack.file-demo', name: '文件 Pack 设备',
    address: '02:00:00:00:00:92', deviceId: 'b2c3d4e5-f6a7-4b8c-9d0e-1234567890ef' }));
  const viaFile = await bridge.loadExternalPackFile(file);
  assert.equal(viaFile.id, 'pack.file-demo');
  assert.equal(viaFile.source, 'pack');
  assert.equal(viaFile.sourceFile, file);
  assert.equal(viaFile.hookCount, 2);

  const viaAction = await actions.importPackSource(hookPackSource({ id: 'pack.action-demo', name: 'Action Pack 设备',
    address: '02:00:00:00:00:93', deviceId: 'c3d4e5f6-a7b8-4c9d-8e0f-1234567890aa' }), 'action-pack.mjs');
  assert.equal(viaAction.id, 'pack.action-demo');
  assert.equal(viaAction.name, 'Action Pack 设备');
  assert.equal(viaAction.source, 'pack');
  assert.equal(viaAction.hookCount, 2);
  assert.equal(viaAction.sourceFile, 'action-pack.mjs');
  assert.deepEqual(bridge.deviceLibrary().devices.filter((device) => device.source === 'pack').map((device) => device.id),
    ['pack.file-demo', 'pack.action-demo']);

  await assert.rejects(actions.importPackSource('export default {', 'action-broken.mjs'), /action-broken\.mjs/);
  await assert.rejects(bridge.loadExternalPackFile(join(path, 'missing-pack.mjs')), /missing-pack\.mjs|加载失败/);
  assert.equal(bridge.deviceLibrary().devices.filter((device) => device.source === 'pack').length, 2);
  assert.throws(() => actions.deleteDevice('pack.action-demo'), /内置设备不可删除/);
});
