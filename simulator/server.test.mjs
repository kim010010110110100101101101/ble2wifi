import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test } from 'node:test';
import { WebSocket } from 'ws';
import { compileMock } from './mock.mjs';
import { compileProject } from './project.mjs';
import { protocolPresets } from './protocol.mjs';
import { decorateLegacyActivity } from './packs/legacy-vci.mjs';
import { device, normalizeGattStatus, normalizeScanFilters, startSimulator } from './server.mjs';

async function client(context, options) {
  const server = startSimulator({ port: 0, ...options });
  await once(server, 'listening');
  const socket = new WebSocket(`ws://127.0.0.1:${server.address().port}/ble`);
  context.after(async () => {
    socket.terminate();
    await new Promise((resolve) => server.close(resolve));
  });
  await once(socket, 'open');
  const buffered = [];
  let next;
  socket.on('message', (message) => {
    buffered.push(JSON.parse(message.toString()));
    next?.();
  });
  let sequence = 0;
  async function receive() {
    if (!buffered.length) {
      await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('Missing protocol frame')), 1000);
        next = () => { clearTimeout(timer); resolve(); };
      });
      next = undefined;
    }
    return buffered.shift();
  }
  return {
    socket, receive, server,
    async request(op, fields) {
      const id = String(++sequence);
      socket.send(JSON.stringify({ v: 1, kind: 'request', id, op, ...fields }));
      const result = await receive();
      assert.equal(result.v, 1);
      assert.equal(result.kind, 'result');
      assert.equal(result.id, id);
      return result;
    },
  };
}

test('filter, discover, echo bytes, and disconnect', async (context) => {
  const bridge = await client(context);
  assert.equal((await bridge.request('scan.start', { scanId: 'no-match', serviceUuids: ['1234'] })).ok, true);
  assert.equal((await bridge.request('scan.stop', { scanId: 'no-match' })).ok, true);
  assert.equal((await bridge.request('scan.start', { scanId: 'match', serviceUuids: ['FFF0'] })).ok, true);
  assert.deepEqual(await bridge.receive(), { v: 1, kind: 'event', event: 'scan.result', scanId: 'match', ...device });
  assert.equal((await bridge.request('scan.stop', { scanId: 'match' })).ok, true);

  const connectionId = 'link';
  assert.equal((await bridge.request('connect', { connectionId, deviceId: device.deviceId })).ok, true);
  assert.equal((await bridge.request('connect', { connectionId: 'other', address: device.address })).ok, true);
  const discovery = await bridge.request('discover', { connectionId });
  const [service] = discovery.services;
  const [characteristic] = service.characteristics;
  const fields = { connectionId, serviceUuid: service.uuid, characteristicUuid: characteristic.uuid };
  const value = Buffer.from([0, 5, 127, 255]).toString('base64');
  assert.equal((await bridge.request('subscribe', { ...fields, enabled: true })).ok, true);
  assert.equal((await bridge.request('write', { ...fields, withResponse: true, value })).ok, true);
  assert.deepEqual(await bridge.receive(), { v: 1, kind: 'event', event: 'notification', ...fields, value });
  assert.equal((await bridge.request('read', fields)).value, value);
  assert.equal((await bridge.request('read', { ...fields, connectionId: 'other' })).value, '');
  assert.equal((await bridge.request('write', { ...fields, value: '%%%' })).ok, false);
  assert.equal((await bridge.request('subscribe', { ...fields, enabled: false })).ok, true);
  assert.equal((await bridge.request('write', { ...fields, value: '', withResponse: false })).ok, true);
  assert.equal((await bridge.request('disconnect', { connectionId })).ok, true);
  assert.equal((await bridge.request('read', fields)).ok, false);
});

test('rejects invalid protocol versions', async (context) => {
  const { socket } = await client(context);
  const closed = once(socket, 'close');
  socket.send(JSON.stringify({ v: 2, kind: 'request', id: '1', op: 'scan.start' }));
  const [code] = await closed;
  assert.equal(code, 1008);
});

