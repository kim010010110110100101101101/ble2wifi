import assert from 'node:assert/strict';
import { createServer } from 'node:net';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { WebSocket as NodeWebSocket } from 'ws';
import { createBridge, interfaces, localHost } from './bridge.mjs';

async function openPort(host = localHost) {
  const probe = createServer().listen(0, host);
  await once(probe, 'listening');
  const { port } = probe.address();
  await new Promise((resolve) => probe.close(resolve));
  return port;
}

test('desktop project mode binds to the selected LAN interface and requires a bearer token', async (context) => {
  const host = interfaces().find(({ address }) => address !== localHost)?.address;
  if (!host) return context.skip('No LAN interface available');
  const bridge = createBridge();
  context.after(() => bridge.stop());
  bridge.setMock(true, readFileSync(new URL('./project-vci-example.json', import.meta.url), 'utf8'));
  const port = await openPort(host);
  await bridge.start(host, port, 'project');
  const { endpoint, token } = bridge.snapshot();
  assert.equal(endpoint, `ws://${host}:${port}/ble`);
  assert.ok(token);
  const unauthenticated = new NodeWebSocket(endpoint);
  const [error] = await once(unauthenticated, 'error');
  assert.match(error.message, /401/);
  const client = new NodeWebSocket(endpoint, { headers: { Authorization: `Bearer ${token}` } });
  await once(client, 'open');
  assert.equal(bridge.snapshot().sessions.length, 1);
  assert.ok(bridge.snapshot().traffic.every(({ json }) => !json.includes(token)));
});

test('an installed client can reconnect after restarting the same LAN listener', async (context) => {
  const host = interfaces().find(({ address }) => address !== localHost)?.address;
  if (!host) return context.skip('No LAN interface available');
  const bridge = createBridge();
  context.after(() => bridge.stop());
  const port = await openPort(host);
  await bridge.start(host, port);
  const { endpoint, token } = bridge.snapshot();
  await bridge.stop();
  assert.equal(bridge.snapshot().token, null);

  await bridge.start(host, port);
  const headers = { Authorization: `Bearer ${token}` };
  const originalClient = new NodeWebSocket(endpoint, { headers });
  await once(originalClient, 'open');

  const newPort = await openPort(host);
  await bridge.stop();
  await bridge.start(host, newPort);
  const oldCredential = new NodeWebSocket(bridge.snapshot().endpoint, { headers });
  const [error] = await once(oldCredential, 'error');
  assert.match(error.message, /401/);
});

function protocolClient(socket) {
  let sequence = 0;
  const messages = [];
  let ready;
  socket.addEventListener('message', ({ data }) => {
    messages.push(JSON.parse(data));
    ready?.();
  });
  async function receive() {
    if (!messages.length) await new Promise((resolve, reject) => {
      const timer = setTimeout(() => { ready = undefined; reject(new Error('No WS reply')); }, 1500);
      ready = () => { clearTimeout(timer); ready = undefined; resolve(); };
    });
    return messages.shift();
  }
  return { receive, request: async (op, fields = {}) => {
    const id = String(++sequence);
    socket.send(JSON.stringify({ v: 1, kind: 'request', id, op, ...fields }));
    const response = await receive();
    assert.equal(response.id, id);
    assert.equal(response.kind, 'result');
    return response;
  } };
}

