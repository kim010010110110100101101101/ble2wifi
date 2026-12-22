import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { WebSocket } from 'ws';
import { compilePack, getBuiltinProfile } from './packs.mjs';
import { startSimulator } from './server.mjs';
import { genericSdkProfile, genericSdkExpectations } from './fixtures/generic-sdk-profile.mjs';

const full = (short) => `0000${short.toLowerCase()}-0000-1000-8000-00805f9b34fb`;
const b64 = (value) => Buffer.from(value).toString('base64');
const hex = (value) => Buffer.from(value.replace(/\s+/g, ''), 'hex').toString('base64');

const HR_SERVICE = full('180D');
const HR_MEASURE = full('2A37');
const HR_CONTROL = full('2A39');
const BATTERY_SERVICE = full('180F');
const BATTERY_LEVEL = full('2A19');
const DEVICE_INFO = full('180A');
const MANUFACTURER = full('2A29');
const MODEL = full('2A24');
const UART_SERVICE = full('FFF0');
const UART_CHAR = full('FFF1');

const WAIT = 2500;

async function listen(context, options) {
  const server = startSimulator({ port: 0, ...options });
  await once(server, 'listening');
  context.after(() => new Promise((resolve) => server.close(resolve)));
  return server;
}

async function attach(context, server) {
  const socket = new WebSocket(`ws://127.0.0.1:${server.address().port}/ble`);
  context.after(() => socket.terminate());
  await once(socket, 'open');
  const inbox = [];
  const log = [];
  const waiters = new Set();
  socket.on('message', (data) => {
    const frame = JSON.parse(data.toString());
    inbox.push(frame);
    log.push(frame);
    for (const wake of [...waiters]) wake();
  });
  let sequence = 0;

  async function next(predicate, timeout = WAIT, label = 'frame') {
    const deadline = Date.now() + timeout;
    for (;;) {
      const index = inbox.findIndex(predicate);
      if (index !== -1) return inbox.splice(index, 1)[0];
      const remaining = deadline - Date.now();
      if (remaining <= 0) throw new Error(`Timed out waiting for ${label}: ${JSON.stringify(inbox)}`);
      await new Promise((resolve) => {
        let timer;
        const wake = () => { clearTimeout(timer); waiters.delete(wake); resolve(); };
        timer = setTimeout(wake, remaining);
        waiters.add(wake);
      });
    }
  }

  const client = {
    socket, server, inbox, log, next,
    async request(op, fields = {}) {
      const id = String(++sequence);
      socket.send(JSON.stringify({ v: 1, kind: 'request', id, op, ...fields }));
      return next((frame) => frame.kind === 'result' && frame.id === id, WAIT, `${op} result`);
    },
    notification(match = {}, timeout = WAIT) {
      const entries = Object.entries(match);
      return next((frame) => frame.kind === 'event' && frame.event === 'notification' &&
        entries.every(([key, value]) => frame[key] === value), timeout, `notification ${JSON.stringify(match)}`);
    },
    event(name, match = {}, timeout = WAIT) {
      const entries = Object.entries(match);
      return next((frame) => frame.kind === 'event' && frame.event === name &&
        entries.every(([key, value]) => frame[key] === value), timeout, `event ${name}`);
    },
    async silence(ms = 70) {
      await delay(ms);
      const left = client.inbox.filter((frame) => frame.kind === 'event' && frame.event === 'notification');
      assert.deepEqual(left, [], 'unexpected notifications: ' + JSON.stringify(left));
      client.inbox.length = 0;
    },
  };
  return client;
}

async function open(context, options) {
  const server = await listen(context, options);
  return attach(context, server);
}

function heartProfile(everyMs = 20) {
  return {
    schemaVersion: 3,
    id: 'test.ws-heart-rate',
    name: 'WS Heart Rate Band',
    description: 'Device server integration fixture',
    category: 'wearable',
    peripheral: {
      deviceId: '7e44c0f0-1111-4a2a-8a4b-111111111111',
      address: '02:00:00:00:00:77',
      name: 'WS-Heart',
      rssi: -47,
      chunkSize: 20,
      notificationIntervalMs: 0,
    },
    gatt: {
      services: [
        { uuid: '180D', characteristics: [
          { uuid: '2A37', properties: ['notify'], value: '00 48' },
          { uuid: '2A39', properties: ['write'], value: '00 48' },
        ] },
        { uuid: '180F', characteristics: [
          { uuid: '2A19', properties: ['read', 'notify'], value: '56', read: { bytes: [{ u8: 'state.battery' }] } },
        ] },
        { uuid: '180A', characteristics: [
          { uuid: '2A29', properties: ['read'], value: { text: 'BLE2WiFi Demo' } },
          { uuid: '2A24', properties: ['read'], value: { text: 'HR-Band' } },
        ] },
      ],
    },
    state: { heartRate: 72, battery: 86 },
    behavior: {
      initialState: 'start',
      streams: [
        { id: 'heart-rate', characteristic: '180D/2A37', everyMs, delayMs: 0, start: 'subscribe',
          value: { bytes: [0, { u8: 'state.heartRate' }] } },
      ],
      rules: [
        { name: 'set heart rate', characteristic: '180D/2A39', match: { type: 'hex', value: '01 ?? **' },
          set: { heartRate: { u8: 'payload', offset: 1 } },
          notify: [{ characteristic: '180D/2A37', value: { bytes: [0, { u8: 'state.heartRate' }] } }] },
      ],
    },
  };
}

function chunkProfile() {
  return {
    schemaVersion: 3,
    id: 'test.ws-chunk-echo',
    name: 'WS Chunk Echo',
    peripheral: {
      deviceId: '7e44c0f0-2222-4a2a-8a4b-222222222222',
      address: '02:00:00:00:00:78',
      name: 'WS-Chunk',
      rssi: -48,
      chunkSize: 2,
      notificationIntervalMs: 5,
    },
    gatt: { services: [{ uuid: 'FFF0', characteristics: [
      { uuid: 'FFF1', properties: ['read', 'write', 'notify'], value: '' },
    ] }] },
    behavior: { streams: [], rules: [
      { name: 'echo', characteristic: 'FFF0/FFF1', match: { type: 'any' },
        notify: [{ characteristic: 'FFF0/FFF1', value: { payload: true } }] },
    ] },
  };
}