test('upgrade rejects wrong path, browser origin, and missing or invalid Bearer token', async (context) => {
  const activity = [];
  const server = startSimulator({ port: 0, bearerToken: 'test-credential', onActivity: (record) => activity.push(record) });
  context.after(() => new Promise((resolve) => server.close(resolve)));
  await once(server, 'listening');
  const url = `ws://127.0.0.1:${server.address().port}`;
  const authorization = { headers: { Authorization: 'Bearer test-credential' } };
  for (const [path, options, status] of [
    ['/wrong?token=private-query', authorization, 404], ['/ble', { ...authorization, origin: 'https://example.test' }, 403],
    ['/ble', undefined, 401], ['/ble', { headers: { Authorization: 'Bearer invalid-value' } }, 401],
  ]) {
    const socket = new WebSocket(url + path, options);
    const [error] = await once(socket, 'error');
    assert.match(error.message, new RegExp(`Unexpected server response: ${status}`));
  }
  const socket = new WebSocket(`${url}/ble`, authorization);
  await once(socket, 'open');
  assert.equal(server.sessions().length, 1);
  assert.equal(activity.filter(({ action }) => action === 'tcp.open').length, 5);
  const rejected = activity.filter(({ action }) => action === 'ws.rejected').map(({ frame }) => frame);
  assert.deepEqual(rejected.map(({ status, authorizationPresent }) => [status, authorizationPresent]),
    [[404, true], [403, true], [401, false], [401, true]]);
  assert.deepEqual(rejected.slice(2).map(({ reason }) => reason),
    ['Missing or invalid Bearer token', 'Missing or invalid Bearer token']);
  assert.doesNotMatch(JSON.stringify(activity), /test-credential|invalid-value|private-query/);
  socket.close();
  await once(socket, 'close');
});
function compiledProject(project = {}) {
  const settings = compileProject({ protocol: protocolPresets().raw, project: { writeProperties: 12, ...project } });
  const mock = compileMock(JSON.stringify({ groups: [{ name: 'Rules', matchType: 'hex', responseTypes: ['hex'],
    rules: [{ name: 'ping', request: '01', responses: ['10 20'] }] }] }), {
    maxPayloadBytes: settings.codec.requestBodyLimit, maxResponsePayloadBytes: settings.codec.responseBodyLimit,
    allowEmpty: settings.codec.framed });
  return { ...settings, ...mock };
}

test('project driver keeps legacy scan, discover, write response ordering, read and session link info', async (context) => {
  const settings = compiledProject({ writeProperties: 8 });
  const activity = [];
  const bridge = await client(context, { project: settings, onActivity: (record) => activity.push(record) });
  assert.equal((await bridge.request('scan.start', { scanId: 'no-match', serviceUuids: ['1234'] })).ok, true);
  assert.equal((await bridge.request('scan.stop', { scanId: 'no-match' })).ok, true);
  assert.equal((await bridge.request('scan.start', { scanId: 'match', serviceUuids: ['FFF0'] })).ok, true);
  const advert = await bridge.receive();
  assert.equal(advert.event, 'scan.result');
  assert.equal(advert.name, 'BLE2WiFi Project');
  assert.deepEqual(advert.serviceUuids, [settings.project.serviceUuid]);
  assert.equal((await bridge.request('scan.stop', { scanId: 'match' })).ok, true);
  const connectionId = 'link';
  assert.equal((await bridge.request('connect', { connectionId, deviceId: advert.deviceId })).ok, true);
  const discovery = await bridge.request('discover', { connectionId });
  const [service] = discovery.services;
  assert.equal(service.uuid, settings.project.serviceUuid);
  const [notify, write] = service.characteristics;
  assert.equal(notify.properties, 18);
  assert.equal(write.properties, 8);
  const fields = { connectionId, serviceUuid: service.uuid, characteristicUuid: write.uuid };
  const notifyFields = { connectionId, serviceUuid: service.uuid, characteristicUuid: notify.uuid };
  const value = Buffer.from('01', 'hex').toString('base64');
  assert.equal((await bridge.request('subscribe', { ...notifyFields, enabled: true })).ok, true);
  assert.deepEqual(bridge.server.sessions()[0].links, [{ id: 'link', subscribed: true, value: '',
    subscriptions: [{ serviceUuid: service.uuid, characteristicUuid: notify.uuid }] }]);
  const started = activity.length;
  assert.equal((await bridge.request('write', { ...fields, withResponse: true, value })).ok, true);
  const notification = await bridge.receive();
  assert.equal(notification.event, 'notification');
  assert.equal(notification.value, Buffer.from('1020', 'hex').toString('base64'));
  const actions = activity.slice(started).map(({ action }) => action);
  assert.deepEqual(actions, ['write', 'write.result', 'protocol.request', 'mock.hit', 'protocol.response', 'notification']);
  assert.equal(activity.find(({ action }) => action === 'protocol.request').sessionId, bridge.server.sessions()[0].id);
  assert.equal((await bridge.request('read', notifyFields)).value, notification.value);
  assert.equal((await bridge.request('read', fields)).error, 'Unknown characteristic');
  assert.equal(bridge.server.sessions()[0].links[0].value, notification.value);
  assert.equal((await bridge.request('write', { ...fields, withResponse: false, value })).ok, false);
  assert.equal((await bridge.request('disconnect', { connectionId })).ok, true);
  assert.equal((await bridge.request('read', notifyFields)).error, 'Not connected');
  assert.equal(bridge.server.deviceState(), null);
  assert.throws(() => bridge.server.setState({ heartRate: 70 }), /Unsupported operation/);
});

