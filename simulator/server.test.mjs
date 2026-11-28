import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test } from 'node:test';
import { WebSocket } from 'ws';
import { device, startSimulator } from './server.mjs';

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
    socket, receive,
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