test('generic device WS: multi-service discover, dynamic reads, subscribed stream, write rule and state snapshot', async (context) => {
  const client = await open(context, { device: heartProfile() });

  assert.equal((await client.request('scan.start', { scanId: 'none', serviceUuids: ['1234'] })).ok, true);
  await delay(50);
  assert.deepEqual(client.inbox, []);
  assert.equal((await client.request('scan.start', { scanId: 'hr', serviceUuids: ['180D'] })).ok, true);
  const advert = await client.event('scan.result', { scanId: 'hr' });
  assert.equal(advert.name, 'WS-Heart');
  assert.equal(advert.address, '02:00:00:00:00:77');
  assert.equal(advert.deviceId, heartProfile().peripheral.deviceId);
  assert.deepEqual(advert.serviceUuids, [HR_SERVICE, BATTERY_SERVICE, DEVICE_INFO]);
  assert.equal('manufacturerData' in advert, false);
  assert.equal('txPower' in advert, false);
  await client.request('scan.stop', { scanId: 'hr' });

  assert.equal((await client.request('connect', { connectionId: 'link', deviceId: advert.deviceId })).ok, true);
  const { services } = await client.request('discover', { connectionId: 'link' });
  assert.deepEqual(services.map(({ uuid }) => uuid), [HR_SERVICE, BATTERY_SERVICE, DEVICE_INFO]);
  const hr = services[0].characteristics;
  assert.deepEqual(hr.map(({ uuid, properties }) => [uuid, properties]), [[HR_MEASURE, 16], [HR_CONTROL, 8]]);
  assert.deepEqual(services[1].characteristics.map(({ uuid, properties }) => [uuid, properties]), [[BATTERY_LEVEL, 18]]);
  assert.deepEqual(services[2].characteristics.map(({ uuid, properties }) => [uuid, properties]),
    [[MANUFACTURER, 2], [MODEL, 2]]);
  assert.equal(services.every(({ characteristics }) => characteristics.every(({ descriptors }) => descriptors === undefined)), true);

  assert.equal((await client.request('read', { connectionId: 'link', serviceUuid: DEVICE_INFO, characteristicUuid: MANUFACTURER })).value,
    b64('BLE2WiFi Demo'));
  assert.equal((await client.request('read', { connectionId: 'link', serviceUuid: BATTERY_SERVICE, characteristicUuid: BATTERY_LEVEL })).value,
    hex('56'));
  const unreadable = await client.request('read', { connectionId: 'link', serviceUuid: HR_SERVICE, characteristicUuid: HR_MEASURE });
  assert.equal(unreadable.ok, false);
  assert.equal(unreadable.error, 'Characteristic is not readable');
  assert.equal(unreadable.gattStatus, 0x02);

  assert.equal((await client.request('subscribe', { connectionId: 'link', serviceUuid: HR_SERVICE,
    characteristicUuid: HR_MEASURE, enabled: true })).ok, true);
  const first = await client.notification();
  assert.equal(first.value, hex('00 48'));
  assert.equal(first.connectionId, 'link');
  assert.equal(first.serviceUuid, HR_SERVICE);
  assert.equal(first.characteristicUuid, HR_MEASURE);
  assert.equal('notificationId' in first, false);
  assert.equal('ackRequired' in first, false);

  const [session] = client.server.sessions();
  assert.equal(session.links.length, 1);
  assert.equal(session.links[0].id, 'link');
  assert.equal(session.links[0].subscribed, true);
  assert.deepEqual(session.links[0].subscriptions, [{ serviceUuid: HR_SERVICE, characteristicUuid: HR_MEASURE }]);
  assert.equal(session.links[0].value, hex('00 48'));

  assert.deepEqual(client.server.deviceState(), { heartRate: 72, battery: 86 });

  const writeValue = hex('01 50');
  const startIndex = client.log.length;
  const writeResult = await client.request('write', { connectionId: 'link', serviceUuid: HR_SERVICE,
    characteristicUuid: HR_CONTROL, withResponse: true, value: writeValue });
  assert.equal(writeResult.ok, true);
  const control = await client.notification({ value: hex('00 50') });
  assert.equal(control.characteristicUuid, HR_MEASURE);
  assert.deepEqual(client.server.deviceState(), { heartRate: 80, battery: 86 });
  const resultIndex = client.log.findIndex((frame, index) => index >= startIndex && frame.kind === 'result' && frame.id === writeResult.id);
  const controlIndex = client.log.findIndex((frame, index) => index >= startIndex &&
    frame.kind === 'event' && frame.value === hex('00 50'));
  assert.ok(resultIndex !== -1 && controlIndex !== -1 && resultIndex < controlIndex,
    `write result must precede its notification (result=${resultIndex}, notification=${controlIndex})`);

  assert.deepEqual(client.server.setState({ heartRate: 91 }), { heartRate: 91, battery: 86 });
  const afterState = await client.notification({ value: hex('00 5B') });
  assert.equal(afterState.value, hex('00 5B'));
  assert.equal(client.server.deviceState().heartRate, 91);
  assert.equal(client.server.deviceState().battery, 86);
  assert.throws(() => client.server.setState(null), /设备状态必须为 JSON 对象/);
  assert.throws(() => client.server.setState([1, 2]), /设备状态必须为 JSON 对象/);

  assert.equal((await client.request('subscribe', { connectionId: 'link', serviceUuid: HR_SERVICE,
    characteristicUuid: HR_MEASURE, enabled: false })).ok, true);
  await client.silence(80);
  assert.equal(client.server.sessions()[0].links[0].subscribed, false);
  assert.deepEqual(client.server.sessions()[0].links[0].subscriptions, []);
  assert.equal((await client.request('read', { connectionId: 'link', serviceUuid: BATTERY_SERVICE,
    characteristicUuid: BATTERY_LEVEL })).value, hex('56'));

  assert.equal((await client.request('disconnect', { connectionId: 'link' })).ok, true);
  assert.equal((await client.request('read', { connectionId: 'link', serviceUuid: BATTERY_SERVICE,
    characteristicUuid: BATTERY_LEVEL })).error, 'Not connected');
  assert.equal(client.server.sessions()[0].links.length, 0);
});

test('generic device WS: chunked stream notifications, manual notify and unsubscribe gating', async (context) => {
  const client = await open(context, { device: chunkProfile() });
  assert.equal((await client.request('connect', { connectionId: 'link', deviceId: '7e44c0f0-2222-4a2a-8a4b-222222222222' })).ok, true);
  assert.equal((await client.request('subscribe', { connectionId: 'link', serviceUuid: UART_SERVICE,
    characteristicUuid: UART_CHAR, enabled: true })).ok, true);

  const writeValue = b64([1, 2, 3, 4, 5]);
  const logStart = client.log.length;
  assert.equal((await client.request('write', { connectionId: 'link', serviceUuid: UART_SERVICE,
    characteristicUuid: UART_CHAR, withResponse: true, value: writeValue })).ok, true);
  const chunks = [];
  for (let index = 0; index < 3; index++) chunks.push(await client.notification());
  assert.deepEqual(chunks.map(({ value }) => value), [b64([1, 2]), b64([3, 4]), b64([5])]);
  assert.deepEqual(chunks.map(({ connectionId }) => connectionId), ['link', 'link', 'link']);
  assert.equal(Buffer.concat(chunks.map(({ value }) => Buffer.from(value, 'base64'))).toString('hex'), '0102030405');
  const resultIndex = client.log.findIndex((frame, index) => index >= logStart && frame.kind === 'result');
  const firstChunkIndex = client.log.findIndex((frame, index) => index >= logStart && frame.kind === 'event' && frame.event === 'notification');
  assert.ok(resultIndex !== -1 && firstChunkIndex !== -1 && resultIndex < firstChunkIndex,
    'write ack must be sent before chunked notifications');
  await client.silence(60);
  assert.equal(client.server.sessions()[0].links[0].value, b64([5]));

  const [session] = client.server.sessions();
  const target = { serviceUuid: UART_SERVICE, characteristicUuid: UART_CHAR };
  client.server.notify(session.id, 'link', b64([9, 8, 7]), target);
  const manualChunks = [await client.notification(), await client.notification()];
  assert.deepEqual(manualChunks.map(({ value }) => value), [b64([9, 8]), b64([7])]);
  assert.equal(client.server.sessions()[0].links[0].value, b64([7]));

  assert.throws(() => client.server.notify(session.id, 'link', b64([1]), { serviceUuid: HR_SERVICE, characteristicUuid: HR_MEASURE }),
    /Unknown characteristic/);
  assert.throws(() => client.server.notify(session.id, 'link', 'not-base64', target), /Invalid value/);

  assert.equal((await client.request('subscribe', { connectionId: 'link', serviceUuid: UART_SERVICE,
    characteristicUuid: UART_CHAR, enabled: false })).ok, true);
  assert.throws(() => client.server.notify(session.id, 'link', b64([1]), target), /Link is not subscribed/);
  await client.silence(40);
});