test('legacy driver rejects extended GATT operations with a clear error', async (context) => {
  const bridge = await client(context);
  await bridge.request('connect', { connectionId: 'link', deviceId: device.deviceId });
  for (const op of ['pair', 'descriptor.read', 'descriptor.write', 'indication.ack', 'mtu.request']) {
    const result = await bridge.request(op, { connectionId: 'link' });
    assert.equal(result.ok, false);
    assert.match(result.error, /Unsupported operation/);
  }
});

test('legacy notify reports a missing subscription before an invalid value', async (context) => {
  const bridge = await client(context);
  await bridge.request('connect', { connectionId: 'link', deviceId: device.deviceId });
  const sessionId = bridge.server.sessions()[0].id;
  assert.throws(() => bridge.server.notify(sessionId, 'link', '!!!'), /Link is not subscribed/);
  const discovery = await bridge.request('discover', { connectionId: 'link' });
  const [service] = discovery.services;
  const [characteristic] = service.characteristics;
  assert.equal((await bridge.request('subscribe', { connectionId: 'link', serviceUuid: service.uuid,
    characteristicUuid: characteristic.uuid, enabled: true })).ok, true);
  assert.throws(() => bridge.server.notify(sessionId, 'link', '!!!'), /Invalid value/);
});

test('legacy license activity decoration is pure, idempotent and limited to 21 18 02 misses', () => {
  const frame = { request: { header: '55aaf0f8', prefix: '211802', length: 12, sequence: 3 }, fallback: 'missing reply' };
  const activity = { sessionId: 'session', direction: 'system', action: 'mock.miss', frame, requestId: 'request' };
  const decorated = decorateLegacyActivity(activity);
  assert.notEqual(decorated, activity);
  assert.equal(activity.frame.fallback, 'missing reply');
  assert.equal(decorated.frame.reason, 'missing reply');
  assert.equal(decorated.frame.fallback, 'License 校验 21 18 02 · 序号 03 · 12 B · 无校验应答');
  assert.equal(decorated.sessionId, 'session');
  assert.equal(decorated.requestId, 'request');
  assert.equal(decorateLegacyActivity(decorated), decorated);

  const other = { ...activity, action: 'mock.hit' };
  assert.equal(decorateLegacyActivity(other), other);
  const otherFrame = { ...activity, frame: { ...frame, request: { ...frame.request, prefix: '211803' } } };
  assert.equal(decorateLegacyActivity(otherFrame), otherFrame);
});

test('normalizeGattStatus accepts only integer ATT status codes 1..255', () => {
  for (const status of [1, 2, 13, 133, 255]) assert.equal(normalizeGattStatus(status), status);
  for (const status of [undefined, null, 0, -1, 256, 1.5, '13', NaN, Infinity, {}, true]) {
    assert.equal(normalizeGattStatus(status), undefined);
  }
});

