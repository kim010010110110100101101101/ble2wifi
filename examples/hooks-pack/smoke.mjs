#!/usr/bin/env node
// Dependency-free smoke for the hooks Pack example: starts serve-profile --pack and acts as a WS client.
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../..');
const pack = resolve(here, 'checksum-pack.mjs');
const child = spawn(process.execPath, [resolve(root, 'simulator/serve-profile.mjs'), '--pack', pack, '--port', '0'], { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] });
let out = ''; let err = '';
child.stderr.on('data', (chunk) => { err += chunk; });
const endpoint = await new Promise((resolveEndpoint, rejectEndpoint) => {
  const timer = setTimeout(() => rejectEndpoint(new Error(`startup timeout: ${err || out}`)), 8000);
  child.stdout.on('data', (chunk) => {
    out += chunk;
    const match = out.match(/Endpoint: (ws:\/\/127\.0\.0\.1:\d+\/ble)/);
    if (match) { clearTimeout(timer); resolveEndpoint(match[1]); }
  });
  child.once('exit', (code) => { clearTimeout(timer); rejectEndpoint(new Error(`CLI exited early (${code}): ${err || out}`)); });
});
const ws = new WebSocket(endpoint);
await new Promise((resolveOpen, rejectOpen) => { ws.addEventListener('open', resolveOpen, { once: true }); ws.addEventListener('error', () => rejectOpen(new Error('WebSocket failed')), { once: true }); });
let seq = 0; const pending = new Map(); const events = [];
ws.addEventListener('message', (message) => {
  const frame = JSON.parse(String(message.data));
  if (frame.kind === 'result' && pending.has(frame.id)) { pending.get(frame.id)(frame); pending.delete(frame.id); }
  else if (frame.kind === 'event') events.push(frame);
});
const request = (op, fields = {}) => new Promise((resolveResult) => { const id = 'r' + (++seq); pending.set(id, resolveResult); ws.send(JSON.stringify({ v: 1, kind: 'request', id, op, ...fields })); });
let checks = 0;
const check = (ok, label) => { if (!ok) throw new Error('CHECK FAILED: ' + label); checks += 1; console.log('PASS ' + label); };
const sleep = (ms) => new Promise((resolveSleep) => setTimeout(resolveSleep, ms));

try {
  const scan = await request('scan.start', { scanId: 's1', serviceUuids: ['FFE0'] });
  check(scan.ok, 'scan.start accepted');
  const result = await request('connect', { connectionId: 'c1', deviceId: '9a7b6c5d-4e3f-4a2b-8c1d-0e1f2a3b4c5d' });
  check(result.ok, 'connect accepted');
  const initial = await request('read', { connectionId: 'c1', serviceUuid: 'FFE0', characteristicUuid: 'FFE1' });
  check(initial.ok && Buffer.from(initial.value, 'base64').equals(Buffer.from([0, 0])), 'onRead hook returns initial state');
  await request('subscribe', { connectionId: 'c1', serviceUuid: 'FFE0', characteristicUuid: 'FFE1', enabled: true });
  const write = await request('write', { connectionId: 'c1', serviceUuid: 'FFE0', characteristicUuid: 'FFE2', value: Buffer.from([3, 4, 5]).toString('base64'), withResponse: true });
  check(write.ok, 'write accepted');
  await sleep(80);
  const notification = events.find((event) => event.event === 'notification' && event.characteristicUuid === '0000ffe1-0000-1000-8000-00805f9b34fb');
  check(notification && Buffer.from(notification.value, 'base64').equals(Buffer.from([3, 12])), 'onWrite hook notifies [first, sum(bytes)]');
  const readBack = await request('read', { connectionId: 'c1', serviceUuid: 'FFE0', characteristicUuid: 'FFE1' });
  check(readBack.ok && Buffer.from(readBack.value, 'base64').equals(Buffer.from([3, 12])), 'state after hook is readable');
  console.log(`PASS: hooks Pack smoke (${checks} checks)`);
} catch (error) {
  console.error('FAIL: ' + error.message);
  process.exitCode = 1;
} finally {
  try { ws.close(); } catch {}
  try { child.kill('SIGTERM'); } catch {}
  await new Promise((resolveExit) => { const timer = setTimeout(resolveExit, 2000); child.once('exit', () => { clearTimeout(timer); resolveExit(); }); });
}
