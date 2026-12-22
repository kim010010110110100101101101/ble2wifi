import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { WebSocket } from 'ws';
import { device, startSimulator } from './server.mjs';

const full = (short) => `0000${short.toLowerCase()}-0000-1000-8000-00805f9b34fb`;
const UART_SERVICE = full('FFF0');
const UART_CHAR = full('FFF1');
const SECOND_CHAR = full('FFF2');
const ALPHA_ID = '7e44c0f0-aaaa-4a2a-8a4b-aaaaaaaaaaaa';
const BETA_ID = '7e44c0f0-bbbb-4a2a-8a4b-bbbbbbbbbbbb';
const ALPHA_ADDRESS = '02:00:00:00:00:A1';
const BETA_ADDRESS = '02:00:00:00:00:B2';
const WAIT = 2500;

const hex = (value) => Buffer.from(value.replace(/\s+/g, ''), 'hex').toString('base64');

function alphaProfile() {
  return {
    schemaVersion: 3,
    id: 'test.multi.alpha',
    name: 'Multi Alpha',
    peripheral: { deviceId: ALPHA_ID, address: ALPHA_ADDRESS, name: 'Multi-Alpha', rssi: -40,
      manufacturerData: 'A1B2', serviceData: [{ uuid: '180F', hex: '11' }] },
    gatt: { services: [{ uuid: 'FFF0', characteristics: [
      { uuid: 'FFF1', properties: ['read', 'write', 'notify'], value: '0A' },
      { uuid: 'FFF2', properties: ['read'], value: 'AA' },
    ] }] },
    state: { counter: 1, owner: 'alpha' },
    behavior: { rules: [
      { name: 'alpha write', characteristic: 'FFF0/FFF1', match: { type: 'any' },
        set: { counter: { u8: 'payload', offset: 0 } },
        notify: [{ characteristic: 'FFF0/FFF1', value: { bytes: [{ u8: 'state.counter' }] } }] },
    ] },
  };
}

function betaProfile() {
  return {
    schemaVersion: 3,
    id: 'test.multi.beta',
    name: 'Multi Beta',
    peripheral: { deviceId: BETA_ID, address: BETA_ADDRESS, name: 'Multi-Beta', rssi: -50,
      manufacturerData: 'B1C2', serviceData: [{ uuid: '180F', hex: '22' }] },
    gatt: { services: [{ uuid: 'FFF0', characteristics: [
      { uuid: 'FFF1', properties: ['read', 'write', 'notify'], value: '0B' },
      { uuid: 'FFF2', properties: ['read'], value: 'BB' },
    ] }] },
    state: { counter: 2, owner: 'beta' },
    behavior: { rules: [
      { name: 'beta write', characteristic: 'FFF0/FFF1', match: { type: 'any' },
        set: { counter: { u8: 'payload', offset: 0 } },
        notify: [{ characteristic: 'FFF0/FFF1', value: { bytes: [{ u8: 'state.counter' }] } }] },
    ] },
  };
}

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
    event(name, match = {}, timeout = WAIT) {
      const entries = Object.entries(match);
      return next((frame) => frame.kind === 'event' && frame.event === name &&
        entries.every(([key, value]) => frame[key] === value), timeout, `event ${name}`);
    },
    notification(match = {}, timeout = WAIT) {
      const entries = Object.entries(match);
      return next((frame) => frame.kind === 'event' && frame.event === 'notification' &&
        entries.every(([key, value]) => frame[key] === value), timeout, `notification ${JSON.stringify(match)}`);
    },
  };
  return client;
}

async function open(context, options) {
  const server = await listen(context, options);
  return attach(context, server);
}

const readFields = (connectionId, characteristicUuid = UART_CHAR) => ({
  connectionId, serviceUuid: UART_SERVICE, characteristicUuid,
});