test('legacy WS failures keep the old error shape and success results carry no extra fields', async (context) => {
  const bridge = await client(context);
  assert.deepEqual(await bridge.request('scan.start', {}),
    { v: 1, kind: 'result', id: '1', ok: false, error: 'Invalid scan' });
  assert.deepEqual(await bridge.request('connect', { connectionId: 'link', deviceId: 'missing' }),
    { v: 1, kind: 'result', id: '2', ok: false, error: 'Unknown device' });
  assert.deepEqual(await bridge.request('connect', { deviceId: device.deviceId }),
    { v: 1, kind: 'result', id: '3', ok: false, error: 'Invalid connection' });
  const connected = await bridge.request('connect', { connectionId: 'link', deviceId: device.deviceId });
  assert.deepEqual(connected, { v: 1, kind: 'result', id: '4', ok: true });
  const discovery = await bridge.request('discover', { connectionId: 'link' });
  assert.equal(discovery.ok, true);
  assert.equal('gattStatus' in discovery, false);
  const [service] = discovery.services;
  const [characteristic] = service.characteristics;
  const fields = { connectionId: 'link', serviceUuid: service.uuid, characteristicUuid: characteristic.uuid };

  // Legacy drivers never emit gattStatus, even for their old GATT-ish errors.
  const unsupported = await bridge.request('pair', { connectionId: 'link' });
  assert.equal(unsupported.ok, false);
  assert.match(unsupported.error, /Unsupported operation: pair/);
  assert.equal('gattStatus' in unsupported, false);
  const invalid = await bridge.request('write', { ...fields, withResponse: true, value: '%%%' });
  assert.deepEqual(invalid, { v: 1, kind: 'result', id: invalid.id, ok: false, error: 'Invalid value' });
  assert.equal('gattStatus' in invalid, false);
  const wrongCharacteristic = await bridge.request('write', { ...fields, characteristicUuid: '0000ffff-0000-1000-8000-00805f9b34fb',
    withResponse: true, value: '' });
  assert.equal(wrongCharacteristic.ok, false);
  assert.equal(wrongCharacteristic.error, 'Unknown characteristic');
  assert.equal('gattStatus' in wrongCharacteristic, false);
  const unsupportedOp = await bridge.request('bogus', { connectionId: 'link' });
  assert.equal(unsupportedOp.error, 'Unsupported operation');
  assert.equal('gattStatus' in unsupportedOp, false);

  const writeOk = await bridge.request('write', { ...fields, withResponse: true, value: '' });
  assert.deepEqual(writeOk, { v: 1, kind: 'result', id: writeOk.id, ok: true });
  assert.equal('gattStatus' in writeOk, false);
  const readOk = await bridge.request('read', fields);
  assert.equal(readOk.value, '');
  assert.equal('gattStatus' in readOk, false);

  assert.equal((await bridge.request('disconnect', { connectionId: 'link' })).ok, true);
  const notConnected = await bridge.request('read', fields);
  assert.deepEqual(notConnected, { v: 1, kind: 'result', id: notConnected.id, ok: false, error: 'Not connected' });
  assert.equal('gattStatus' in notConnected, false);
});

const fullUuid = (short) => '0000' + short.toLowerCase() + '-0000-1000-8000-00805f9b34fb';