test('generic device WS: connections using the same connectionId stay isolated and device state is shared', async (context) => {
  const server = await listen(context, { device: heartProfile(20) });
  const first = await attach(context, server);
  const second = await attach(context, server);
  assert.equal((await first.request('connect', { connectionId: 'link', deviceId: heartProfile().peripheral.deviceId })).ok, true);
  assert.equal((await second.request('connect', { connectionId: 'link', deviceId: heartProfile().peripheral.deviceId })).ok, true);

  assert.equal((await first.request('subscribe', { connectionId: 'link', serviceUuid: HR_SERVICE,
    characteristicUuid: HR_MEASURE, enabled: true })).ok, true);
  const one = await first.notification();
  assert.equal(one.value, hex('00 48'));
  await second.silence(60);

  let sessions = server.sessions();
  assert.equal(sessions.length, 2);
  assert.equal(sessions[0].links[0].id, 'link');
  assert.equal(sessions[1].links[0].id, 'link');
  assert.deepEqual(sessions[0].links[0].subscriptions, [{ serviceUuid: HR_SERVICE, characteristicUuid: HR_MEASURE }]);
  assert.deepEqual(sessions[1].links[0].subscriptions, []);

  const target = { serviceUuid: HR_SERVICE, characteristicUuid: HR_MEASURE };
  server.notify(sessions[0].id, 'link', hex('00 90'), target);
  const manual = await first.notification({ value: hex('00 90') });
  assert.equal(manual.value, hex('00 90'));
  await second.silence(60);

  assert.equal((await second.request('subscribe', { connectionId: 'link', serviceUuid: BATTERY_SERVICE,
    characteristicUuid: BATTERY_LEVEL, enabled: true })).ok, true);
  server.notify(sessions[1].id, 'link', hex('37'), { serviceUuid: BATTERY_SERVICE, characteristicUuid: BATTERY_LEVEL });
  const battery = await second.notification({ value: hex('37') });
  assert.equal(battery.characteristicUuid, BATTERY_LEVEL);
  assert.equal(first.inbox.some((frame) => frame.value === hex('37')), false);

  assert.equal((await second.request('subscribe', { connectionId: 'link', serviceUuid: HR_SERVICE,
    characteristicUuid: HR_MEASURE, enabled: true })).ok, true);
  await second.notification({ value: hex('00 48') });
  assert.equal((await first.request('write', { connectionId: 'link', serviceUuid: HR_SERVICE,
    characteristicUuid: HR_CONTROL, withResponse: true, value: hex('01 64') })).ok, true);
  const shared = await second.notification({ value: hex('00 64') });
  assert.equal(shared.value, hex('00 64'));
  assert.equal(server.deviceState().heartRate, 100);

  sessions = server.sessions();
  assert.deepEqual(sessions.map((entry) => entry.links[0].subscriptions.length), [1, 2]);
  assert.equal(new Set(sessions.map((entry) => entry.id)).size, 2);
});

test('generic device WS: disconnect cleanup, connectionId reuse and behavior-triggered disconnect', async (context) => {
  const client = await open(context, { device: heartProfile(20) });
  const deviceId = heartProfile().peripheral.deviceId;
  assert.equal((await client.request('connect', { connectionId: 'link', deviceId })).ok, true);
  assert.equal((await client.request('connect', { connectionId: 'link', deviceId })).error, 'Invalid connection');
  assert.equal((await client.request('subscribe', { connectionId: 'link', serviceUuid: HR_SERVICE,
    characteristicUuid: HR_MEASURE, enabled: true })).ok, true);
  await client.notification();
  assert.equal((await client.request('disconnect', { connectionId: 'link' })).ok, true);
  await client.silence(60);

  assert.equal((await client.request('connect', { connectionId: 'link', deviceId })).ok, true);
  assert.equal((await client.request('subscribe', { connectionId: 'link', serviceUuid: HR_SERVICE,
    characteristicUuid: HR_MEASURE, enabled: true })).ok, true);
  await client.notification();
  const [session] = client.server.sessions();
  client.server.disconnectLink(session.id, 'link');
  const disconnected = await client.event('disconnected');
  assert.equal(disconnected.connectionId, 'link');
  assert.equal(client.server.sessions()[0].links.length, 0);
  assert.equal((await client.request('read', { connectionId: 'link', serviceUuid: BATTERY_SERVICE,
    characteristicUuid: BATTERY_LEVEL })).error, 'Not connected');
  await client.silence(50);

  const closing = heartProfile(20);
  closing.id = 'test.ws-disconnect-rule';
  closing.behavior = {
    streams: [],
    rules: [{ name: 'close link', characteristic: '180D/2A39', match: { type: 'hex', value: '01 FF' }, disconnect: true }],
  };
  const secondServer = await listen(context, { device: closing });
  const second = await attach(context, secondServer);
  assert.equal((await second.request('connect', { connectionId: 'link', deviceId })).ok, true);
  assert.equal((await second.request('write', { connectionId: 'link', serviceUuid: HR_SERVICE,
    characteristicUuid: HR_CONTROL, withResponse: true, value: hex('01 FF') })).ok, true);
  const gone = await second.event('disconnected');
  assert.equal(gone.connectionId, 'link');
  await delay(20);
  assert.equal(secondServer.sessions()[0].links.length, 0);
  assert.equal((await second.request('read', { connectionId: 'link', serviceUuid: BATTERY_SERVICE,
    characteristicUuid: BATTERY_LEVEL })).error, 'Not connected');
});

test('generic device WS: pairing gate, descriptor read/write and scan broadcast extras', async (context) => {
  const profile = {
    schemaVersion: 3,
    id: 'test.ws-secure',
    name: 'WS Secure Device',
    peripheral: {
      deviceId: '7e44c0f0-3333-4a2a-8a4b-333333333333',
      address: '02:00:00:00:00:79',
      name: 'WS-Secure',
      rssi: -49,
      manufacturerData: '01 02 AB',
      serviceData: [{ uuid: '180F', hex: '56' }],
      txPower: -6,
      appearance: 832,
    },
    options: { pairing: 'required' },
    gatt: { services: [{ uuid: '180A', characteristics: [
      { uuid: '2A29', properties: ['read'], value: { text: 'Secure' },
        descriptors: [{ uuid: '2901', value: { text: 'Manufacturer' }, readable: true, writable: true }] },
    ] }] },
  };
  const client = await open(context, { device: profile });
  assert.equal((await client.request('scan.start', { scanId: 'secure' })).ok, true);
  const advert = await client.event('scan.result', { scanId: 'secure' });
  assert.equal(advert.manufacturerData, '0102AB');
  assert.deepEqual(advert.serviceData, [{ uuid: BATTERY_SERVICE, hex: '56' }]);
  assert.equal(advert.txPower, -6);
  assert.equal(advert.appearance, 832);
  await client.request('scan.stop', { scanId: 'secure' });

  assert.equal((await client.request('connect', { connectionId: 'link', deviceId: advert.deviceId })).ok, true);
  const { services: [info] } = await client.request('discover', { connectionId: 'link' });
  const manufacturer = info.characteristics[0];
  assert.deepEqual(manufacturer.descriptors, [{ uuid: full('2901'), readable: true, writable: true }]);
  assert.equal((await client.request('read', { connectionId: 'link', serviceUuid: DEVICE_INFO,
    characteristicUuid: MANUFACTURER })).error, 'Link is not paired');
  assert.equal((await client.request('pair', { connectionId: 'link' })).ok, true);
  assert.equal((await client.request('read', { connectionId: 'link', serviceUuid: DEVICE_INFO,
    characteristicUuid: MANUFACTURER })).value, b64('Secure'));

  const fields = { connectionId: 'link', serviceUuid: DEVICE_INFO, characteristicUuid: MANUFACTURER,
    descriptorUuid: full('2901') };
  assert.equal((await client.request('descriptor.read', fields)).value, b64('Manufacturer'));
  assert.equal((await client.request('descriptor.write', { ...fields, value: b64('Changed') })).ok, true);
  assert.equal((await client.request('descriptor.read', fields)).value, b64('Changed'));
  assert.equal((await client.request('descriptor.read', { ...fields, descriptorUuid: full('2902') })).error, 'Unknown descriptor');
});