test('multi-device option validation and single-device / legacy compatibility', async (context) => {
  assert.throws(() => startSimulator({ devices: [] }), /devices must be a non-empty array/);
  assert.throws(() => startSimulator({ devices: 'not-an-array' }), /devices must be a non-empty array/);
  assert.throws(() => startSimulator({ devices: [alphaProfile()], device: alphaProfile() }), /cannot be combined/);
  assert.throws(() => startSimulator({ devices: [alphaProfile()], project: {} }), /cannot be combined/);
  assert.throws(() => startSimulator({ devices: [alphaProfile(), alphaProfile()] }), /Duplicate/);
  const sameAddress = betaProfile();
  sameAddress.peripheral.address = ALPHA_ADDRESS;
  assert.throws(() => startSimulator({ devices: [alphaProfile(), sameAddress] }), /Duplicate/);

  // Old single-device option: same state API (deviceId optional), links gain deviceId.
  const single = await open(context, { device: alphaProfile() });
  assert.equal((await single.request('scan.start', { scanId: 'one' })).ok, true);
  assert.equal((await single.event('scan.result', { scanId: 'one' })).deviceId, ALPHA_ID);
  assert.equal((await single.request('connect', { connectionId: 'link', deviceId: ALPHA_ID })).ok, true);
  assert.equal(single.server.sessions()[0].links[0].deviceId, ALPHA_ID);
  assert.deepEqual(single.server.deviceStates(), { [ALPHA_ID]: { counter: 1, owner: 'alpha' } });
  assert.deepEqual(single.server.deviceState(), { counter: 1, owner: 'alpha' });
  assert.deepEqual(single.server.setState({ counter: 5 }), { counter: 5, owner: 'alpha' });
  assert.deepEqual(single.server.deviceState(ALPHA_ID), { counter: 5, owner: 'alpha' });
  assert.throws(() => single.server.deviceState('unknown'), /Unknown device/);
  assert.throws(() => single.server.setState({ counter: 6 }, 'unknown'), /Unknown device/);

  // Legacy echo: deviceState(s) stay null, the old link shape is unchanged.
  const echo = await open(context, {});
  assert.equal(echo.server.deviceStates(), null);
  assert.equal(echo.server.deviceState(), null);
  assert.throws(() => echo.server.setState({ x: 1 }), /Unsupported operation/);
  assert.equal((await echo.request('connect', { connectionId: 'link', deviceId: device.deviceId })).ok, true);
  assert.equal('deviceId' in echo.server.sessions()[0].links[0], false);

  // The devices array is always the multi-device API: even a single entry requires deviceId.
  const one = await open(context, { devices: [alphaProfile()] });
  assert.throws(() => one.server.deviceState(), /deviceId/);
  assert.throws(() => one.server.setState({ counter: 3 }), /deviceId/);
  assert.deepEqual(one.server.deviceState(ALPHA_ID), { counter: 1, owner: 'alpha' });
  assert.deepEqual(one.server.setState({ counter: 3 }, ALPHA_ID), { counter: 3, owner: 'alpha' });
  assert.deepEqual(one.server.deviceStates(), { [ALPHA_ID]: { counter: 3, owner: 'alpha' } });
  assert.doesNotThrow(() => one.server.setEcho(false));
});

test('multi-device WS: scan.start emits one scan.result per matching device and filters per device', async (context) => {
  const client = await open(context, { devices: [alphaProfile(), betaProfile()] });
  const scan = async (scanId, fields, expected) => {
    assert.equal((await client.request('scan.start', { scanId, ...fields })).ok, true);
    const hits = [];
    for (let index = 0; index < expected; index++) {
      hits.push(await client.event('scan.result', { scanId }));
    }
    await assert.rejects(client.event('scan.result', { scanId }, 120), /Timed out waiting for/);
    assert.equal((await client.request('scan.stop', { scanId })).ok, true);
    return hits.map((frame) => frame.deviceId);
  };

  assert.deepEqual(await scan('all', {}, 2), [ALPHA_ID, BETA_ID]);
  assert.deepEqual(await scan('alpha', { namePrefix: 'Multi-A' }, 1), [ALPHA_ID]);
  assert.deepEqual(await scan('beta', { manufacturerData: 'B1' }, 1), [BETA_ID]);
  assert.deepEqual(await scan('service-data', { serviceData: [{ uuid: '180F', hex: '11' }] }, 1), [ALPHA_ID]);
  assert.deepEqual(await scan('combined', { namePrefix: 'Multi', manufacturerData: 'B1C2' }, 1), [BETA_ID]);
  assert.deepEqual(await scan('combined-miss', { namePrefix: 'Multi-A', manufacturerData: 'B1C2' }, 0), []);
  assert.deepEqual(await scan('service-any', { serviceUuids: ['FFFF', UART_SERVICE] }, 2), [ALPHA_ID, BETA_ID]);
  assert.deepEqual(await scan('service-miss', { serviceUuids: [full('FFFF')] }, 0), []);

  const bad = await client.request('scan.start', { scanId: 'bad', namePrefix: 42 });
  assert.equal(bad.ok, false);
  assert.equal(bad.error, 'Invalid scan');
  assert.equal('gattStatus' in bad, false);
  assert.equal(client.server.sessions()[0].scanning, false);
  assert.equal(client.inbox.filter((frame) => frame.event === 'scan.result').length, 0);
  assert.deepEqual(await scan('after-bad', { namePrefix: 'Multi' }, 2), [ALPHA_ID, BETA_ID]);
});