test('normalizeScanFilters validates and canonicalizes extended scan filters', () => {
  assert.deepEqual(normalizeScanFilters({}), { serviceUuids: [] });
  assert.deepEqual(normalizeScanFilters({
    serviceUuids: ['FFF0', '180d'],
    namePrefix: 'WS-',
    manufacturerData: '11 22 ab',
    serviceData: [{ uuid: '180F', hex: 'aa bb' }],
    emitStopped: true,
  }), {
    serviceUuids: [fullUuid('FFF0'), fullUuid('180D')],
    namePrefix: 'WS-',
    manufacturerData: '1122AB',
    serviceData: [{ uuid: fullUuid('180F'), hex: 'AABB' }],
  });
  assert.deepEqual(normalizeScanFilters({ serviceData: [], emitStopped: false }),
    { serviceUuids: [], serviceData: [] });
  assert.deepEqual(normalizeScanFilters({ namePrefix: 'x'.repeat(64) }),
    { serviceUuids: [], namePrefix: 'x'.repeat(64) });
  const invalid = [
    { serviceUuids: 'FFF0' }, { serviceUuids: ['not-a-uuid'] }, { serviceUuids: [''] }, { serviceUuids: [42] },
    { namePrefix: '' }, { namePrefix: '   ' }, { namePrefix: 'x'.repeat(65) }, { namePrefix: 42 },
    { manufacturerData: '' }, { manufacturerData: 'fff' }, { manufacturerData: 'GG' },
    { manufacturerData: '12 3' }, { manufacturerData: 12 },
    { serviceData: '180F' }, { serviceData: [null] }, { serviceData: [{ uuid: '180F' }] },
    { serviceData: [{ uuid: '180F', hex: '1' }] }, { serviceData: [{ uuid: 'not-a-uuid', hex: '56' }] },
    { serviceData: [{ uuid: 180, hex: '56' }] }, { emitStopped: 'yes' },
  ];
  for (const request of invalid) assert.equal(normalizeScanFilters(request), null, JSON.stringify(request));
});

test('legacy scan.start validates extended filters but keeps serviceUuids-only matching', async (context) => {
  const bridge = await client(context);
  // Malformed shapes are rejected as Invalid scan without a gattStatus.
  for (const fields of [{ namePrefix: 42 }, { manufacturerData: 'XYZ' }, { serviceData: [{ uuid: '180F' }] },
    { emitStopped: 'yes' }]) {
    const result = await bridge.request('scan.start', { scanId: 'bad', ...fields });
    assert.deepEqual(result, { v: 1, kind: 'result', id: result.id, ok: false, error: 'Invalid scan' });
    assert.equal('gattStatus' in result, false);
  }
  // Legacy matching still only uses the serviceUuids array: a non-matching namePrefix
  // is validated but does not filter the legacy echo advertisement.
  assert.equal((await bridge.request('scan.start', { scanId: 'legacy', serviceUuids: ['FFF0'],
    namePrefix: 'no-such-name', emitStopped: false })).ok, true);
  assert.equal((await bridge.receive()).event, 'scan.result');
  assert.equal((await bridge.request('scan.stop', { scanId: 'legacy' })).ok, true);
});

test('legacy scan.stop emits scan.stopped only when the matching scan.start opted in', async (context) => {
  const bridge = await client(context);
  // Old scan.start requests never produce scan.stopped; the next frame after the stop
  // result is the next request's result (a stray event would be received first).
  assert.equal((await bridge.request('scan.start', { scanId: 'old', serviceUuids: ['1234'] })).ok, true);
  assert.equal((await bridge.request('scan.stop', { scanId: 'old' })).ok, true);
  assert.equal((await bridge.request('scan.start', { scanId: 'opt', serviceUuids: ['1234'], emitStopped: true })).ok, true);

  // A mismatched scanId is a no-op and does not emit; the matching stop replies then emits.
  assert.equal((await bridge.request('scan.stop', { scanId: 'other' })).ok, true);
  assert.equal((await bridge.request('scan.stop', { scanId: 'opt' })).ok, true);
  assert.deepEqual(await bridge.receive(), { v: 1, kind: 'event', event: 'scan.stopped', scanId: 'opt' });

  // A repeated stop (scan already stopped) emits nothing.
  assert.equal((await bridge.request('scan.stop', { scanId: 'opt' })).ok, true);

  // With a matching filter, scan.result still precedes scan.stopped after the stop reply.
  assert.equal((await bridge.request('scan.start', { scanId: 'seen', serviceUuids: ['FFF0'], emitStopped: true })).ok, true);
  assert.equal((await bridge.receive()).event, 'scan.result');
  assert.equal((await bridge.request('scan.stop', { scanId: 'seen' })).ok, true);
  assert.deepEqual(await bridge.receive(), { v: 1, kind: 'event', event: 'scan.stopped', scanId: 'seen' });
});
