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
      const match = stdout.match(/Endpoint: (ws:\/\/[^\s]+:(\d+)\/ble)/);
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
  assert.deepEqual(parseArgs(['--profile', 'a.json', 'b.json', '--port=9000']), { profiles: ['a.json', 'b.json'], packs: [], host: '127.0.0.1', port: 9000, token: undefined, check: false, help: false });
  assert.deepEqual(parseArgs(['--pack', 'hook.mjs', '--pack=two.mjs']), { profiles: [], packs: ['hook.mjs', 'two.mjs'], host: '127.0.0.1', port: 8765, token: undefined, check: false, help: false });
  assert.deepEqual(parseArgs(['--pack', 'hook.mjs', '--profile', 'p.json']).packs, ['hook.mjs']);
  assert.throws(() => parseArgs(['--pack']), /缺少参数值/);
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

test('serve-profile --check rejects duplicate deviceId or address', async () => {
  const pack = join(root, 'examples/hooks-pack/checksum-pack.mjs');
  const result = await runCli(['--check', '--pack', pack, '--pack', pack]);
  assert.equal(result.code, 1);
  assert.match(result.stderr, /Duplicate deviceId or address/);
  assert.doesNotMatch(result.stdout, /OK custom\.checksum-demo/);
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

test('serve-profile --host localhost and ::1 listen without requiring a token', async (context) => {
  for (const host of ['localhost', '::1']) {
    const server = await startCli(['--profile', example, '--host', host]);
    context.after(() => server.close());
    const printedHost = host.includes(':') ? '[' + host + ']' : host;
    const escapedHost = printedHost.replaceAll('[', '\\[').replaceAll(']', '\\]');
    assert.match(server.stdout(), new RegExp('Endpoint: ws://' + escapedHost + ':\\d+/ble'));
    assert.doesNotMatch(server.stdout(), /Bearer token:/);
    const client = await connectClient(server.endpoint);
    try {
      const scan = await client.request('scan.start', { scanId: 'loop-' + host });
      assert.equal(scan.ok, true);
      const result = await client.waitEvent((event) => event.event === 'scan.result');
      assert.equal(result.name, 'Custom-Sensor');
    } finally {
      client.socket.close();
      await server.close();
    }
  }
});

const PACK_DEVICE_ID = '6d2c1a90-5e4b-4c1e-9a71-3f8d2b6c4a99';

function cliPackProfile() {
  return {
    schemaVersion: 3,
    id: 'pack.hook-demo',
    name: 'Pack 钩子演示',
    description: 'CLI --pack hooks fixture',
    category: 'test',
    peripheral: { deviceId: PACK_DEVICE_ID, address: '02:00:00:00:00:C2', name: 'Pack-Hook' },
    gatt: { services: [{ uuid: 'FFF0', characteristics: [
      { uuid: 'FFF1', properties: ['read', 'write', 'notify'], value: '00' },
      { uuid: 'FFF2', properties: ['read'], value: '00' },
    ] }] },
    state: { counter: 1 },
    behavior: { streams: [], rules: [] },
  };
}

function cliPackSource(profile = cliPackProfile()) {
  return [
    `const profile = ${JSON.stringify(profile)};`,
    'export default {',
    "  id: 'pack.hook-demo',",
    "  name: 'Pack 钩子演示',",
    "  description: 'CLI --pack hooks fixture',",
    "  category: 'test',",
    '  profile,',
    '  hooks: {',
    '    onWrite(event) {',
    "      if (event.characteristic === 'FFF0/FFF1') {",
    '        return {',
    '          set: { counter: event.bytes[0] },',
    "          notify: [{ characteristic: 'FFF0/FFF1', value: Buffer.from([0xE0, event.bytes[0]]) }],",
    '        };',
    '      }',
    '    },',
    '    onRead(event) {',
    "      if (event.characteristic === 'FFF0/FFF2') return Buffer.from([0x7E, event.state.counter]);",
    '    },',
    '  },',
    '};',
  ].join('\n');
}

const bytesOf = (value) => [...Buffer.from(value, 'base64')];

test('serve-profile --check validates --pack modules, reports hooks and rejects bad packs', async (context) => {
  const dir = await mkdtemp(join(tmpdir(), 'ble2wifi-cli-pack-check-'));
  context.after(() => rm(dir, { recursive: true, force: true }));
  const pack = join(dir, 'hook-pack.mjs');
  await writeFile(pack, cliPackSource());

  const ok = await runCli(['--check', '--pack', pack]);
  assert.equal(ok.code, 0, ok.stderr);
  assert.match(ok.stdout, /OK pack\.hook-demo — Pack 钩子演示（1 个服务 \/ 2 个特征）\[hooks: 2\]/);

  const mixed = await runCli(['--check', '--profile', example, '--pack', pack]);
  assert.equal(mixed.code, 0, mixed.stderr);
  assert.match(mixed.stdout, /OK custom\.sensor-demo/);
  assert.match(mixed.stdout, /OK pack\.hook-demo/);
  assert.equal(mixed.stdout.match(/^OK /gm).length, 2);
  assert.match(mixed.stdout, /\[hooks: 2\]/);

  const help = await runCli(['--help']);
  assert.equal(help.code, 0, help.stderr);
  assert.match(help.stdout, /--pack <file>/);

  const badName = join(dir, 'bad-hook-name.mjs');
  await writeFile(badName, cliPackSource().replace('onWrite(event)', 'onBogus(event)'));
  const nameResult = await runCli(['--check', '--pack', badName]);
  assert.equal(nameResult.code, 1);
  assert.match(nameResult.stderr, /bad-hook-name\.mjs/);
  assert.match(nameResult.stderr, /onBogus/);

  const badType = join(dir, 'bad-hook-type.mjs');
  await writeFile(badType, `export default { profile: ${JSON.stringify(cliPackProfile())}, hooks: { onWrite: 'not-a-function' } };`);
  const typeResult = await runCli(['--check', '--pack', badType]);
  assert.equal(typeResult.code, 1);
  assert.match(typeResult.stderr, /bad-hook-type\.mjs/);
  assert.match(typeResult.stderr, /hooks\.onWrite/);

  const badProfile = join(dir, 'bad-profile.mjs');
  await writeFile(badProfile, "export default { profile: { schemaVersion: 2, id: 'x', name: 'X' } };");
  const profileResult = await runCli(['--check', '--pack', badProfile]);
  assert.equal(profileResult.code, 1);
  assert.match(profileResult.stderr, /bad-profile\.mjs/);
  assert.match(profileResult.stderr, /校验失败/);

  const missingResult = await runCli(['--check', '--pack', join(dir, 'missing-pack.mjs')]);
  assert.equal(missingResult.code, 1);
  assert.match(missingResult.stderr, /missing-pack\.mjs/);
});

test('serve-profile --pack runs Pack hooks for WS reads and writes', async (context) => {
  const dir = await mkdtemp(join(tmpdir(), 'ble2wifi-cli-pack-run-'));
  context.after(() => rm(dir, { recursive: true, force: true }));
  const pack = join(dir, 'hook-pack.mjs');
  await writeFile(pack, cliPackSource());
  const server = await startCli(['--pack', pack]);
  context.after(() => server.close());
  const client = await connectClient(server.endpoint);
  context.after(() => client.socket.close());

  await client.request('scan.start', { scanId: 'pack-scan' });
  const advert = await client.waitEvent((event) => event.event === 'scan.result');
  assert.equal(advert.deviceId, PACK_DEVICE_ID);
  await client.request('scan.stop', { scanId: 'pack-scan' });
  await client.request('connect', { connectionId: 'c1', deviceId: advert.deviceId });

  const before = await client.request('read', { connectionId: 'c1', serviceUuid: 'FFF0', characteristicUuid: 'FFF2' });
  assert.deepEqual(bytesOf(before.value), [0x7E, 0x01], 'onRead hook returns state-backed bytes');
  await client.request('subscribe', { connectionId: 'c1', serviceUuid: 'FFF0', characteristicUuid: 'FFF1', enabled: true });
  await client.request('write', { connectionId: 'c1', serviceUuid: 'FFF0', characteristicUuid: 'FFF1',
    withResponse: true, value: Buffer.from([0x2A]).toString('base64') });
  const notification = await client.waitEvent((event) => event.event === 'notification');
  assert.deepEqual(bytesOf(notification.value), [0xE0, 0x2A], 'onWrite hook notifies with its computed value');
  const after = await client.request('read', { connectionId: 'c1', serviceUuid: 'FFF0', characteristicUuid: 'FFF2' });
  assert.deepEqual(bytesOf(after.value), [0x7E, 0x2A], 'onWrite state is visible to the next onRead');
  assert.match(server.stdout(), /Device: pack\.hook-demo — Pack 钩子演示.*\[hooks: 2\]/);
});

test('serve-profile mixes --profile and --pack devices and isolates the hooked pack from the JSON device', async (context) => {
  const dir = await mkdtemp(join(tmpdir(), 'ble2wifi-cli-pack-mix-'));
  context.after(() => rm(dir, { recursive: true, force: true }));
  const pack = join(dir, 'hook-pack.mjs');
  await writeFile(pack, cliPackSource());
  const server = await startCli(['--profile', example, '--pack', pack]);
  context.after(() => server.close());
  const client = await connectClient(server.endpoint);
  context.after(() => client.socket.close());

  await client.request('scan.start', { scanId: 'mix' });
  const first = await client.waitEvent((event) => event.event === 'scan.result');
  const second = await client.waitEvent((event) => event.event === 'scan.result');
  assert.deepEqual(new Set([first.deviceId, second.deviceId]),
    new Set(['6d2c1a90-5e4b-4c1e-9a71-3f8d2b6c4a10', PACK_DEVICE_ID]));
  await client.request('scan.stop', { scanId: 'mix' });

  await client.request('connect', { connectionId: 'json', deviceId: '6d2c1a90-5e4b-4c1e-9a71-3f8d2b6c4a10' });
  await client.request('connect', { connectionId: 'pack', deviceId: PACK_DEVICE_ID });
  // The JSON device uses its declarative rule only: write 01 32 sets temperature 50.
  const jsonBefore = await client.request('read', { connectionId: 'json', serviceUuid: 'FFE0', characteristicUuid: 'FFE3' });
  assert.deepEqual(bytesOf(jsonBefore.value), [24, 55]);
  await client.request('write', { connectionId: 'json', serviceUuid: 'FFE0', characteristicUuid: 'FFE2',
    withResponse: true, value: Buffer.from([0x01, 0x32]).toString('base64') });
  const jsonAfter = await client.request('read', { connectionId: 'json', serviceUuid: 'FFE0', characteristicUuid: 'FFE3' });
  assert.deepEqual(bytesOf(jsonAfter.value), [50, 55], 'JSON device keeps its own rule behaviour');

  // The hooked pack device runs its own hook path without affecting the JSON device.
  const packBefore = await client.request('read', { connectionId: 'pack', serviceUuid: 'FFF0', characteristicUuid: 'FFF2' });
  assert.deepEqual(bytesOf(packBefore.value), [0x7E, 0x01]);
  await client.request('subscribe', { connectionId: 'pack', serviceUuid: 'FFF0', characteristicUuid: 'FFF1', enabled: true });
  await client.request('write', { connectionId: 'pack', serviceUuid: 'FFF0', characteristicUuid: 'FFF1',
    withResponse: true, value: Buffer.from([0x2A]).toString('base64') });
  const note = await client.waitEvent((event) => event.event === 'notification');
  assert.deepEqual(bytesOf(note.value), [0xE0, 0x2A]);
  const packAfter = await client.request('read', { connectionId: 'pack', serviceUuid: 'FFF0', characteristicUuid: 'FFF2' });
  assert.deepEqual(bytesOf(packAfter.value), [0x7E, 0x2A]);
  const jsonStill = await client.request('read', { connectionId: 'json', serviceUuid: 'FFE0', characteristicUuid: 'FFE3' });
  assert.deepEqual(bytesOf(jsonStill.value), [50, 55], 'the hooked pack does not change the JSON device state');

  const deviceLines = server.stdout().split('\n').filter((line) => line.startsWith('Device:'));
  assert.equal(deviceLines.length, 2);
  assert.equal(deviceLines.filter((line) => line.includes('[hooks: 2]')).length, 1);
  assert.match(deviceLines.find((line) => line.includes('[hooks: 2]')), /pack\.hook-demo/);
});

test('serve-profile --pack exits 1 with the pack path for a bad pack', async (context) => {
  const dir = await mkdtemp(join(tmpdir(), 'ble2wifi-cli-pack-bad-'));
  context.after(() => rm(dir, { recursive: true, force: true }));
  const bad = join(dir, 'broken-pack.mjs');
  await writeFile(bad, 'export default { profile: { schemaVersion: 3, id: "x" } };');
  const result = await runCli(['--pack', bad]);
  assert.equal(result.code, 1);
  assert.match(result.stderr, /broken-pack\.mjs/);
  assert.match(result.stderr, /校验失败/);
});