test('multi-device WS: connect routes by deviceId or address and read/write/state stay isolated', async (context) => {
  const client = await open(context, { devices: [alphaProfile(), betaProfile()] });
  assert.equal((await client.request('connect', { connectionId: 'a', deviceId: ALPHA_ID })).ok, true);
  assert.equal((await client.request('connect', { connectionId: 'b', address: BETA_ADDRESS })).ok, true);
  assert.equal((await client.request('connect', { connectionId: 'c', deviceId: 'unknown-device' })).error, 'Unknown device');

  const links = client.server.sessions()[0].links;
  assert.deepEqual(links.map(({ id, deviceId }) => [id, deviceId]), [['a', ALPHA_ID], ['b', BETA_ID]]);
  assert.equal((await client.request('discover', { connectionId: 'a' })).services[0].uuid, UART_SERVICE);
  assert.equal((await client.request('read', readFields('a'))).value, hex('0A'));
  assert.equal((await client.request('read', readFields('b'))).value, hex('0B'));
  assert.equal((await client.request('read', readFields('a', SECOND_CHAR))).value, hex('AA'));
  assert.equal((await client.request('read', readFields('b', SECOND_CHAR))).value, hex('BB'));
  assert.deepEqual(client.server.deviceStates(), {
    [ALPHA_ID]: { counter: 1, owner: 'alpha' },
    [BETA_ID]: { counter: 2, owner: 'beta' },
  });

  // A rule write to alpha only changes alpha's state and notifies alpha's link.
  assert.equal((await client.request('subscribe', { ...readFields('a'), enabled: true })).ok, true);
  assert.equal((await client.request('write', { ...readFields('a'), withResponse: true, value: hex('2A') })).ok, true);
  assert.equal((await client.notification({ connectionId: 'a' })).value, hex('2A'));
  assert.deepEqual(client.server.deviceState(ALPHA_ID), { counter: 42, owner: 'alpha' });
  assert.deepEqual(client.server.deviceState(BETA_ID), { counter: 2, owner: 'beta' });
  assert.equal((await client.request('write', { ...readFields('b'), withResponse: true, value: hex('03') })).ok, true);
  assert.equal(client.server.deviceState(BETA_ID).counter, 3);
  assert.equal(client.server.deviceState(ALPHA_ID).counter, 42);

  // Multi-device state APIs require deviceId; a known id touches only that device.
  assert.throws(() => client.server.deviceState(), /deviceId/);
  assert.throws(() => client.server.setState({ counter: 9 }), /deviceId/);
  assert.throws(() => client.server.deviceState('missing'), /Unknown device/);
  assert.throws(() => client.server.setState({ counter: 9 }, 'missing'), /Unknown device/);
  assert.deepEqual(client.server.setState({ counter: 7 }, ALPHA_ID), { counter: 7, owner: 'alpha' });
  assert.deepEqual(client.server.deviceState(ALPHA_ID), { counter: 7, owner: 'alpha' });
  assert.deepEqual(client.server.deviceState(BETA_ID), { counter: 3, owner: 'beta' });

  // Disconnecting alpha leaves beta connected and alpha state intact; reconnect works.
  assert.equal((await client.request('disconnect', { connectionId: 'a' })).ok, true);
  assert.equal((await client.request('read', readFields('a'))).error, 'Not connected');
  assert.equal((await client.request('read', readFields('b'))).value, hex('03'));
  assert.deepEqual(client.server.sessions()[0].links.map(({ id }) => id), ['b']);
  assert.equal(client.server.deviceState(ALPHA_ID).counter, 7);
  assert.equal((await client.request('connect', { connectionId: 'a', deviceId: ALPHA_ID })).ok, true);
  assert.equal((await client.request('read', readFields('a'))).value, hex('2A'));
  assert.equal(client.server.sessions()[0].links.find(({ id }) => id === 'a').deviceId, ALPHA_ID);
});