test('desktop listener manages the full native protocol and sends manual notifications', async (context) => {
  const bridge = createBridge();
  const port = await openPort();
  context.after(() => bridge.stop());
  await bridge.start(localHost, port);
  const { endpoint, token } = bridge.snapshot();
  assert.equal(endpoint, `ws://${localHost}:${port}/ble`);
  assert.equal(token, null);
  const socket = new WebSocket(endpoint);
  const client = protocolClient(socket);
  await once(socket, 'open');
  const [session] = bridge.snapshot().sessions;
  const scanId = 'scan';
  assert.equal((await client.request('scan.start', { scanId })).ok, true);
  const advert = await client.receive();
  assert.equal(advert.event, 'scan.result');
  const [run] = bridge.history.list();
  assert.equal(run.status, 'listening');
  const frames = () => bridge.history.detail(run.id).frames;
  assert.deepEqual(frames().map(({ action }) => action), ['listener.start', 'tcp.open', 'socket.open', 'scan.start', 'scan.start.result', 'scan.result']);
  assert.equal(bridge.snapshot().sessions[0].scanning, true);
  assert.equal((await client.request('scan.stop', { scanId })).ok, true);
  const connectionId = 'gatt';
  assert.equal((await client.request('connect', { connectionId, deviceId: advert.deviceId })).ok, true);
  const { services: [service] } = await client.request('discover', { connectionId });
  const fields = { connectionId, serviceUuid: service.uuid, characteristicUuid: service.characteristics[0].uuid };
  assert.throws(() => bridge.notify(session.id, connectionId, 'utf8', 'before subscribe'), /not subscribed/);
  assert.equal((await client.request('subscribe', { ...fields, enabled: true })).ok, true);
  assert.throws(() => bridge.notify(session.id, connectionId, 'hex', '123'), /byte pairs/);
  assert.throws(() => bridge.notify(session.id, connectionId, 'utf8', '汉'.repeat(171)), /512 bytes/);

  const value = Buffer.from('Echo').toString('base64');
  assert.equal((await client.request('write', { ...fields, value, withResponse: true })).ok, true);
  assert.equal((await client.receive()).value, value);
  assert.equal((await client.request('read', fields)).value, value);
  bridge.setEcho(false);
  assert.equal((await client.request('write', { ...fields, value, withResponse: true })).ok, true);
  assert.equal((await client.request('read', fields)).value, value);
  bridge.notify(session.id, connectionId, 'hex', '00 ff');
  const notification = await client.receive();
  assert.equal(notification.event, 'notification');
  assert.equal(notification.value, 'AP8=');
  const manual = frames().at(-1);
  assert.equal(manual.action, 'notification');
  assert.equal(manual.sessionId, session.id);
  assert.equal(manual.value, 'AP8=');
  assert.equal((await client.request('read', fields)).value, 'AP8=');
  bridge.disconnect(session.id, connectionId);
  assert.equal((await client.receive()).event, 'disconnected');
  assert.equal(bridge.snapshot().sessions[0].links.length, 0);
  assert.equal((await client.request('read', fields)).ok, false);
  assert.equal(JSON.parse(frames().at(-1).json).ok, false);
  assert.ok(bridge.snapshot().traffic.some((frame) => frame.action === 'write' && frame.direction === 'in'));
  assert.ok(bridge.snapshot().traffic.some((frame) => frame.action === 'notification' && frame.direction === 'out'));

  for (let index = 0; index < 130; index++) await client.request('scan.stop', { scanId });
  assert.equal(bridge.snapshot().traffic.length, 250);
  bridge.clear();
  assert.equal(bridge.snapshot().traffic.length, 0);
  assert.deepEqual(bridge.snapshot().counts, { in: 0, out: 0 });
  assert.ok(frames().length > 250);
  assert.ok(frames().some(({ action }) => action === 'write'));

  const another = new WebSocket(endpoint);
  const anotherClient = protocolClient(another);
  await once(another, 'open');
  assert.equal((await anotherClient.request('scan.stop', { scanId })).ok, true);
  assert.equal(bridge.history.info().count, 1);
  assert.equal(new Set(frames().map(({ sessionId }) => sessionId).filter(Boolean)).size, 2);
  const closed = Promise.all([once(socket, 'close'), once(another, 'close')]);
  await Promise.all([bridge.stop(), bridge.stop()]);
  await closed;
  assert.equal(bridge.snapshot().sessions.length, 0);
  assert.deepEqual(frames().slice(-3).map(({ action }) => action), ['socket.close', 'socket.close', 'listener.stop']);
  assert.equal(bridge.history.list()[0].status, 'stopped');
  await bridge.start(localHost, port);
  assert.equal(bridge.snapshot().endpoint, endpoint);
  assert.equal(bridge.history.info().count, 2);
  assert.equal(bridge.history.list()[0].frameCount, 1);
});

test('Mock returns a different payload in notification and read, and keeps fallback behavior', async (context) => {
  const bridge = createBridge();
  const port = await openPort();
  context.after(() => bridge.stop());
  await bridge.start(localHost, port);
  const socket = new WebSocket(bridge.snapshot().endpoint);
  const client = protocolClient(socket);
  await once(socket, 'open');
  await client.request('scan.start', { scanId: 'mock-scan' });
  const advert = await client.receive();
  const connectionId = 'mock-link';
  assert.equal((await client.request('connect', { connectionId, deviceId: advert.deviceId })).ok, true);
  const { services: [service] } = await client.request('discover', { connectionId });
  const fields = { connectionId, serviceUuid: service.uuid, characteristicUuid: service.characteristics[0].uuid };
  const examples = readFileSync(new URL('./mock-examples.json', import.meta.url), 'utf8');
  const command = Buffer.from('GET_STATUS').toString('base64');
  const expected = Buffer.from('{"online":true,"battery":86}').toString('base64');
  const write = (value) => client.request('write', { ...fields, withResponse: true, value });
  assert.equal(bridge.snapshot().mock.enabled, false);
  assert.deepEqual(bridge.mockConfig().groups, []);
  assert.equal((await write(command)).ok, true);
  assert.equal((await client.request('read', fields)).value, command);
  assert.equal(bridge.previewMock(examples, 'hex', 'AA 01').responses[0].hex, 'AA 81 00');
  assert.throws(() => bridge.setMock(true, examples, () => { throw new Error('disk error'); }), /disk error/);
  assert.equal(bridge.snapshot().mock.enabled, false);
  bridge.setMock(true, examples);
  assert.throws(() => bridge.setMock(true, '['), /JSON/);
  assert.equal(bridge.mockConfig().source, examples);
  assert.equal((await write(command)).ok, true);
  assert.equal((await client.request('read', fields)).value, expected);
  assert.equal((await client.request('subscribe', { ...fields, enabled: true })).ok, true);
  bridge.setEcho(false);
  assert.equal((await write(command)).ok, true);
  assert.equal((await client.receive()).value, expected);
  const [run] = bridge.history.list();
  const frames = () => bridge.history.detail(run.id).frames;
  assert.equal(frames().at(-2).rule, 'Query device status');
  assert.deepEqual(frames().slice(-4).map(({ action, value }) => [action, value]), [
    ['write', command], ['write.result', undefined], ['mock.hit', undefined], ['notification', expected],
  ]);
  assert.equal((await client.request('read', fields)).value, expected);
  const unknown = Buffer.from('OTHER').toString('base64');
  assert.equal((await write(unknown)).ok, true);
  assert.equal((await client.request('read', fields)).value, unknown);
  bridge.setEcho(true);
  assert.equal((await write(unknown)).ok, true);
  assert.equal((await client.receive()).value, unknown);
  assert.ok(bridge.snapshot().traffic.some((frame) => frame.action === 'mock.hit' && frame.summary === 'Query device status'));
  assert.ok(bridge.snapshot().traffic.some((frame) => frame.action === 'mock.miss' && frame.summary === 'echo'));

  const final = Buffer.from([0x00, 0xff]).toString('base64');
  bridge.setMock(true, JSON.stringify([{ name: 'sequence', match: { type: 'text', value: 'GET_STATUS' },
    responses: [{ type: 'text', value: 'OK' }, { type: 'hex', value: '00 FF' }] }]));
  assert.equal((await write(command)).ok, true);
  assert.equal((await client.receive()).value, 'T0s=');
  assert.equal((await client.receive()).value, final);
  assert.deepEqual(frames().slice(-5).map(({ action }) => action), ['write', 'write.result', 'mock.hit', 'notification', 'notification']);
  assert.equal((await client.request('read', fields)).value, final);
});

