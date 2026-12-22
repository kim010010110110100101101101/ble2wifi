#!/usr/bin/env node
// End-to-end smoke for the JSON DeviceProfile example (Path A).
// Starts simulator/serve-profile.mjs on a random port, then acts as a raw WS BLE client.
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../..');
const profile = resolve(here, 'device-profile.json');
const cli = resolve(root, 'simulator/serve-profile.mjs');
const child = spawn(process.execPath, [cli, '--profile', profile, '--port', '0'], { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] });
let output = '';
let stderr = '';
child.stderr.on('data', (chunk) => { stderr += chunk; });

const endpoint = await new Promise((resolveEndpoint, rejectEndpoint) => {
  const timer = setTimeout(() => rejectEndpoint(new Error('CLI did not print an endpoint within 8s')), 8000);
  child.stdout.on('data', (chunk) => {
    output += chunk;
    const match = output.match(/Endpoint: (ws:\/\/127\.0\.0\.1:(\d+)\/ble)/);
    if (match) { clearTimeout(timer); resolveEndpoint(match[1]); }
  });
  child.once('exit', (code) => { clearTimeout(timer); rejectEndpoint(new Error(`CLI exited early (${code}): ${stderr || output}`)); });
});

let checks = 0;
function check(condition, label) {
  if (!condition) throw new Error('CHECK FAILED: ' + label);
  checks += 1;
  console.log('PASS ' + label);
}
const ws = new WebSocket(endpoint);
await new Promise((resolveOpen, rejectOpen) => { ws.addEventListener('open', resolveOpen, { once: true }); ws.addEventListener('error', () => rejectOpen(new Error('WebSocket connection failed')), { once: true }); });

let sequence = 0;
const pending = new Map();
const events = [];
const eventWaiters = [];
ws.addEventListener('message', (message) => {
  const frame = JSON.parse(String(message.data));
  if (frame.kind === 'result' && pending.has(frame.id)) {
    const { resolveResult, rejectResult } = pending.get(frame.id);
    pending.delete(frame.id);
    if (frame.ok) resolveResult(frame);
    else {
      let message = frame.error;
      if (frame.gattStatus) message += ' (gattStatus 0x' + frame.gattStatus.toString(16) + ')';
      rejectResult(Object.assign(new Error(message), { gattStatus: frame.gattStatus }));
    }
    return;
  }
  if (frame.kind === 'event') {
    events.push(frame);
    for (const waiter of [...eventWaiters]) {
      const index = events.findIndex(waiter.predicate);
      if (index !== -1) {
        const [event] = events.splice(index, 1);
        eventWaiters.splice(eventWaiters.indexOf(waiter), 1);
        clearTimeout(waiter.timer);
        waiter.resolve(event);
      }
    }
  }
});
function request(op, fields = {}) {
  const id = 'r' + (++sequence);
  return new Promise((resolveResult, rejectResult) => {
    pending.set(id, { resolveResult, rejectResult });
    ws.send(JSON.stringify({ v: 1, kind: 'request', id, op, ...fields }));
    setTimeout(() => { if (pending.has(id)) { pending.delete(id); rejectResult(new Error(`timeout waiting for ${op}`)); } }, 5000).unref();
  });
}
function waitEvent(predicate, timeoutMs = 3000) {
  const found = events.findIndex(predicate);
  if (found !== -1) return Promise.resolve(events.splice(found, 1)[0]);
  return new Promise((resolveEvent, rejectEvent) => {
    const waiter = { predicate, resolve: resolveEvent, reject: rejectEvent, timer: null };
    waiter.timer = setTimeout(() => { eventWaiters.splice(eventWaiters.indexOf(waiter), 1); rejectEvent(new Error('timeout waiting for event')); }, timeoutMs);
    eventWaiters.push(waiter);
  });
}
const bytes = (base64) => Buffer.from(base64, 'base64');
const WIRE = (short) => `0000${short.toLowerCase()}-0000-1000-8000-00805f9b34fb`;