test('multi-device WS: colliding per-driver link tokens stay isolated across sessions for notifications', async (context) => {
  const server = await listen(context, { devices: [alphaProfile(), betaProfile()] });
  const alphaClient = await attach(context, server);
  const betaClient = await attach(context, server);
  assert.equal((await alphaClient.request('connect', { connectionId: 'link', deviceId: ALPHA_ID })).ok, true);
  assert.equal((await betaClient.request('connect', { connectionId: 'link', deviceId: BETA_ID })).ok, true);

  const sessions = server.sessions();
  assert.equal(sessions.length, 2);
  const alphaSession = sessions.find((session) => session.links.some((link) => link.deviceId === ALPHA_ID));
  const betaSession = sessions.find((session) => session.links.some((link) => link.deviceId === BETA_ID));
  assert.ok(alphaSession && betaSession);
  assert.equal((await alphaClient.request('subscribe', { ...readFields('link'), enabled: true })).ok, true);
  assert.equal((await betaClient.request('subscribe', { ...readFields('link'), enabled: true })).ok, true);

  // Both links use connectionId 'link' and (per runtime) the same local link token;
  // a write on alpha must only notify alpha's session.
  assert.equal((await alphaClient.request('write', { ...readFields('link'), withResponse: true, value: hex('2A') })).ok, true);
  const alphaNote = await alphaClient.notification({ connectionId: 'link' });
  assert.equal(alphaNote.value, hex('2A'));
  await delay(60);
  assert.equal(betaClient.inbox.filter((frame) => frame.event === 'notification').length, 0);

  assert.equal((await betaClient.request('write', { ...readFields('link'), withResponse: true, value: hex('03') })).ok, true);
  const betaNote = await betaClient.notification({ connectionId: 'link' });
  assert.equal(betaNote.value, hex('03'));
  await delay(60);
  assert.equal(alphaClient.inbox.filter((frame) => frame.event === 'notification').length, 0);
  assert.equal(server.deviceState(ALPHA_ID).counter, 42);
  assert.equal(server.deviceState(BETA_ID).counter, 3);

  // server.notify routes by the link's driver (same connectionId in both sessions).
  await server.notify(alphaSession.id, 'link', hex('7F'),
    { serviceUuid: UART_SERVICE, characteristicUuid: UART_CHAR });
  assert.equal((await alphaClient.notification({ connectionId: 'link' })).value, hex('7F'));
  await delay(60);
  assert.equal(betaClient.inbox.filter((frame) => frame.event === 'notification').length, 0);
  await server.notify(betaSession.id, 'link', hex('05'),
    { serviceUuid: UART_SERVICE, characteristicUuid: UART_CHAR });
  assert.equal((await betaClient.notification({ connectionId: 'link' })).value, hex('05'));
  await delay(60);
  assert.equal(alphaClient.inbox.filter((frame) => frame.event === 'notification').length, 0);

  // Disconnecting alpha's session link leaves beta usable; reconnecting alpha keeps its state.
  assert.equal((await alphaClient.request('disconnect', { connectionId: 'link' })).ok, true);
  assert.equal((await alphaClient.request('read', readFields('link'))).error, 'Not connected');
  assert.equal((await betaClient.request('read', readFields('link'))).value, hex('05'));
  assert.equal((await alphaClient.request('connect', { connectionId: 'link', deviceId: ALPHA_ID })).ok, true);
  assert.equal((await alphaClient.request('read', readFields('link'))).value, hex('7F'));
  assert.equal(server.deviceState(ALPHA_ID).counter, 42);
  assert.equal(server.sessions().find((session) => session.links.some((link) => link.deviceId === ALPHA_ID))
    .links[0].deviceId, ALPHA_ID);

  // server.disconnectLink routes via the link's driver as well (alpha only).
  server.disconnectLink(alphaSession.id, 'link');
  assert.equal((await alphaClient.event('disconnected', { connectionId: 'link' })).connectionId, 'link');
  assert.equal((await alphaClient.request('read', readFields('link'))).error, 'Not connected');
  assert.equal((await betaClient.request('read', readFields('link'))).ok, true);
  assert.equal(server.sessions().some((session) => session.links.some((link) => link.deviceId === ALPHA_ID)), false);
});

test('multi-device WS: close() cleans up every driver link exactly once', async (context) => {
  const closed = [];
  const server = startSimulator({ port: 0, devices: [alphaProfile(), betaProfile()],
    hooks: { onDisconnect: (event) => closed.push(event.linkToken) } });
  await once(server, 'listening');
  const client = await attach(context, server);
  assert.equal((await client.request('connect', { connectionId: 'a', deviceId: ALPHA_ID })).ok, true);
  assert.equal((await client.request('connect', { connectionId: 'b', deviceId: BETA_ID })).ok, true);
  await new Promise((resolve) => server.close(resolve));
  assert.equal(closed.length, 2);
  await delay(20);
  assert.equal(server.sessions().length, 0);
  assert.equal(server.deviceState(ALPHA_ID).counter, 1);
  assert.equal(server.deviceState(BETA_ID).counter, 2);
});