test('generic device WS: write limits and indication acknowledgement flow control', async (context) => {
  const limited = {
    schemaVersion: 3,
    id: 'test.ws-limited',
    name: 'WS Limited',
    peripheral: { deviceId: '7e44c0f0-4444-4a2a-8a4b-444444444444', address: '02:00:00:00:00:7A', name: 'WS-Limited' },
    options: { maxWriteLength: 4 },
    gatt: { services: [{ uuid: 'FFF0', characteristics: [
      { uuid: 'FFF1', properties: ['write'], value: '' },
    ] }] },
  };
  const client = await open(context, { device: limited });
  assert.equal((await client.request('connect', { connectionId: 'link', deviceId: limited.peripheral.deviceId })).ok, true);
  const over = await client.request('write', { connectionId: 'link', serviceUuid: UART_SERVICE,
    characteristicUuid: UART_CHAR, withResponse: true, value: b64([1, 2, 3, 4, 5]) });
  assert.equal(over.ok, false);
  assert.equal(over.error, 'Value exceeds write limit (4 bytes)');
  assert.equal(over.gattStatus, 0x0D);
  assert.equal((await client.request('write', { connectionId: 'link', serviceUuid: UART_SERVICE,
    characteristicUuid: UART_CHAR, withResponse: true, value: b64([1, 2, 3, 4]) })).ok, true);
  const malformed = await client.request('write', { connectionId: 'link', serviceUuid: UART_SERVICE,
    characteristicUuid: UART_CHAR, withResponse: true, value: '%%%' });
  assert.equal(malformed.error, 'Invalid value');
  assert.equal(malformed.gattStatus, 0x0D);
  const wrongWriteType = await client.request('write', { connectionId: 'link', serviceUuid: UART_SERVICE,
    characteristicUuid: UART_CHAR, withResponse: false, value: b64([1]) });
  assert.equal(wrongWriteType.error, 'Unsupported write type');
  assert.equal(wrongWriteType.gattStatus, 0x03);

  const indication = {
    schemaVersion: 3,
    id: 'test.ws-indication',
    name: 'WS Indication',
    peripheral: { deviceId: '7e44c0f0-5555-4a2a-8a4b-555555555555', address: '02:00:00:00:00:7B',
      name: 'WS-Indication', chunkSize: 1, notificationIntervalMs: 0 },
    options: { indicationAck: true },
    gatt: { services: [{ uuid: '180D', characteristics: [
      { uuid: '2A37', properties: ['indicate'], value: '00 48' },
      { uuid: '2A39', properties: ['write'], value: '' },
    ] }] },
    state: { heartRate: 72 },
    behavior: { streams: [{ id: 'hr', characteristic: '180D/2A37', everyMs: 20, start: 'subscribe',
      value: { bytes: [0, { u8: 'state.heartRate' }] } }], rules: [] },
  };
  const ackClient = await open(context, { device: indication });
  assert.equal((await ackClient.request('connect', { connectionId: 'link', deviceId: indication.peripheral.deviceId })).ok, true);
  assert.equal((await ackClient.request('subscribe', { connectionId: 'link', serviceUuid: HR_SERVICE,
    characteristicUuid: HR_MEASURE, enabled: true })).ok, true);
  const first = await ackClient.notification();
  assert.equal(first.value, hex('00 48'));
  assert.equal(first.ackRequired, true);
  assert.match(first.notificationId, /^ind-/);
  assert.equal(first.notificationId, 'ind-1');
  await ackClient.silence(80);

  const wrong = await ackClient.request('indication.ack', { connectionId: 'link', serviceUuid: HR_SERVICE,
    characteristicUuid: HR_MEASURE, notificationId: 'ind-404' });
  assert.equal(wrong.ok, false);
  assert.match(wrong.error, /does not match|pending/i);
  assert.equal((await ackClient.request('indication.ack', { connectionId: 'link', serviceUuid: HR_SERVICE,
    characteristicUuid: HR_MEASURE, notificationId: first.notificationId })).ok, true);
  const second = await ackClient.notification();
  assert.equal(second.value, hex('00 48'));
  assert.equal(second.ackRequired, true);
  assert.notEqual(second.notificationId, first.notificationId);
  assert.equal((await ackClient.request('indication.ack', { connectionId: 'link', serviceUuid: HR_SERVICE,
    characteristicUuid: HR_MEASURE, notificationId: second.notificationId })).ok, true);
});

test('generic device WS: compiled pack input is accepted and does not leak into scan fields', async (context) => {
  const compiled = compilePack('demo.uart-echo');
  const client = await open(context, { device: compiled });
  assert.equal((await client.request('scan.start', { scanId: 'pack' })).ok, true);
  const advert = await client.event('scan.result', { scanId: 'pack' });
  assert.equal(advert.name, 'UART-Echo');
  assert.equal(advert.deviceId, '8a6c4e2f-3b1d-4f7a-9c5e-0d2b1a6f7e43');
  assert.equal('manufacturerData' in advert, false);
  assert.equal((await client.request('connect', { connectionId: 'link', address: advert.address })).ok, true);
  const { services: [service] } = await client.request('discover', { connectionId: 'link' });
  assert.equal(service.uuid, UART_SERVICE);
  assert.equal((await client.request('subscribe', { connectionId: 'link', serviceUuid: UART_SERVICE,
    characteristicUuid: UART_CHAR, enabled: true })).ok, true);
  assert.equal((await client.request('write', { connectionId: 'link', serviceUuid: UART_SERVICE,
    characteristicUuid: UART_CHAR, withResponse: false, value: b64([7, 8, 9]) })).ok, true);
  const echoed = await client.notification();
  assert.equal(echoed.value, b64([7, 8, 9]));
  assert.equal(getBuiltinProfile('demo.uart-echo').id, 'demo.uart-echo');
});