test('saving an edited tooling document updates live replies without reconnecting', async (context) => {
  const bridge = createBridge();
  const port = await openPort();
  context.after(() => bridge.stop());
  const original = '[BASIC SETTING]\n[COMMAND]\nReq: AA 01\nAns: 10\n';
  const source = (text, name = 'vehicle.txt') => JSON.stringify({ groups: [{
    name: 'Tooling', matchType: 'hex', responseTypes: ['hex'], rules: [],
    files: [{ name, text }], activeFile: name,
  }] });
  bridge.setMock(false, source(original));
  await bridge.start(localHost, port);
  assert.equal(bridge.history.list()[0].mockTextName, 'vehicle.txt');
  const socket = new WebSocket(bridge.snapshot().endpoint);
  const client = protocolClient(socket);
  await once(socket, 'open');
  await client.request('scan.start', { scanId: 'tooling-scan' });
  const advert = await client.receive();
  const connectionId = 'tooling-link';
  assert.equal((await client.request('connect', { connectionId, deviceId: advert.deviceId })).ok, true);
  const { services: [service] } = await client.request('discover', { connectionId });
  const fields = { connectionId, serviceUuid: service.uuid, characteristicUuid: service.characteristics[0].uuid };
  assert.equal((await client.request('subscribe', { ...fields, enabled: true })).ok, true);
  const write = async (expected) => {
    assert.equal((await client.request('write', { ...fields, withResponse: true, value: 'qgE=' })).ok, true);
    assert.equal((await client.receive()).value, expected);
    assert.equal((await client.request('read', fields)).value, expected);
  };
  bridge.setMock(true, source(original));
  await write('EA==');
  const edited = original.replace('Ans: 10', 'Ans: 20');
  bridge.setMock(true, source(edited, 'updated.txt'), ({ source: saved }) => assert.equal(saved, source(edited, 'updated.txt')));
  assert.equal(bridge.mockConfig().groups[0].files[0].text, edited);
  assert.throws(() => bridge.setMock(true, source('[COMMAND]\nReq: AA 01\nAns: 30')), /BASIC SETTING/);
  await write('IA==');
  assert.equal(bridge.history.list()[0].mockTextName, 'vehicle.txt');
  await bridge.stop();
  await bridge.start(localHost, port);
  assert.deepEqual(bridge.history.list().map(({ mockTextName }) => mockTextName), ['updated.txt', 'vehicle.txt']);
});

test('listener rejects unavailable interfaces, invalid ports, and occupied ports', async (context) => {
  const port = await openPort();
  const first = createBridge();
  const second = createBridge();
  context.after(async () => { await first.stop(); await second.stop(); });
  await first.start(localHost, port);
  await assert.rejects(second.start('0.0.0.0', port), /available network interface/);
  await assert.rejects(second.start(localHost, -1), /1024 and 65535/);
  await assert.rejects(second.start(localHost, port, 'vci'), /无效的模拟外设模式/);
  await assert.rejects(second.start(localHost, port), /already in use/);
  assert.equal(second.snapshot().endpoint, null);
  assert.equal(second.history.info().count, 0);
  await first.stop();
  await second.start(localHost, port);
  assert.equal(second.snapshot().endpoint, `ws://${localHost}:${port}/ble`);
});