try {
  const scan = await request('scan.start', { scanId: 'scan-1', serviceUuids: ['FFE0'] });
  check(scan.ok === true, 'scan.start accepted');
  const scanResult = await waitEvent((event) => event.event === 'scan.result');
  check(scanResult.name === 'Custom-Sensor' && scanResult.deviceId === '6d2c1a90-5e4b-4c1e-9a71-3f8d2b6c4a10', 'scan.result identifies Custom-Sensor');
  check(scanResult.serviceUuids.includes(WIRE('FFE0')), 'scan.result advertises FFE0');
  const connected = await request('connect', { connectionId: 'c1', deviceId: scanResult.deviceId });
  check(connected.ok === true && connected.mtu === 64 && connected.maxWriteLength === 64, 'connect returns MTU/write limit');
  const discovered = await request('discover', { connectionId: 'c1' });
  const service = discovered.services.find((entry) => entry.uuid === WIRE('FFE0'));
  check(service?.characteristics?.length === 3, 'discover returns 3 FFE0 characteristics');
  check(service.characteristics.find((entry) => entry.uuid === WIRE('FFE1'))?.descriptors?.[0]?.uuid === WIRE('2901'), 'FFE1 exposes 2901 descriptor');
  const initialStatus = await request('read', { connectionId: 'c1', serviceUuid: 'FFE0', characteristicUuid: 'FFE3' });
  check(bytes(initialStatus.value).equals(Buffer.from([24, 55])), 'read FFE3 returns initial temperature/humidity');
  const initialTelemetry = await request('read', { connectionId: 'c1', serviceUuid: 'FFE0', characteristicUuid: 'FFE1' });
  check(bytes(initialTelemetry.value).equals(Buffer.from([1, 24, 55, 0])), 'read FFE1 returns telemetry frame');
  await request('subscribe', { connectionId: 'c1', serviceUuid: 'FFE0', characteristicUuid: 'FFE1', enabled: true });
  const firstNotification = await waitEvent((event) => event.event === 'notification' && event.characteristicUuid === WIRE('FFE1'), 3000);
  const first = bytes(firstNotification.value);
  check(first.length === 4 && first[0] === 1 && first[1] === 24 && first[2] === 55, 'subscribe FFE1 receives telemetry stream');
  check(first[3] >= 1, 'stream advances sequence state');
  await request('write', { connectionId: 'c1', serviceUuid: 'FFE0', characteristicUuid: 'FFE2', value: Buffer.from([1, 26]).toString('base64'), withResponse: true });
  const tempNotification = await waitEvent((event) => event.event === 'notification' && event.characteristicUuid === WIRE('FFE1') && bytes(event.value)[1] === 26, 3000);
  check(tempNotification && bytes(tempNotification.value)[1] === 26, 'write 01 1A sets temperature and notifies FFE1');
  const afterTemp = await request('read', { connectionId: 'c1', serviceUuid: 'FFE0', characteristicUuid: 'FFE3' });
  check(bytes(afterTemp.value).equals(Buffer.from([26, 55])), 'read FFE3 reflects updated temperature');
  await request('write', { connectionId: 'c1', serviceUuid: 'FFE0', characteristicUuid: 'FFE2', value: Buffer.from([2, 65]).toString('base64'), withResponse: false });
  await waitEvent((event) => event.event === 'notification' && event.characteristicUuid === WIRE('FFE1') && bytes(event.value)[2] === 65, 3000);
  const afterHumidity = await request('read', { connectionId: 'c1', serviceUuid: 'FFE0', characteristicUuid: 'FFE3' });
  check(bytes(afterHumidity.value).equals(Buffer.from([26, 65])), 'write 02 41 (without response) updates humidity');
  const disconnected = await request('disconnect', { connectionId: 'c1' });
  check(disconnected.ok === true, 'disconnect succeeds');
  console.log(`PASS: custom JSON DeviceProfile smoke (${checks} checks)`);
} catch (error) {
  console.error('FAIL: ' + error.message);
  process.exitCode = 1;
} finally {
  try { ws.close(); } catch {}
  try { child.kill('SIGTERM'); } catch {}
  await new Promise((resolveExit) => { const timer = setTimeout(resolveExit, 2000); child.once('exit', () => { clearTimeout(timer); resolveExit(); }); });
}