test('generic SDK fixture WS: capabilities, pairing gate, descriptors, indication ack and app-level long write', async (context) => {
  const full = (short) => '0000' + short.toLowerCase() + '-0000-1000-8000-00805f9b34fb';
  const FFF1 = full('FFF1');
  const FFF2 = full('FFF2');
  const FFF3 = full('FFF3');
  const HR = full('2A37');
  const client = await open(context, { device: genericSdkProfile, onActivity: () => {} });
  assert.equal((await client.request('scan.start', { scanId: 'sdk', serviceUuids: [full('180D')] })).ok, true);
  const advert = await client.event('scan.result', { scanId: 'sdk' });
  assert.equal(advert.name, genericSdkExpectations.name);
  assert.equal(advert.manufacturerData, genericSdkExpectations.manufacturerData);
  assert.equal(advert.txPower, genericSdkExpectations.txPower);
  assert.equal(advert.appearance, 0x0340);
  assert.deepEqual(advert.serviceData, [{ uuid: full('180F'), hex: '56' }, { uuid: full('FFF0'), hex: '01' }]);
  await client.request('scan.stop', { scanId: 'sdk' });

  const connected = await client.request('connect', { connectionId: 'link', deviceId: genericSdkProfile.peripheral.deviceId });
  assert.equal(connected.ok, true);
  assert.equal(connected.maxWriteLength, 1024);
  assert.equal(connected.mtu, 517);

  const fields = { connectionId: 'link', serviceUuid: full('FFF0'), characteristicUuid: FFF1 };
  const blocked = await client.request('read', fields);
  assert.equal(blocked.ok, false);
  assert.equal(blocked.error, 'Link is not paired');
  assert.equal(blocked.gattStatus, 0x05);
  assert.equal((await client.request('pair', { connectionId: 'link' })).ok, true);
  const pairedRead = await client.request('read', fields);
  assert.equal(pairedRead.value, b64([7]));
  assert.equal('gattStatus' in pairedRead, false);

  const discovery = await client.request('discover', { connectionId: 'link' });
  assert.equal(discovery.ok, true);
  const fff0 = discovery.services.find((service) => service.uuid === full('FFF0'));
  const fff1 = fff0.characteristics.find((characteristic) => characteristic.uuid === FFF1);
  assert.deepEqual(fff1.descriptors, [
    { uuid: full('2901'), readable: true, writable: true },
    { uuid: full('2903'), readable: true, writable: true },
  ]);
  const descriptorBase = { connectionId: 'link', serviceUuid: full('FFF0'), characteristicUuid: FFF1 };
  const description = await client.request('descriptor.read', { ...descriptorBase, descriptorUuid: full('2901') });
  assert.equal(Buffer.from(description.value, 'base64').toString('utf8'), 'Level');
  assert.equal((await client.request('descriptor.write', { ...descriptorBase, descriptorUuid: full('2901'), value: b64(Buffer.from('Changed')) })).ok, true);
  assert.equal(Buffer.from((await client.request('descriptor.read', { ...descriptorBase, descriptorUuid: full('2901') })).value, 'base64').toString('utf8'), 'Changed');

  // Pairing gate and custom descriptors remain opt-in WS ops; MTU negotiation is explicit too.
  const mtu = await client.request('mtu.request', { connectionId: 'link', mtu: 517 });
  assert.deepEqual({ ok: mtu.ok, mtu: mtu.mtu, maxWriteLength: mtu.maxWriteLength }, { ok: true, mtu: 517, maxWriteLength: 1024 });
  const smaller = await client.request('mtu.request', { connectionId: 'link', mtu: 100 });
  assert.equal(smaller.mtu, 100);
  assert.equal((await client.request('mtu.request', { connectionId: 'link', mtu: 22 })).ok, false);

  // requestMtu now drives chunkLimit: with mtu 100 a single 700 B WS block exceeds 97 B and is rejected.
  const longWrite = Buffer.alloc(700, 0xAB);
  longWrite[0] = 0x11;
  longWrite[699] = 0xCD;
  const blockedLongWrite = await client.request('write', { connectionId: 'link', serviceUuid: full('FFF0'), characteristicUuid: FFF2,
    withResponse: false, value: longWrite.toString('base64') });
  assert.equal(blockedLongWrite.ok, false);
  assert.equal(blockedLongWrite.error, 'Value exceeds MTU payload (97 bytes)');
  assert.equal(blockedLongWrite.gattStatus, 0x0D);

  // After requesting mtu 517 the chunkLimit is 514: the same 700 B payload goes as 514 + 186.
  assert.equal((await client.request('mtu.request', { connectionId: 'link', mtu: 517 })).mtu, 517);
  assert.equal((await client.request('subscribe', { ...descriptorBase, enabled: true })).ok, true);
  assert.equal((await client.request('write', { connectionId: 'link', serviceUuid: full('FFF0'), characteristicUuid: FFF2,
    withResponse: false, offset: 0, final: false, value: longWrite.subarray(0, 514).toString('base64') })).ok, true);
  await client.silence(60);
  assert.equal((await client.request('write', { connectionId: 'link', serviceUuid: full('FFF0'), characteristicUuid: FFF2,
    withResponse: false, offset: 514, final: true, value: longWrite.subarray(514).toString('base64') })).ok, true);
  const ruleNotify = await client.notification({ serviceUuid: full('FFF0'), characteristicUuid: FFF1 });
  assert.equal(ruleNotify.value, b64([7]));
  assert.equal((await client.request('read', { connectionId: 'link', serviceUuid: full('FFF0'), characteristicUuid: FFF3 })).value, b64([0xCD]));
  const overLimit = await client.request('write', { connectionId: 'link', serviceUuid: full('FFF0'), characteristicUuid: FFF2,
    withResponse: true, value: Buffer.alloc(1025, 1).toString('base64') });
  assert.equal(overLimit.error, 'Invalid value');
  assert.equal(overLimit.gattStatus, 0x0D);

  // Indicate-only flow control: the server emits the second indication only after indication.ack with the first ID.
  assert.equal((await client.request('subscribe', { connectionId: 'link', serviceUuid: full('180D'), characteristicUuid: HR, enabled: true })).ok, true);
  const first = await client.notification({ serviceUuid: full('180D'), characteristicUuid: HR });
  assert.equal(first.value, b64([0, 72]));
  assert.equal(first.ackRequired, true);
  assert.equal(first.notificationId, 'ind-1');
  await delay(320);
  assert.equal(client.inbox.filter((frame) => frame.event === 'notification' && frame.characteristicUuid === HR).length, 0);
  assert.equal((await client.request('indication.ack', { connectionId: 'link', serviceUuid: full('180D'), characteristicUuid: HR, notificationId: first.notificationId })).ok, true);
  const second = await client.notification({ serviceUuid: full('180D'), characteristicUuid: HR });
  assert.equal(second.value, b64([0, 72]));
  assert.notEqual(second.notificationId, first.notificationId);
  assert.equal((await client.request('indication.ack', { connectionId: 'link', serviceUuid: full('180D'), characteristicUuid: HR, notificationId: second.notificationId })).ok, true);
});

function gattStatusProfile() {
  return {
    schemaVersion: 3,
    id: 'test.ws-gatt-status',
    name: 'WS GATT Status',
    peripheral: { deviceId: '7e44c0f0-6666-4a2a-8a4b-666666666666', address: '02:00:00:00:00:7C', name: 'WS-GATT-Status' },
    gatt: { services: [{ uuid: 'FFF0', characteristics: [
      { uuid: 'FFF1', properties: ['read', 'write'], value: '01' },
      { uuid: 'FFF2', properties: ['read'], value: '02' },
      { uuid: 'FFF3', properties: ['write'], value: '' },
    ] }] },
  };
}

