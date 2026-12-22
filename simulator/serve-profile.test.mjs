import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocket } from 'ws';
import { parseArgs } from './serve-profile.mjs';

const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
const example = join(root, 'examples/custom-device/device-profile.json');
const cli = join(root, 'simulator/serve-profile.mjs');

function runCli(args, options = {}) {
  return new Promise((resolveRun, rejectRun) => {
    const child = spawn(process.execPath, [cli, ...args], { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = ''; let stderr = '';
    child.stdout.on('data', (chunk) => { stdout += chunk; });
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    const timer = setTimeout(() => { child.kill('SIGKILL'); rejectRun(new Error('CLI timeout')); }, options.timeout ?? 8000);
    child.once('exit', (code) => { clearTimeout(timer); resolveRun({ code, stdout, stderr }); });
  });
}

async function startCli(args) {
  const child = spawn(process.execPath, [cli, ...args, '--port', '0'], { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] });
  let stdout = ''; let stderr = '';
  child.stderr.on('data', (chunk) => { stderr += chunk; });
  const endpoint = await new Promise((resolveEndpoint, rejectEndpoint) => {
    const timer = setTimeout(() => rejectEndpoint(new Error(`CLI startup timeout: ${stderr || stdout}`)), 8000);
    child.stdout.on('data', (chunk) => {
      stdout += chunk;
      const match = stdout.match(/Endpoint: (ws:\/\/127\.0\.0\.1:(\d+)\/ble)/);
      if (match) { clearTimeout(timer); resolveEndpoint(match[1]); }
    });
    child.once('exit', (code) => { clearTimeout(timer); rejectEndpoint(new Error(`CLI exited early (${code}): ${stderr || stdout}`)); });
  });
  const close = async () => {
    if (child.exitCode !== null) return;
    child.kill('SIGTERM');
    await new Promise((resolveExit) => { const timer = setTimeout(() => { child.kill('SIGKILL'); resolveExit(); }, 2500); child.once('exit', () => { clearTimeout(timer); resolveExit(); }); });
  };
  return { child, endpoint, stdout: () => stdout, stderr: () => stderr, close };
}

async function connectClient(url) {
  const socket = new WebSocket(url);
  await new Promise((resolveOpen, rejectOpen) => { socket.once('open', resolveOpen); socket.once('error', rejectOpen); });
  let id = 0;
  const pending = new Map();
  const events = [];
  const waiters = [];
  socket.on('message', (data) => {
    const frame = JSON.parse(String(data));
    if (frame.kind === 'result' && pending.has(frame.id)) {
      const { resolveResult, rejectResult } = pending.get(frame.id);
      pending.delete(frame.id);
      if (frame.ok) resolveResult(frame); else rejectResult(new Error(frame.error));
    } else if (frame.kind === 'event') {
      events.push(frame);
      for (const waiter of [...waiters]) {
        const index = events.findIndex(waiter.predicate);
        if (index !== -1) {
          const [event] = events.splice(index, 1);
          waiters.splice(waiters.indexOf(waiter), 1);
          clearTimeout(waiter.timer);
          waiter.resolve(event);
        }
      }
    }
  });
  const request = (op, fields = {}) => new Promise((resolveResult, rejectResult) => {
    const requestId = 't' + (++id);
    pending.set(requestId, { resolveResult, rejectResult });
    socket.send(JSON.stringify({ v: 1, kind: 'request', id: requestId, op, ...fields }));
    setTimeout(() => { if (pending.has(requestId)) { pending.delete(requestId); rejectResult(new Error(`timeout: ${op}`)); } }, 5000).unref();
  });
  const waitEvent = (predicate, timeoutMs = 3000) => {
    const found = events.findIndex(predicate);
    if (found !== -1) return Promise.resolve(events.splice(found, 1)[0]);
    return new Promise((resolveEvent, rejectEvent) => {
      const waiter = { predicate, resolve: resolveEvent, timer: null };
      waiter.timer = setTimeout(() => { waiters.splice(waiters.indexOf(waiter), 1); rejectEvent(new Error('timeout waiting for event')); }, timeoutMs);
      waiters.push(waiter);
    });
  };
  return { socket, request, waitEvent };
}


test('serve-profile CLI parses repeated profiles and rejects invalid arguments', () => {
  assert.deepEqual(parseArgs(['--profile', 'a.json', 'b.json', '--port=9000']), { profiles: ['a.json', 'b.json'], host: '127.0.0.1', port: 9000, token: undefined, check: false, help: false });
  assert.throws(() => parseArgs([]), /至少提供一个/);
  assert.throws(() => parseArgs(['--profile']), /缺少参数值/);
  assert.throws(() => parseArgs(['--profile', 'a.json', '--port', 'abc']), /--port/);
  assert.throws(() => parseArgs(['--unknown']), /未知选项/);
});

test('serve-profile --check validates the example and rejects invalid profiles', async (context) => {
  const ok = await runCli(['--check', '--profile', example]);
  assert.equal(ok.code, 0, ok.stderr);
  assert.match(ok.stdout, /OK custom\.sensor-demo/);
  const dir = await mkdtemp(join(tmpdir(), 'ble2wifi-cli-check-'));
  context.after(() => rm(dir, { recursive: true, force: true }));
  const invalid = join(dir, 'bad.json');
  await writeFile(invalid, JSON.stringify({ schemaVersion: 3, id: 'bad', name: 'Bad' }));
  const bad = await runCli(['--check', '--profile', invalid]);
  assert.equal(bad.code, 1);
  assert.match(bad.stderr, /校验失败/);
  const malformed = join(dir, 'malformed.json');
  await writeFile(malformed, '{not-json');
  const broken = await runCli(['--check', '--profile', malformed]);
  assert.equal(broken.code, 1);
  assert.match(broken.stderr, /不是有效 JSON/);
});

test('serve-profile starts a single JSON DeviceProfile over WS', async (context) => {
  const server = await startCli(['--profile', example]);
  context.after(() => server.close());
  const client = await connectClient(server.endpoint);
  context.after(() => client.socket.close());
  const scan = await client.request('scan.start', { scanId: 's1', serviceUuids: ['FFE0'] });
  assert.equal(scan.ok, true);
  const result = await client.waitEvent((event) => event.event === 'scan.result');
  assert.equal(result.deviceId, '6d2c1a90-5e4b-4c1e-9a71-3f8d2b6c4a10');
  assert.equal(result.name, 'Custom-Sensor');
  const connected = await client.request('connect', { connectionId: 'c1', deviceId: result.deviceId });
  assert.equal(connected.mtu, 64);
  const discovered = await client.request('discover', { connectionId: 'c1' });
  assert.equal(discovered.services[0].characteristics.length, 3);
  const read = await client.request('read', { connectionId: 'c1', serviceUuid: 'FFE0', characteristicUuid: 'FFE3' });
  assert.deepEqual([...Buffer.from(read.value, 'base64')], [24, 55]);
});

test('serve-profile supports multiple --profile files in one server', async (context) => {
  const dir = await mkdtemp(join(tmpdir(), 'ble2wifi-cli-multi-'));
  context.after(() => rm(dir, { recursive: true, force: true }));
  const base = JSON.parse(await readFile(example, 'utf8'));
  const first = join(dir, 'first.json');
  const second = join(dir, 'second.json');
  await writeFile(first, JSON.stringify(base));
  const other = structuredClone(base);
  other.id = 'custom.sensor-demo-two';
  other.name = '自定义传感器（第二台）';
  other.peripheral.deviceId = '6d2c1a90-5e4b-4c1e-9a71-3f8d2b6c4a11';
  other.peripheral.address = '02:00:00:00:00:A1';
  other.peripheral.name = 'Custom-Sensor-2';
  await writeFile(second, JSON.stringify(other));
  const server = await startCli(['--profile', first, '--profile', second]);
  context.after(() => server.close());
  const client = await connectClient(server.endpoint);
  context.after(() => client.socket.close());
  await client.request('scan.start', { scanId: 's1', serviceUuids: ['FFE0'] });
  const firstResult = await client.waitEvent((event) => event.event === 'scan.result');
  const secondResult = await client.waitEvent((event) => event.event === 'scan.result');
  assert.deepEqual(new Set([firstResult.deviceId, secondResult.deviceId]), new Set([base.peripheral.deviceId, other.peripheral.deviceId]));
  await client.request('connect', { connectionId: 'c1', deviceId: base.peripheral.deviceId });
  await client.request('connect', { connectionId: 'c2', deviceId: other.peripheral.deviceId });
  const one = await client.request('read', { connectionId: 'c1', serviceUuid: 'FFE0', characteristicUuid: 'FFE3' });
  const two = await client.request('read', { connectionId: 'c2', serviceUuid: 'FFE0', characteristicUuid: 'FFE3' });
  assert.deepEqual([...Buffer.from(one.value, 'base64')], [24, 55]);
  assert.deepEqual([...Buffer.from(two.value, 'base64')], [24, 55]);
});

test('serve-profile --host 0.0.0.0 generates and prints a bearer token', async () => {
  const child = spawn(process.execPath, [cli, '--profile', example, '--host', '0.0.0.0', '--port', '0'], { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] });
  let stdout = ''; let stderr = '';
  child.stderr.on('data', (chunk) => { stderr += chunk; });
  try {
    await new Promise((resolveReady, rejectReady) => {
      const timer = setTimeout(() => rejectReady(new Error(`token CLI timeout: ${stderr || stdout}`)), 8000);
      child.stdout.on('data', (chunk) => {
        stdout += chunk;
        if (/Endpoint: ws:\/\/0\.0\.0\.0:\d+\/ble/.test(stdout) && /Bearer token: [A-Za-z0-9_-]+/.test(stdout)) { clearTimeout(timer); resolveReady(); }
      });
      child.once('exit', (code) => { clearTimeout(timer); rejectReady(new Error(`token CLI exited (${code}): ${stderr || stdout}`)); });
    });
    assert.match(stdout, /Bearer token: [A-Za-z0-9_-]{20,}/);
  } finally {
    child.kill('SIGTERM');
    await new Promise((resolveExit) => { const timer = setTimeout(() => { child.kill('SIGKILL'); resolveExit(); }, 2500); child.once('exit', () => { clearTimeout(timer); resolveExit(); }); });
  }
});
