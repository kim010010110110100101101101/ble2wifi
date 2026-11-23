import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test } from 'node:test';
import { WebSocket } from 'ws';
import { device, startSimulator } from './server.mjs';
import { parseVciTrace } from './vci-replay.mjs';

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

function vciFrame(direction, sequence, payload = []) {
  const frame = Buffer.from([0x55, 0xaa, ...direction, 0, payload.length + 3, sequence, direction[0] === 0xf0 ? 0x21 : 0x61, 1, ...payload, 0]);
  frame[frame.length - 1] = frame.subarray(2, -1).reduce((sum, byte) => sum ^ byte, 0);
  return frame;
}

test('VCI uses separate characteristics, reassembles writes and segments replies with the live sequence', async (context) => {
  const outgoing = [0xf0, 0xf8];
  const incoming = [0xf8, 0xf0];
  const requestBody = Array(47).fill(0x12);
  const responseBody = Array(55).fill(0x34);
  const recordedRequest = vciFrame(outgoing, 1, requestBody);
  const recordedResponse = vciFrame(incoming, 1, responseBody);
  const trace = parseVciTrace([recordedRequest, recordedResponse, recordedResponse, vciFrame(incoming, 4)]
    .map((frame) => frame.toString('hex')).join('\n'));
  assert.equal(trace.duplicates, 1);
  assert.equal(trace.unrelated, 1);
  assert.throws(() => parseVciTrace(recordedRequest.toString('hex').slice(0, -2) + '00'), /校验/);
  const activity = [];
  const address = '02:12:34:56:78:9A';
  const bridge = await client(context, { vci: { name: 'Synthetic VCI', address, trace }, onActivity: (record) => activity.push(record) });
  await bridge.request('scan.start', { scanId: 'vci', serviceUuids: ['FFF0'] });
  const advertised = await bridge.receive();
  assert.equal(advertised.name, 'Synthetic VCI');
  assert.equal(advertised.address, address);
  assert.equal((await bridge.request('connect', { connectionId: 'old-address', address: device.address })).ok, false);
  const request = vciFrame(outgoing, 25, requestBody);
  const expected = vciFrame(incoming, 25, responseBody);
  for (const [connectionId, identity] of [['link', { deviceId: advertised.deviceId }], ['fresh-link', { address }]]) {
    assert.equal((await bridge.request('connect', { connectionId, ...identity })).ok, true);
    const { services } = await bridge.request('discover', { connectionId });
    const [notify, write] = services[0].characteristics;
    assert.equal(notify.uuid.slice(4, 8), 'fff1');
    assert.equal(write.uuid.slice(4, 8), 'fff2');
    assert.equal(write.properties, 4);
    const rx = { connectionId, serviceUuid: 'FFF0', characteristicUuid: 'FFF1' };
    const tx = { ...rx, characteristicUuid: 'FFF2', withResponse: false };
    const send = (bytes, fields = tx) => bridge.request('write', { ...fields, value: bytes.toString('base64') });
    await bridge.request('subscribe', { ...rx, enabled: true });
    assert.equal((await send(request, rx)).ok, false);
    await send(vciFrame(outgoing, 25));
    assert.equal((await bridge.request('read', rx)).value, '');
    await send(request.subarray(0, 20));
    assert.equal((await bridge.request('read', rx)).value, '');
    await send(request.subarray(20, 40));
    await send(request.subarray(40));
    const parts = [];
    for (let offset = 0; offset < expected.length; offset += 20) {
      const event = await bridge.receive();
      assert.equal(event.event, 'notification');
      assert.equal(event.characteristicUuid, notify.uuid);
      const part = Buffer.from(event.value, 'base64');
      assert.ok(part.length <= 20);
      parts.push(part);
    }
    assert.deepEqual(Buffer.concat(parts), expected);
    await send(request);
    assert.equal((await bridge.request('read', rx)).value, parts.at(-1).toString('base64'));
    await bridge.request('disconnect', { connectionId });
  }
  assert.equal(activity.filter(({ action }) => action === 'mock.hit').length, 2);
  assert.equal(activity.filter(({ action }) => action === 'mock.miss').length, 4);
});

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