test('generic device WS: standard GATT failures carry gattStatus while success results keep the legacy shape', async (context) => {
  const profile = gattStatusProfile();
  const client = await open(context, { device: profile });
  const connected = await client.request('connect', { connectionId: 'link', deviceId: profile.peripheral.deviceId });
  assert.equal(connected.ok, true);
  assert.equal('gattStatus' in connected, false);
  assert.deepEqual(Object.keys(connected).sort(), ['id', 'kind', 'maxWriteLength', 'mtu', 'ok', 'v']);

  const base = { connectionId: 'link', serviceUuid: UART_SERVICE };
  const readOk = await client.request('read', { ...base, characteristicUuid: UART_CHAR });
  assert.equal(readOk.value, hex('01'));
  assert.equal('gattStatus' in readOk, false);
  assert.deepEqual(Object.keys(readOk).sort(), ['id', 'kind', 'ok', 'v', 'value']);

  const unreadable = await client.request('read', { ...base, characteristicUuid: full('FFF3') });
  assert.equal(unreadable.ok, false);
  assert.equal(unreadable.error, 'Characteristic is not readable');
  assert.equal(unreadable.gattStatus, 0x02);
  assert.deepEqual(Object.keys(unreadable).sort(), ['error', 'gattStatus', 'id', 'kind', 'ok', 'v']);

  const unknown = await client.request('read', { ...base, characteristicUuid: full('FFFF') });
  assert.equal(unknown.error, 'Unknown characteristic');
  assert.equal(unknown.gattStatus, 0x0A);

  const notWritable = await client.request('write', { ...base, characteristicUuid: full('FFF2'), withResponse: true, value: hex('01') });
  assert.equal(notWritable.ok, false);
  assert.equal(notWritable.error, 'Unsupported write type');
  assert.equal(notWritable.gattStatus, 0x03);

  const notSubscribable = await client.request('subscribe', { ...base, characteristicUuid: full('FFF3'), enabled: true });
  assert.equal(notSubscribable.ok, false);
  assert.equal(notSubscribable.error, 'Characteristic does not support notifications');
  assert.equal(notSubscribable.gattStatus, 0x03);

  const malformed = await client.request('write', { ...base, characteristicUuid: UART_CHAR, withResponse: true, value: '%%%' });
  assert.equal(malformed.error, 'Invalid value');
  assert.equal(malformed.gattStatus, 0x0D);

  const writeOk = await client.request('write', { ...base, characteristicUuid: UART_CHAR, withResponse: true, value: hex('01') });
  assert.deepEqual(writeOk, { v: 1, kind: 'result', id: writeOk.id, ok: true });
  assert.equal('gattStatus' in writeOk, false);

  assert.equal((await client.request('disconnect', { connectionId: 'link' })).ok, true);
  const notConnected = await client.request('read', { ...base, characteristicUuid: UART_CHAR });
  assert.equal(notConnected.error, 'Not connected');
  assert.equal('gattStatus' in notConnected, false);
});

function gattFaultProfile() {
  return {
    schemaVersion: 3,
    id: 'test.ws-gatt-faults',
    name: 'WS GATT Faults',
    peripheral: { deviceId: '7e44c0f0-7777-4a2a-8a4b-777777777777', address: '02:00:00:00:00:7D', name: 'WS-GATT-Faults' },
    gatt: { services: [{ uuid: 'FFF0', characteristics: [
      { uuid: 'FFF1', properties: ['read', 'write', 'notify'], value: '01',
        faults: { read: { status: 0x05, times: 1, message: 'Read fault injected' }, subscribe: { status: 0x0E, times: 1 } } },
      { uuid: 'FFF2', properties: ['write'], value: '' },
      { uuid: 'FFF3', properties: ['read', 'write'], value: '03', faults: { write: { status: 0x0C, times: 1 } } },
      { uuid: 'FFF4', properties: ['read'], value: '04', descriptors: [
        { uuid: '2901', value: { text: 'Faulty' }, readable: true, writable: true },
        { uuid: '2999', value: { bytes: [0] }, readable: false, writable: false },
      ], faults: { descriptorRead: { status: 0x05, times: 1 }, descriptorWrite: { status: 0x0C, times: 1 } } },
    ] }] },
    behavior: { streams: [], rules: [
      { name: 'reject FF', characteristic: 'FFF0/FFF2', match: { type: 'hex', value: 'FF' },
        fail: { status: 0x03, message: 'Write rejected by rule' } },
    ] },
  };
}

test('generic device WS: characteristic faults and write-rule fail surface GattError status before replies', async (context) => {
  const profile = gattFaultProfile();
  const client = await open(context, { device: profile });
  assert.equal((await client.request('connect', { connectionId: 'link', deviceId: profile.peripheral.deviceId })).ok, true);
  const base = { connectionId: 'link', serviceUuid: UART_SERVICE };

  // A one-shot read fault keeps its message and status; the following read succeeds.
  const readFault = await client.request('read', { ...base, characteristicUuid: UART_CHAR });
  assert.equal(readFault.ok, false);
  assert.equal(readFault.error, 'Read fault injected');
  assert.equal(readFault.gattStatus, 0x05);
  const readAfter = await client.request('read', { ...base, characteristicUuid: UART_CHAR });
  assert.equal(readAfter.ok, true);
  assert.equal(readAfter.value, hex('01'));
  assert.equal('gattStatus' in readAfter, false);

  // A one-shot subscribe fault uses the default 'GATT error 0xNN' text, then subscribe succeeds.
  const subscribeFault = await client.request('subscribe', { ...base, characteristicUuid: UART_CHAR, enabled: true });
  assert.equal(subscribeFault.ok, false);
  assert.equal(subscribeFault.error, 'GATT error 0x0E');
  assert.equal(subscribeFault.gattStatus, 0x0E);
  assert.equal((await client.request('subscribe', { ...base, characteristicUuid: UART_CHAR, enabled: true })).ok, true);

  // A write rule with fail throws from checkWrite before the write acknowledgement.
  const malformedBeforeRule = await client.request('write', { ...base, characteristicUuid: full('FFF2'),
    withResponse: true, value: '%%%' });
  assert.equal(malformedBeforeRule.error, 'Invalid value');
  assert.equal(malformedBeforeRule.gattStatus, 0x0D);
  const rejected = await client.request('write', { ...base, characteristicUuid: full('FFF2'), withResponse: true, value: hex('FF') });
  assert.equal(rejected.ok, false);
  assert.equal(rejected.error, 'Write rejected by rule');
  assert.equal(rejected.gattStatus, 0x03);
  assert.equal((await client.request('write', { ...base, characteristicUuid: full('FFF2'), withResponse: true, value: hex('01') })).ok, true);

  // A one-shot characteristic write fault is raised by prepareWrite, then the write succeeds.
  const writeFault = await client.request('write', { ...base, characteristicUuid: full('FFF3'), withResponse: true, value: hex('03') });
  assert.equal(writeFault.ok, false);
  assert.equal(writeFault.error, 'GATT error 0x0C');
  assert.equal(writeFault.gattStatus, 0x0C);
  assert.equal((await client.request('write', { ...base, characteristicUuid: full('FFF3'), withResponse: true, value: hex('03') })).ok, true);

  // Descriptor faults use the characteristic-level fault counters.
  const descriptorBase = { ...base, characteristicUuid: full('FFF4') };
  const descriptorReadFault = await client.request('descriptor.read', { ...descriptorBase, descriptorUuid: full('2901') });
  assert.equal(descriptorReadFault.ok, false);
  assert.equal(descriptorReadFault.error, 'GATT error 0x05');
  assert.equal(descriptorReadFault.gattStatus, 0x05);
  const description = await client.request('descriptor.read', { ...descriptorBase, descriptorUuid: full('2901') });
  assert.equal(description.ok, true);
  assert.equal(Buffer.from(description.value, 'base64').toString('utf8'), 'Faulty');
  assert.equal('gattStatus' in description, false);

  const descriptorWriteFault = await client.request('descriptor.write', { ...descriptorBase, descriptorUuid: full('2901'), value: b64('Changed') });
  assert.equal(descriptorWriteFault.ok, false);
  assert.equal(descriptorWriteFault.error, 'GATT error 0x0C');
  assert.equal(descriptorWriteFault.gattStatus, 0x0C);
  assert.equal((await client.request('descriptor.write', { ...descriptorBase, descriptorUuid: full('2901'), value: b64('Changed') })).ok, true);

  const unknownDescriptor = await client.request('descriptor.read', { ...descriptorBase, descriptorUuid: full('2998') });
  assert.equal(unknownDescriptor.error, 'Unknown descriptor');
  assert.equal(unknownDescriptor.gattStatus, 0x0A);
  const unreadableDescriptor = await client.request('descriptor.read', { ...descriptorBase, descriptorUuid: full('2999') });
  assert.equal(unreadableDescriptor.error, 'Descriptor is not readable');
  assert.equal(unreadableDescriptor.gattStatus, 0x02);
  const unwritableDescriptor = await client.request('descriptor.write', { ...descriptorBase, descriptorUuid: full('2999'), value: b64('x') });
  assert.equal(unwritableDescriptor.error, 'Descriptor is not writable');
  assert.equal(unwritableDescriptor.gattStatus, 0x03);
});

test('generic device WS: connect catch forwards error.gattStatus and ignores out-of-range statuses', async (context) => {
  const profile = {
    schemaVersion: 3,
    id: 'test.ws-connect-gatt-error',
    name: 'WS Connect GATT Error',
    peripheral: { deviceId: '7e44c0f0-8888-4a2a-8a4b-888888888888', address: '02:00:00:00:00:7E', name: 'WS-Connect-Error' },
    gatt: { services: [{ uuid: 'FFF0', characteristics: [{ uuid: 'FFF1', properties: ['read', 'notify'], value: '01' }] }] },
    behavior: { streams: [{ id: 'boot', characteristic: 'FFF0/FFF1', everyMs: 1000, delayMs: 0, start: 'connect', value: { bytes: [1] } }] },
  };
  // The injectable scheduler is the only hook invoked synchronously from driver.connect
  // (connect-time streams), so it lets us exercise the connect catch branch itself.
  let calls = 0;
  const scheduler = {
    after() {
      calls++;
      if (calls === 1) throw Object.assign(new Error('connect gatt failure'), { gattStatus: 0x05 });
      if (calls === 2) throw Object.assign(new Error('connect invalid status'), { gattStatus: 256 });
      return calls;
    },
    cancel() { return false; },
    close() {},
    now: () => 0,
  };
  const client = await open(context, { device: profile, scheduler });
  const gattFailure = await client.request('connect', { connectionId: 'link', deviceId: profile.peripheral.deviceId });
  assert.equal(gattFailure.ok, false);
  assert.equal(gattFailure.error, 'connect gatt failure');
  assert.equal(gattFailure.gattStatus, 0x05);
  const plainFailure = await client.request('connect', { connectionId: 'link', deviceId: profile.peripheral.deviceId });
  assert.equal(plainFailure.ok, false);
  assert.equal(plainFailure.error, 'connect invalid status');
  assert.equal('gattStatus' in plainFailure, false);
  const connected = await client.request('connect', { connectionId: 'link', deviceId: profile.peripheral.deviceId });
  assert.equal(connected.ok, true);
  assert.equal('gattStatus' in connected, false);
});

function p1ScanProfile() {
  return {
    schemaVersion: 3,
    id: 'test.ws-p1-scan',
    name: 'WS P1 Scan',
    peripheral: {
      deviceId: '7e44c0f0-9999-4a2a-8a4b-999999999999',
      address: '02:00:00:00:00:7F',
      name: 'WS-P1-Scan',
      rssi: -45,
      manufacturerData: '3412A1B2',
      serviceData: [{ uuid: '180F', hex: '56' }, { uuid: 'FFF0', hex: '01' }],
      txPower: -4,
      appearance: 0x0340,
    },
    gatt: { services: [{ uuid: 'FFF0', characteristics: [{ uuid: 'FFF1', properties: ['read', 'notify'], value: '01' }] }] },
  };
}

test('generic device WS: extended scan filters are ANDed and keep serviceUuids any-of semantics', async (context) => {
  const client = await open(context, { device: p1ScanProfile() });
  const expectHit = async (scanId, fields) => {
    assert.equal((await client.request('scan.start', { scanId, ...fields })).ok, true);
    const advert = await client.event('scan.result', { scanId });
    assert.equal(advert.name, 'WS-P1-Scan');
    assert.equal(advert.manufacturerData, '3412A1B2');
    assert.equal((await client.request('scan.stop', { scanId })).ok, true);
  };
  const expectMiss = async (scanId, fields) => {
    assert.equal((await client.request('scan.start', { scanId, ...fields })).ok, true);
    await assert.rejects(client.event('scan.result', { scanId }, 150), /Timed out waiting for event scan.result/);
    assert.equal((await client.request('scan.stop', { scanId })).ok, true);
  };

  await expectHit('all', {});
  await expectHit('service-any', { serviceUuids: ['FFFF', 'FFF0'] });
  await expectMiss('service-miss', { serviceUuids: ['FFFF'] });
  await expectHit('name', { namePrefix: 'WS-P1' });
  await expectMiss('name-miss', { namePrefix: 'Other' });
  await expectHit('manufacturer-prefix', { manufacturerData: '3412' });
  await expectHit('manufacturer-exact', { manufacturerData: '3412A1B2' });
  await expectHit('manufacturer-loose', { manufacturerData: '34 12 a1 b2' });
  await expectMiss('manufacturer-miss', { manufacturerData: '3412A1B3' });
  await expectHit('service-data', { serviceData: [{ uuid: '180F', hex: '56' }] });
  await expectHit('service-data-all', { serviceData: [{ uuid: '180F', hex: '56' }, { uuid: 'FFF0', hex: '01' }] });
  await expectMiss('service-data-miss', { serviceData: [{ uuid: '180F', hex: '57' }] });
  await expectHit('combined', { serviceUuids: ['FFF0'], namePrefix: 'WS-P1', manufacturerData: '3412',
    serviceData: [{ uuid: '180F', hex: '56' }] });
  await expectMiss('combined-miss', { serviceUuids: ['FFF0'], namePrefix: 'WS-P1', manufacturerData: '9999' });

  // Malformed filter shapes are rejected before scan state is touched.
  for (const fields of [{ namePrefix: 42 }, { namePrefix: '' }, { manufacturerData: 'XYZ' },
    { serviceData: [{ uuid: '180F' }] }, { serviceData: 'not-an-array' }, { emitStopped: 'yes' },
    { serviceUuids: 'FFF0' }]) {
    const bad = await client.request('scan.start', { scanId: 'bad', ...fields });
    assert.equal(bad.ok, false);
    assert.equal(bad.error, 'Invalid scan');
    assert.equal('gattStatus' in bad, false);
  }
  assert.equal(client.server.sessions()[0].scanning, false);
  assert.equal(client.inbox.filter((frame) => frame.event === 'scan.result').length, 0);
  await expectHit('after-invalid', { namePrefix: 'WS-P1' });
});

test('generic device WS: scan.stopped is opt-in and only sent for the matching scanId after the stop reply', async (context) => {
  const client = await open(context, { device: p1ScanProfile() });

  assert.equal((await client.request('scan.start', { scanId: 'quiet', namePrefix: 'WS-P1' })).ok, true);
  await client.event('scan.result', { scanId: 'quiet' });
  assert.equal((await client.request('scan.stop', { scanId: 'quiet' })).ok, true);
  await delay(60);
  assert.equal(client.log.filter((frame) => frame.event === 'scan.stopped').length, 0);
  assert.equal(client.server.sessions()[0].scanning, false);

  assert.equal((await client.request('scan.start', { scanId: 'opt', namePrefix: 'WS-P1', emitStopped: true })).ok, true);
  await client.event('scan.result', { scanId: 'opt' });
  const stopResult = await client.request('scan.stop', { scanId: 'opt' });
  assert.equal(stopResult.ok, true);
  const stopped = await client.event('scan.stopped', { scanId: 'opt' });
  assert.deepEqual(stopped, { v: 1, kind: 'event', event: 'scan.stopped', scanId: 'opt' });
  assert.ok(client.log.findIndex((frame) => frame.id === stopResult.id && frame.kind === 'result') <
    client.log.findIndex((frame) => frame.event === 'scan.stopped' && frame.scanId === 'opt'));
  assert.equal(client.server.sessions()[0].scanning, false);

  // A mismatched scanId neither stops the scan nor emits; the matching stop does.
  assert.equal((await client.request('scan.start', { scanId: 'target', namePrefix: 'no-name-match', emitStopped: true })).ok, true);
  assert.equal((await client.request('scan.stop', { scanId: 'other' })).ok, true);
  await delay(60);
  assert.equal(client.log.filter((frame) => frame.event === 'scan.stopped' && frame.scanId === 'target').length, 0);
  assert.equal(client.server.sessions()[0].scanning, true);
  assert.equal((await client.request('scan.stop', { scanId: 'target' })).ok, true);
  await client.event('scan.stopped', { scanId: 'target' });
  assert.equal((await client.request('scan.stop', { scanId: 'target' })).ok, true);
  await delay(60);
  assert.equal(client.log.filter((frame) => frame.event === 'scan.stopped' && frame.scanId === 'target').length, 1);

  // A new scan.start without emitStopped clears the previous opt-in.
  assert.equal((await client.request('scan.start', { scanId: 'again', namePrefix: 'no-name-match', emitStopped: false })).ok, true);
  assert.equal((await client.request('scan.stop', { scanId: 'again' })).ok, true);
  await delay(60);
  assert.equal(client.log.filter((frame) => frame.event === 'scan.stopped' && frame.scanId === 'again').length, 0);
});

function p1WriteProfile() {
  return {
    schemaVersion: 3,
    id: 'test.ws-p1-fragmented-write',
    name: 'WS P1 Fragmented Write',
    peripheral: { deviceId: '7e44c0f0-aaaa-4a2a-8a4b-aaaaaaaaaaaa', address: '02:00:00:00:00:80',
      name: 'WS-P1-Write', chunkSize: 20 },
    options: { mtu: 23, maxWriteLength: 128 },
    gatt: { services: [{ uuid: 'FFF0', characteristics: [
      { uuid: 'FFF1', properties: ['read', 'notify'], value: '00' },
      { uuid: 'FFF2', properties: ['write'], value: '' },
      { uuid: 'FFF3', properties: ['read', 'write'], value: '' },
    ] }] },
    state: { marker: 0 },
    behavior: { rules: [
      { name: 'reject forbidden', characteristic: 'FFF0/FFF2', match: { type: 'hex', value: 'DE AD BE EF' },
        fail: { status: 0x03, message: 'Rejected complete payload' } },
      { name: 'four byte marker', characteristic: 'FFF0/FFF2', match: { type: 'hex', value: 'AA BB CC DD' },
        set: { marker: { u8: 'payload', offset: 3 } },
        notify: [{ characteristic: 'FFF0/FFF1', value: { bytes: [{ u8: 'state.marker' }] } }] },
    ] },
  };
}

test('generic device WS: fragmented writes pass offset/final through and rules see the merged payload on final', async (context) => {
  const profile = p1WriteProfile();
  const client = await open(context, { device: profile });
  const connected = await client.request('connect', { connectionId: 'link', deviceId: profile.peripheral.deviceId });
  assert.equal(connected.ok, true);
  assert.equal(connected.mtu, 23);
  assert.equal(connected.maxWriteLength, 128);
  assert.equal((await client.request('subscribe', { connectionId: 'link', serviceUuid: UART_SERVICE,
    characteristicUuid: UART_CHAR, enabled: true })).ok, true);
  const fff2 = { connectionId: 'link', serviceUuid: UART_SERVICE, characteristicUuid: full('FFF2') };
  const fff3 = { connectionId: 'link', serviceUuid: UART_SERVICE, characteristicUuid: full('FFF3') };

  // Two fragments accumulate in the runtime pending buffer; the value only changes on final.
  assert.equal((await client.request('write', { ...fff3, withResponse: true, offset: 0, final: false,
    value: hex('01 02 03') })).ok, true);
  assert.equal((await client.request('read', fff3)).value, '');
  assert.equal((await client.request('write', { ...fff3, withResponse: true, offset: 3, final: true,
    value: hex('04 05') })).ok, true);
  assert.equal((await client.request('read', fff3)).value, hex('01 02 03 04 05'));

  // Rules only run for the merged final payload: no notification before the final chunk.
  assert.equal((await client.request('write', { ...fff2, withResponse: true, offset: 0, final: false,
    value: hex('AA BB') })).ok, true);
  await client.silence(60);
  assert.equal(client.server.deviceState().marker, 0);
  assert.equal((await client.request('write', { ...fff2, withResponse: true, offset: 2, final: true,
    value: hex('CC DD') })).ok, true);
  const note = await client.notification({ characteristicUuid: UART_CHAR });
  assert.equal(note.value, hex('DD'));
  assert.equal(client.server.deviceState().marker, 0xDD);

  // A wrong offset fails with ATT 0x07 and clears the pending buffer.
  assert.equal((await client.request('write', { ...fff3, withResponse: true, offset: 0, final: false,
    value: hex('01 02') })).ok, true);
  const badOffset = await client.request('write', { ...fff3, withResponse: true, offset: 1, final: true, value: hex('03') });
  assert.equal(badOffset.ok, false);
  assert.equal(badOffset.error, 'Invalid offset');
  assert.equal(badOffset.gattStatus, 0x07);
  assert.equal((await client.request('write', { ...fff3, withResponse: true, offset: 0, final: true,
    value: hex('09') })).ok, true);
  assert.equal((await client.request('read', fff3)).value, hex('09'));

  // mtu 23 -> chunkLimit 20: a 21-byte single chunk is rejected with 0x0D.
  const tooBig = await client.request('write', { ...fff3, withResponse: true, offset: 0, final: true,
    value: Buffer.alloc(21, 1).toString('base64') });
  assert.equal(tooBig.ok, false);
  assert.equal(tooBig.error, 'Value exceeds MTU payload (20 bytes)');
  assert.equal(tooBig.gattStatus, 0x0D);

  // Omitting offset/final still means a complete single-block write (old behaviour).
  assert.equal((await client.request('write', { ...fff3, withResponse: true, value: hex('AA BB') })).ok, true);
  assert.equal((await client.request('read', fff3)).value, hex('AA BB'));

  // A fail rule is evaluated against the merged payload only at final.
  assert.equal((await client.request('write', { ...fff2, withResponse: true, offset: 0, final: false,
    value: hex('DE AD') })).ok, true);
  const rejected = await client.request('write', { ...fff2, withResponse: true, offset: 2, final: true,
    value: hex('BE EF') });
  assert.equal(rejected.ok, false);
  assert.equal(rejected.error, 'Rejected complete payload');
  assert.equal(rejected.gattStatus, 0x03);
  assert.equal(client.server.deviceState().marker, 0xDD);
});
