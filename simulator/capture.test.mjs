// Tests for ble2wifi-capture/v1: validation, DeviceProfile import, WS replay and CLI.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { WebSocketServer } from 'ws';
import Ajv2020 from 'ajv/dist/2020.js';
import {
  CAPTURE_FORMAT, CAPTURE_OPS, CAPTURE_VERSION, CaptureError,
  captureToProfile, replayCapture, validateCapture,
} from './capture.mjs';
import { compileProfile, deviceIdForId } from './profile.mjs';
import { startSimulator } from './server.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '..');
const exampleCapturePath = join(root, 'examples/custom-device/capture.json');
const exampleProfilePath = join(root, 'examples/custom-device/device-profile.json');
const cliPath = join(here, 'capture-cli.mjs');
const exampleCapture = JSON.parse(await readFile(exampleCapturePath, 'utf8'));
const exampleProfile = JSON.parse(await readFile(exampleProfilePath, 'utf8'));
const schema = JSON.parse(await readFile(join(here, 'device-profile-v3.schema.json'), 'utf8'));
const ajv = new Ajv2020({ allErrors: true, strict: false });
const validateProfileSchema = ajv.compile(schema);

const clone = (value) => structuredClone(value);
const WIRE = (short) => `0000${short.toLowerCase()}-0000-1000-8000-00805f9b34fb`;

function assertProfileSchema(label, profile) {
  if (!validateProfileSchema(profile)) {
    assert.fail(label + ' 未通过 device-profile-v3.schema.json：' + JSON.stringify(validateProfileSchema.errors?.slice(0, 5), null, 2));
  }
}

function withDiscover(services, extraSteps = [], fields = {}) {
  return {
    format: 'ble2wifi-capture',
    version: 1,
    name: fields.name ?? '测试抓包',
    ...(fields.peripheral === undefined ? {} : { peripheral: fields.peripheral }),
    steps: [
      { op: 'discover', fields: { connectionId: 'c1' }, result: { ok: true, services } },
      ...extraSteps,
    ],
  };
}

function expectInvalid(label, candidate, fragment) {
  assert.throws(() => validateCapture(candidate), (error) => {
    assert.ok(error instanceof CaptureError, label + '：应为 CaptureError');
    assert.equal(error.code, 'CAPTURE_INVALID', label + '：code');
    assert.ok(error.message.includes(fragment), label + '：message 应包含 ' + JSON.stringify(fragment) + '，实际：' + error.message);
    assert.ok(typeof error.path === 'string' && error.path.startsWith('capture'), label + '：path');
    return true;
  }, label);
}

function expectProfileFailure(label, fn, fragment) {
  assert.throws(fn, (error) => {
    assert.ok(error instanceof CaptureError, label + '：应为 CaptureError');
    assert.equal(error.code, 'CAPTURE_PROFILE', label + '：code');
    assert.ok(error.message.includes(fragment), label + '：message 应包含 ' + JSON.stringify(fragment) + '，实际：' + error.message);
    return true;
  }, label);
}

async function startExampleServer(options = {}) {
  const server = startSimulator({ host: '127.0.0.1', port: 0, device: options.device ?? exampleProfile, ...options });
  await once(server, 'listening');
  const url = `ws://127.0.0.1:${server.address().port}/ble`;
  return { server, url };
}

async function closeServer(server) {
  await new Promise((resolveClose) => server.close(() => resolveClose()));
}

async function withExampleServer(fn, options = {}) {
  const started = await startExampleServer(options);
  try { return await fn(started); }
  finally { await closeServer(started.server); }
}

function runCli(args, options = {}) {
  return new Promise((resolveRun, rejectRun) => {
    const child = spawn(process.execPath, [options.entry ?? cliPath, ...args], { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => { stdout += chunk; });
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    const timer = setTimeout(() => { child.kill('SIGKILL'); rejectRun(new Error('CLI timeout：' + args.join(' '))); }, options.timeout ?? 15000);
    child.once('exit', (code, signal) => { clearTimeout(timer); resolveRun({ code, signal, stdout, stderr }); });
  });
}

async function tempDir(t) {
  const dir = await mkdtemp(join(tmpdir(), 'ble2wifi-capture-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

// ---------------------------------------------------------------------------
// validateCapture
// ---------------------------------------------------------------------------

test('validateCapture: example capture passes and returns a normalized copy without mutating the input', () => {
  assert.equal(CAPTURE_FORMAT, 'ble2wifi-capture');
  assert.equal(CAPTURE_VERSION, 1);
  assert.ok(CAPTURE_OPS.includes('scan.start'));
  assert.ok(CAPTURE_OPS.includes('disconnect'));
  const before = JSON.stringify(exampleCapture);
  const normalized = validateCapture(exampleCapture);
  assert.equal(JSON.stringify(exampleCapture), before, '不得修改入参');
  assert.notEqual(normalized, exampleCapture);
  assert.deepEqual(normalized, exampleCapture);
  assert.deepEqual(normalized.steps.map((step) => step.op), ['scan.start', 'connect', 'discover', 'read', 'read', 'write', 'read', 'disconnect']);
  assert.equal(normalized.steps[0].events[0].name, 'Custom-Sensor');
});

test('validateCapture: rejects invalid top-level fields and peripheral', () => {
  expectInvalid('null', null, '必须为 JSON 对象');
  expectInvalid('数组', [], '必须为 JSON 对象');
  const noFormat = clone(exampleCapture); delete noFormat.format;
  expectInvalid('缺 format', noFormat, 'capture.format');
  expectInvalid('format 错误', { ...clone(exampleCapture), format: 'ble2wifi-capture/v2' }, 'capture.format');
  const noVersion = clone(exampleCapture); delete noVersion.version;
  expectInvalid('缺 version', noVersion, 'capture.version');
  expectInvalid('version 错误', { ...clone(exampleCapture), version: 2 }, 'capture.version');
  const noName = clone(exampleCapture); delete noName.name;
  expectInvalid('缺 name', noName, 'capture.name');
  expectInvalid('空 name', { ...clone(exampleCapture), name: '   ' }, 'capture.name');
  expectInvalid('过长 name', { ...clone(exampleCapture), name: 'x'.repeat(65) }, 'capture.name');
  expectInvalid('steps 缺失', { ...clone(exampleCapture), steps: undefined }, 'capture.steps');
  expectInvalid('steps 为空', { ...clone(exampleCapture), steps: [] }, 'capture.steps');
  expectInvalid('未知顶层字段', { ...clone(exampleCapture), extra: 1 }, '不支持的字段');
  expectInvalid('peripheral 非对象', { ...clone(exampleCapture), peripheral: null }, 'capture.peripheral');
  expectInvalid('peripheral.name 为空', { ...clone(exampleCapture), peripheral: { name: ' ' } }, 'capture.peripheral.name');
  expectInvalid('peripheral.address 非法', { ...clone(exampleCapture), peripheral: { address: 'nope' } }, 'capture.peripheral.address');
  expectInvalid('peripheral.deviceId 非法', { ...clone(exampleCapture), peripheral: { deviceId: 'nope' } }, 'capture.peripheral.deviceId');
  expectInvalid('peripheral 未知字段', { ...clone(exampleCapture), peripheral: { rssi: -1 } }, '不支持的字段');
});

test('validateCapture: rejects invalid step / fields / result / events', () => {
  expectInvalid('step 非对象', { ...clone(exampleCapture), steps: [null] }, 'capture.steps[0]');
  expectInvalid('step 未知字段', { ...clone(exampleCapture), steps: [{ op: 'discover', what: 1 }] }, '不支持的字段');
  expectInvalid('缺少 op', { ...clone(exampleCapture), steps: [{ result: { ok: true } }] }, 'capture.steps[0].op');
  expectInvalid('未知 op', { ...clone(exampleCapture), steps: [{ op: 'tickle' }] }, '不支持的操作');
  expectInvalid('fields 非对象', { ...clone(exampleCapture), steps: [{ op: 'discover', fields: [] }] }, 'capture.steps[0].fields');
  expectInvalid('fields 保留键', { ...clone(exampleCapture), steps: [{ op: 'discover', fields: { id: 'x' } }] }, '不能包含协议保留字段');
  expectInvalid('result 非对象', { ...clone(exampleCapture), steps: [{ op: 'discover', result: [] }] }, 'capture.steps[0].result');
  expectInvalid('result 缺 ok', { ...clone(exampleCapture), steps: [{ op: 'discover', result: { value: 'AA==' } }] }, 'capture.steps[0].result.ok');
  expectInvalid('result.ok 非布尔', { ...clone(exampleCapture), steps: [{ op: 'discover', result: { ok: 'true' } }] }, 'capture.steps[0].result.ok');
  expectInvalid('events 非数组', { ...clone(exampleCapture), steps: [{ op: 'discover', events: {} }] }, 'capture.steps[0].events');
  expectInvalid('event 非对象', { ...clone(exampleCapture), steps: [{ op: 'discover', events: ['x'] }] }, 'capture.steps[0].events[0]');
  expectInvalid('event 缺名称', { ...clone(exampleCapture), steps: [{ op: 'discover', events: [{ value: 'x' }] }] }, 'capture.steps[0].events[0].event');
  expectInvalid('fields 含 NaN', { ...clone(exampleCapture), steps: [{ op: 'discover', fields: { value: Number.NaN } }] }, '必须为有限数字');
  expectInvalid('fields 含函数', { ...clone(exampleCapture), steps: [{ op: 'discover', fields: { fn: () => 1 } }] }, '必须为 JSON 值');
  const minimal = { format: 'ble2wifi-capture', version: 1, name: ' 最小抓包 ', steps: [{ op: 'scan.start', fields: { scanId: 's' } }] };
  const normalized = validateCapture(minimal);
  assert.equal(normalized.name, '最小抓包');
  assert.deepEqual(normalized.steps, [{ op: 'scan.start', fields: { scanId: 's' } }]);
});

// ---------------------------------------------------------------------------
// captureToProfile
// ---------------------------------------------------------------------------

test('captureToProfile: example capture produces a compilable DeviceProfile v3 draft (3 FFE characteristics)', () => {
  const before = JSON.stringify(exampleCapture);
  const draft = captureToProfile(exampleCapture);
  assert.equal(JSON.stringify(exampleCapture), before, '不得修改入参');
  assert.equal(draft.schemaVersion, 3);
  assert.equal(draft.id, 'custom-sensor');
  assert.equal(draft.name, exampleCapture.name);
  assert.ok(draft.description.includes('ble2wifi-capture'));
  assert.deepEqual(draft.state, {});
  assert.deepEqual(draft.behavior, {});
  assert.equal(draft.peripheral.deviceId, exampleProfile.peripheral.deviceId);
  assert.equal(draft.peripheral.address, '02:00:00:00:00:A0');
  assert.equal(draft.peripheral.name, 'Custom-Sensor');
  assert.equal(draft.peripheral.rssi, -52);
  assert.equal(draft.peripheral.manufacturerData, '3412A0B0');
  assert.deepEqual(draft.peripheral.serviceData, [{ uuid: WIRE('FFE0'), hex: '01' }]);
  assert.equal(draft.peripheral.txPower, -4);
  assert.deepEqual(draft.options, { mtu: 64, maxWriteLength: 64 });
  assert.equal(draft.gatt.services.length, 1);
  const [service] = draft.gatt.services;
  assert.equal(service.uuid, WIRE('FFE0'));
  assert.deepEqual(service.characteristics.map((characteristic) => characteristic.uuid), [WIRE('FFE1'), WIRE('FFE2'), WIRE('FFE3')]);
  const [ffe1, ffe2, ffe3] = service.characteristics;
  assert.deepEqual(ffe1.properties, ['read', 'notify']);
  assert.equal(ffe1.value, '01 18 37 00');
  assert.deepEqual(ffe1.descriptors, [{ uuid: WIRE('2901'), value: '', readable: true, writable: false }]);
  assert.deepEqual(ffe2.properties, ['writeWithoutResponse', 'write']);
  assert.equal(ffe2.value, '');
  assert.equal(Object.hasOwn(ffe2, 'descriptors'), false);
  assert.deepEqual(ffe3.properties, ['read']);
  assert.equal(ffe3.value, '1A 37');
  assertProfileSchema('captureToProfile(example)', draft);
  const compiled = compileProfile(draft);
  assert.equal(compiled.characteristics.size, 3);
  assert.ok(compiled.characteristics.has(WIRE('FFE0') + '/' + WIRE('FFE1')));
  assert.ok(compiled.characteristics.has(WIRE('FFE0') + '/' + WIRE('FFE2')));
  assert.ok(compiled.characteristics.has(WIRE('FFE0') + '/' + WIRE('FFE3')));
});

test('captureToProfile: properties bitmask and property-name arrays map to canonical property names', () => {
  const services = [{
    uuid: 'FFF0',
    characteristics: [
      { uuid: 'FFF1', properties: 0x3e },
      { uuid: 'FFF2', properties: ['notify', 'read', 'indicate'] },
      { uuid: 'FFF3', properties: ['write', 'writeWithoutResponse'] },
      { uuid: 'FFF4', properties: 0x02 },
    ],
  }];
  const draft = captureToProfile(withDiscover(services));
  const characteristics = draft.gatt.services[0].characteristics;
  assert.deepEqual(characteristics[0].properties, ['read', 'writeWithoutResponse', 'write', 'notify', 'indicate']);
  assert.deepEqual(characteristics[1].properties, ['read', 'notify', 'indicate']);
  assert.deepEqual(characteristics[2].properties, ['writeWithoutResponse', 'write']);
  assert.deepEqual(characteristics[3].properties, ['read']);
  compileProfile(draft);
});

test('captureToProfile: skips 2902 CCCD and keeps readable/writable and empty value for other descriptors', () => {
  const services = [{
    uuid: 'FFF0',
    characteristics: [{
      uuid: 'FFF1',
      properties: ['read'],
      descriptors: [
        { uuid: WIRE('2902'), readable: true, writable: true },
        { uuid: '2901', readable: true, writable: false },
        { uuid: 'FF01', readable: false, writable: true, value: 'AAAA' },
        { uuid: 'FF02' },
      ],
    }],
  }];
  const draft = captureToProfile(withDiscover(services));
  const descriptors = draft.gatt.services[0].characteristics[0].descriptors;
  assert.equal(descriptors.length, 3);
  assert.ok(!descriptors.some((descriptor) => descriptor.uuid === WIRE('2902')));
  assert.deepEqual(descriptors[0], { uuid: WIRE('2901'), value: '', readable: true, writable: false });
  assert.deepEqual(descriptors[1], { uuid: WIRE('FF01'), value: '', readable: false, writable: true });
  assert.deepEqual(descriptors[2], { uuid: WIRE('FF02'), value: '', readable: true, writable: false });
  compileProfile(draft);
});

test('captureToProfile: characteristic value comes from the last read or notification event value', () => {
  const services = [{
    uuid: WIRE('FFF0'),
    characteristics: [
      { uuid: WIRE('FFF1'), properties: ['read', 'notify'] },
      { uuid: WIRE('FFF2'), properties: ['read', 'notify'] },
      { uuid: WIRE('FFF3'), properties: ['read'] },
      { uuid: WIRE('FFF4'), properties: ['read'] },
    ],
  }];
  const steps = [
    {
      op: 'read', fields: { connectionId: 'c1', serviceUuid: WIRE('FFF0'), characteristicUuid: WIRE('FFF1') },
      result: { ok: true, value: 'AQ==' },
      events: [{ event: 'notification', serviceUuid: WIRE('FFF0'), characteristicUuid: WIRE('FFF1'), value: 'Ag==' }],
    },
    { op: 'read', fields: { connectionId: 'c1', serviceUuid: 'FFF0', characteristicUuid: 'FFF1' }, result: { ok: true, value: 'Aw==' } },
    { op: 'read', fields: { connectionId: 'c1', serviceUuid: WIRE('FFF0'), characteristicUuid: WIRE('FFF2') }, result: { ok: true, value: 'BA==' } },
    {
      op: 'read', fields: { connectionId: 'c1', serviceUuid: WIRE('FFF0'), characteristicUuid: WIRE('FFF4') },
      result: { ok: true, value: '' },
      events: [{ event: 'notification', characteristicUuid: WIRE('FFF3'), value: 'BQ==' }],
    },
  ];
  const draft = captureToProfile(withDiscover(services, steps));
  const characteristics = draft.gatt.services[0].characteristics;
  assert.equal(characteristics[0].value, '03');
  assert.equal(characteristics[1].value, '04');
  assert.equal(characteristics[2].value, '05');
  assert.equal(characteristics[3].value, '');
  compileProfile(draft);
});

test('captureToProfile: throws friendly errors for malformed discover data', () => {
  const withoutDiscover = clone(exampleCapture);
  withoutDiscover.steps = withoutDiscover.steps.filter((step) => step.op !== 'discover');
  expectProfileFailure('无 discover', () => captureToProfile(withoutDiscover), '需要带 result.services 的 discover 步骤');
  expectProfileFailure('空 services', () => captureToProfile(withDiscover([])), 'result.services 为空');
  expectProfileFailure('service 缺 characteristics', () => captureToProfile(withDiscover([{ uuid: 'FFF0' }])), 'characteristics 必须为数组');
  expectProfileFailure('properties 未知位', () => captureToProfile(withDiscover([{ uuid: 'FFF0', characteristics: [{ uuid: 'FFF1', properties: 0x40 }] }])), '不支持的特征属性位');
  expectProfileFailure('properties 为 0', () => captureToProfile(withDiscover([{ uuid: 'FFF0', characteristics: [{ uuid: 'FFF1', properties: 0 }] }])), '位掩码为空');
  expectProfileFailure('properties 空数组', () => captureToProfile(withDiscover([{ uuid: 'FFF0', characteristics: [{ uuid: 'FFF1', properties: [] }] }])), '至少包含一个特征属性');
  expectProfileFailure('properties 未知属性名', () => captureToProfile(withDiscover([{ uuid: 'FFF0', characteristics: [{ uuid: 'FFF1', properties: ['bogus'] }] }])), '不支持的特征属性');
  expectProfileFailure('properties 类型错误', () => captureToProfile(withDiscover([{ uuid: 'FFF0', characteristics: [{ uuid: 'FFF1', properties: 'read' }] }])), '必须为数值位掩码');
  expectProfileFailure('descriptor 非法', () => captureToProfile(withDiscover([{ uuid: 'FFF0', characteristics: [{ uuid: 'FFF1', properties: ['read'], descriptors: {} }] }])), 'descriptors 必须为数组');
  const badBase64 = withDiscover([{ uuid: 'FFF0', characteristics: [{ uuid: 'FFF1', properties: ['read'] }] }], [
    { op: 'read', fields: { serviceUuid: 'FFF0', characteristicUuid: 'FFF1' }, result: { ok: true, value: '%%%' } },
  ]);
  expectProfileFailure('read value 非 base64', () => captureToProfile(badBase64), '不是有效 base64');
  const duplicateService = withDiscover([{ uuid: 'FFF0', characteristics: [] }, { uuid: 'FFF0', characteristics: [] }]);
  expectProfileFailure('重复 service', () => captureToProfile(duplicateService), '未通过 compileProfile 校验');
});

test('captureToProfile: peripheral comes from capture.peripheral or scan.result, options can override', () => {
  const noPeripheral = clone(exampleCapture); delete noPeripheral.peripheral;
  const fromScan = captureToProfile(noPeripheral);
  assert.equal(fromScan.peripheral.name, 'Custom-Sensor');
  assert.equal(fromScan.peripheral.address, '02:00:00:00:00:A0');
  assert.equal(fromScan.peripheral.deviceId, exampleProfile.peripheral.deviceId);
  assert.equal(fromScan.peripheral.rssi, -52);
  assert.equal(fromScan.id, 'custom-sensor');
  compileProfile(fromScan);

  const overridden = captureToProfile(exampleCapture, {
    id: 'custom.sensor-demo', name: '我的抓包设备', address: '02:00:00:00:00:B1', deviceId: '11111111-2222-4333-8444-555555555555',
  });
  assert.equal(overridden.id, 'custom.sensor-demo');
  assert.equal(overridden.name, '我的抓包设备');
  assert.equal(overridden.peripheral.address, '02:00:00:00:00:B1');
  assert.equal(overridden.peripheral.deviceId, '11111111-2222-4333-8444-555555555555');
  assert.equal(overridden.peripheral.name, 'Custom-Sensor');
  assertProfileSchema('捕获 options 覆盖后', overridden);
  compileProfile(overridden);

  const precedence = clone(exampleCapture);
  precedence.peripheral = { name: 'Capture-Name', address: '02:00:00:00:00:C2', deviceId: '22222222-2222-4333-8444-555555555555' };
  const p2 = captureToProfile(precedence);
  assert.equal(p2.peripheral.name, 'Capture-Name');
  assert.equal(p2.peripheral.address, '02:00:00:00:00:C2');
  assert.equal(p2.peripheral.deviceId, '22222222-2222-4333-8444-555555555555');
  assert.equal(p2.peripheral.rssi, -52, 'scan.result 的其它广播字段仍可带入');
  compileProfile(p2);
});

test('captureToProfile: derives deviceIdForId(id) and a valid MAC when peripheral is missing', () => {
  const bare = clone(exampleCapture);
  delete bare.peripheral;
  delete bare.steps[0].events;
  const draft = captureToProfile(bare);
  assert.equal(draft.id, 'custom-sensor');
  assert.equal(draft.peripheral.deviceId, deviceIdForId('custom-sensor'));
  assert.match(draft.peripheral.address, /^(?:[0-9A-F]{2}:){5}[0-9A-F]{2}$/);
  assert.notEqual(draft.peripheral.address, '02:00:00:00:00:A0');
  assert.equal(draft.peripheral.name, bare.name);
  compileProfile(draft);

  const withId = captureToProfile(bare, { id: 'custom.only-id' });
  assert.equal(withId.id, 'custom.only-id');
  assert.equal(withId.peripheral.deviceId, deviceIdForId('custom.only-id'));
  compileProfile(withId);

  const cjk = captureToProfile({ format: 'ble2wifi-capture', version: 1, name: '温湿度抓包', steps: [{ op: 'discover', result: { ok: true, services: [{ uuid: 'FFF0', characteristics: [{ uuid: 'FFF1', properties: ['read'] }] }] } }] });
  assert.match(cjk.id, /^[a-z0-9][a-z0-9._-]{0,63}$/);
  compileProfile(cjk);
});

test('captureToProfile: copies connect mtu/maxWriteLength into options and ignores out-of-range values', () => {
  assert.deepEqual(captureToProfile(exampleCapture).options, { mtu: 64, maxWriteLength: 64 });
  const none = clone(exampleCapture); none.steps[1].result = { ok: true };
  const noOptions = captureToProfile(none);
  assert.equal(Object.hasOwn(noOptions, 'options'), false);
  compileProfile(noOptions);
  const invalid = clone(exampleCapture); invalid.steps[1].result = { ok: true, mtu: 1000, maxWriteLength: 0 };
  assert.equal(Object.hasOwn(captureToProfile(invalid), 'options'), false);
  const mixed = clone(exampleCapture); mixed.steps[1].result = { ok: true, mtu: 23, maxWriteLength: 9999 };
  assert.deepEqual(captureToProfile(mixed).options, { mtu: 23 });
});

test('captureToProfile: options validation and errors', () => {
  expectProfileFailure('未知 options 字段', () => captureToProfile(exampleCapture, { foo: 1 }), '不支持的字段');
  expectProfileFailure('非法 id', () => captureToProfile(exampleCapture, { id: 'Bad ID' }), '未通过 compileProfile 校验');
  expectProfileFailure('非法 address', () => captureToProfile(exampleCapture, { address: 'nope' }), '合法 MAC 地址');
  expectProfileFailure('非法 deviceId', () => captureToProfile(exampleCapture, { deviceId: 'nope' }), '合法 UUID');
  expectProfileFailure('过长 name', () => captureToProfile(exampleCapture, { name: 'x'.repeat(65) }), '1–64 个字符');
});

// ---------------------------------------------------------------------------
// replayCapture
// ---------------------------------------------------------------------------

test('replayCapture: example capture replays against the example DeviceProfile', async () => {
  await withExampleServer(async ({ server, url }) => {
    const summary = await replayCapture({ capture: exampleCapture, url });
    assert.equal(summary.ok, true);
    assert.equal(summary.name, exampleCapture.name);
    assert.equal(summary.url, url);
    assert.equal(summary.stepCount, 8);
    assert.equal(summary.resultChecks, 8);
    assert.equal(summary.eventChecks, 1);
    assert.equal(summary.unmatchedEvents, 0);
    assert.equal(summary.steps.length, 8);
    assert.deepEqual(summary.steps.map((step) => step.op), exampleCapture.steps.map((step) => step.op));
    assert.equal(summary.steps[0].eventsMatched, 1);
    assert.ok(summary.steps.every((step) => step.resultChecked === true));
    assert.equal(typeof summary.elapsedMs, 'number');
    assert.equal(server.deviceState().temperature, 26);
    assert.equal(server.deviceState().humidity, 55);
  });
});

test('replayCapture: endpoint accepts a URL or a startSimulator server object', async () => {
  await withExampleServer(async ({ url }) => {
    const summary = await replayCapture({ capture: exampleCapture, endpoint: url });
    assert.equal(summary.ok, true);
  });
  await withExampleServer(async ({ server }) => {
    const summary = await replayCapture({ capture: exampleCapture, endpoint: server });
    assert.equal(summary.ok, true);
    assert.equal(summary.stepCount, 8);
  });
});

test('replayCapture: passes with a correct Bearer token and fails clearly when missing or wrong', async () => {
  await withExampleServer(async ({ url }) => {
    const summary = await replayCapture({ capture: exampleCapture, endpoint: url, token: 'top-secret' });
    assert.equal(summary.ok, true);
  }, { bearerToken: 'top-secret' });
  await withExampleServer(async ({ server, url }) => {
    await assert.rejects(replayCapture({ capture: exampleCapture, endpoint: url }), (error) => {
      assert.ok(error instanceof CaptureError);
      assert.equal(error.code, 'REPLAY_CONNECTION');
      assert.ok(error.message.includes('连接 WebSocket 失败'));
      assert.ok(error.message.includes('401'));
      assert.ok(error.message.includes('Bearer token'));
      return true;
    });
    await assert.rejects(replayCapture({ capture: exampleCapture, endpoint: url, token: 'wrong' }), (error) => error.code === 'REPLAY_CONNECTION');
    assert.equal(server.deviceState().temperature, 24, '鉴权失败不应改动设备状态');
  }, { bearerToken: 'top-secret' });
});

test('replayCapture: result subset mismatch throws a CaptureError with step info', async () => {
  await withExampleServer(async ({ url }) => {
    const bad = clone(exampleCapture);
    bad.steps[4].result.value = 'AAA=';
    await assert.rejects(replayCapture({ capture: bad, url }), (error) => {
      assert.ok(error instanceof CaptureError);
      assert.equal(error.code, 'REPLAY_RESULT_MISMATCH');
      assert.equal(error.stepIndex, 4);
      assert.equal(error.op, 'read');
      assert.equal(error.path, '$.value');
      assert.equal(error.expected, 'AAA=');
      assert.equal(error.actual, 'ARg3AA==');
      assert.ok(error.message.includes('第 5 步（read）'));
      assert.ok(error.message.includes('不匹配'));
      return true;
    });
  });
});

test('replayCapture: event subset mismatch times out and reports same-name differences', async () => {
  await withExampleServer(async ({ url }) => {
    const bad = clone(exampleCapture);
    bad.steps[0].events[0].name = 'Other-Sensor';
    await assert.rejects(replayCapture({ capture: bad, url, timeoutMs: 200 }), (error) => {
      assert.ok(error instanceof CaptureError);
      assert.equal(error.code, 'REPLAY_EVENT_TIMEOUT');
      assert.equal(error.stepIndex, 0);
      assert.equal(error.op, 'scan.start');
      assert.equal(error.path, '$.name');
      assert.equal(error.expected, 'Other-Sensor');
      assert.equal(error.actual, 'Custom-Sensor');
      assert.ok(error.message.includes('等待第 1 个事件 scan.result 超时'));
      assert.ok(error.message.includes('字段不匹配'));
      return true;
    });
  });
});

test('replayCapture: waiting for an undeclared notification times out with a clear error', async () => {
  await withExampleServer(async ({ url }) => {
    const waitNotification = clone(exampleCapture);
    waitNotification.steps[3].events = [{ event: 'notification', characteristicUuid: WIRE('FFE1') }];
    await assert.rejects(replayCapture({ capture: waitNotification, url, timeoutMs: 150 }), (error) => {
      assert.equal(error.code, 'REPLAY_EVENT_TIMEOUT');
      assert.equal(error.stepIndex, 3);
      assert.equal(error.op, 'read');
      assert.ok(error.message.includes('notification'));
      assert.ok(error.message.includes('超时'));
      assert.ok(error.message.includes('第 4 步（read）'));
      return true;
    });
  });
});

test('replayCapture: buffers events that arrive early and undeclared events do not block', async (t) => {
  const wss = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  await once(wss, 'listening');
  const received = [];
  const sockets = new Set();
  wss.on('connection', (socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    socket.on('message', (raw) => {
      const request = JSON.parse(String(raw));
      received.push(request);
      if (request.op === 'scan.start') {
        socket.send(JSON.stringify({ v: 1, kind: 'event', event: 'scan.result', name: 'Early-Bird', extra: true }));
        socket.send(JSON.stringify({ v: 1, kind: 'event', event: 'scan.result', name: 'Another-Device' }));
        socket.send(JSON.stringify({ v: 1, kind: 'result', id: request.id, ok: true, scanId: 'early-scan' }));
      } else if (request.op === 'scan.stop') {
        socket.send(JSON.stringify({ v: 1, kind: 'result', id: request.id, ok: true }));
      }
    });
  });
  t.after(async () => {
    for (const socket of sockets) socket.terminate();
    await new Promise((resolveClose) => wss.close(() => resolveClose()));
  });
  const url = `ws://127.0.0.1:${wss.address().port}/ble`;
  const capture = {
    format: 'ble2wifi-capture', version: 1, name: '提前事件与缓冲',
    steps: [
      { op: 'scan.start', fields: { scanId: 'early-scan' }, result: { ok: true }, events: [{ event: 'scan.result', name: 'Early-Bird' }] },
      { op: 'scan.stop', fields: { scanId: 'early-scan' }, result: { ok: true } },
    ],
  };
  const summary = await replayCapture({ capture, url });
  assert.equal(summary.eventChecks, 1);
  assert.equal(summary.unmatchedEvents, 1);
  assert.equal(received.length, 2);
  for (const frame of received) {
    assert.equal(frame.v, 1);
    assert.equal(frame.kind, 'request');
    assert.equal(typeof frame.id, 'string');
    assert.ok(frame.id.length > 0);
  }
  assert.notEqual(received[0].id, received[1].id);
  assert.equal(received[0].op, 'scan.start');
  assert.equal(received[0].scanId, 'early-scan');
  assert.equal(received[1].op, 'scan.stop');
});

test('replayCapture: steps without result wait for a successful result; unexpected failures report an error', async () => {
  await withExampleServer(async ({ url }) => {
    const bare = clone(exampleCapture);
    for (const step of bare.steps) delete step.result;
    const summary = await replayCapture({ capture: bare, url });
    assert.equal(summary.resultChecks, 0);
    assert.equal(summary.stepCount, 8);
    assert.equal(summary.eventChecks, 1);
  });
  await withExampleServer(async ({ url }) => {
    const failing = {
      format: 'ble2wifi-capture', version: 1, name: '读取不可读特征',
      steps: [
        { op: 'connect', fields: { connectionId: 'c1', deviceId: exampleProfile.peripheral.deviceId } },
        { op: 'read', fields: { connectionId: 'c1', serviceUuid: 'FFE0', characteristicUuid: 'FFE2' } },
      ],
    };
    await assert.rejects(replayCapture({ capture: failing, url }), (error) => {
      assert.equal(error.code, 'REPLAY_UNEXPECTED_RESULT');
      assert.equal(error.stepIndex, 1);
      assert.equal(error.op, 'read');
      assert.ok(error.message.includes('第 2 步（read）'));
      assert.ok(error.message.includes('返回失败'));
      assert.ok(error.message.includes('Characteristic is not readable'));
      return true;
    });
  });
});

test('replayCapture: supports subset comparison for expected failures result: { ok:false }', async () => {
  const withFailure = clone(exampleCapture);
  withFailure.steps.splice(7, 0, {
    op: 'read',
    fields: { connectionId: 'c1', serviceUuid: 'FFE0', characteristicUuid: 'FFE2' },
    result: { ok: false, error: 'Characteristic is not readable', gattStatus: 2 },
  });
  await withExampleServer(async ({ url }) => {
    const summary = await replayCapture({ capture: withFailure, url });
    assert.equal(summary.stepCount, 9);
    assert.equal(summary.resultChecks, 9);
  });
  await withExampleServer(async ({ url }) => {
    const wrong = clone(withFailure);
    wrong.steps[7].result = { ok: true };
    await assert.rejects(replayCapture({ capture: wrong, url }), (error) => {
      assert.equal(error.code, 'REPLAY_RESULT_MISMATCH');
      assert.equal(error.stepIndex, 7);
      assert.equal(error.path, '$.ok');
      assert.equal(error.expected, true);
      assert.equal(error.actual, false);
      return true;
    });
  });
});

test('replayCapture: options and capture validation errors are clear', async () => {
  await assert.rejects(replayCapture({ capture: { format: 'x' } }), (error) => error.code === 'CAPTURE_INVALID' && error.message.includes('capture.format'));
  await assert.rejects(replayCapture({ capture: exampleCapture }), (error) => error.code === 'REPLAY_OPTIONS' && error.message.includes('options.url'));
  await assert.rejects(replayCapture({ capture: exampleCapture, url: 'http://127.0.0.1:1/ble' }), (error) => error.code === 'REPLAY_OPTIONS' && error.message.includes('ws:// 或 wss://'));
  await assert.rejects(replayCapture({ capture: exampleCapture, url: 'ws://127.0.0.1:1/ble', timeoutMs: 0 }), (error) => error.code === 'REPLAY_OPTIONS' && error.message.includes('timeoutMs'));
  await assert.rejects(replayCapture({ capture: exampleCapture, url: 'ws://127.0.0.1:1/ble', timeoutMs: 100, token: '' }), (error) => error.code === 'REPLAY_OPTIONS' && error.message.includes('token'));
  await assert.rejects(replayCapture({ capture: exampleCapture, url: 'ws://not a valid url' }), (error) => error.code === 'REPLAY_OPTIONS' && error.message.includes('WS 地址无效'));
  // Scheme-less hostnames (not just numeric IPs) must receive the documented ws:// default.
  for (const [input, expected] of [['localhost:1', 'ws://localhost:1/ble'], ['devbox.invalid:1', 'ws://devbox.invalid:1/ble']]) {
    await assert.rejects(replayCapture({ capture: exampleCapture, url: input, timeoutMs: 500 }), (error) => {
      assert.equal(error.code, 'REPLAY_CONNECTION', input + ': ' + error.code);
      assert.ok(error.message.includes(expected), error.message);
      return true;
    });
  }
});

test('replayCapture: gives a clear connection error when the connection is refused', async () => {
  const probe = createServer();
  await new Promise((resolveListen) => probe.listen(0, '127.0.0.1', resolveListen));
  const port = probe.address().port;
  await new Promise((resolveCloseProbe) => probe.close(() => resolveCloseProbe()));
  const url = `ws://127.0.0.1:${port}/ble`;
  await assert.rejects(replayCapture({ capture: exampleCapture, url, timeoutMs: 800 }), (error) => {
    assert.equal(error.code, 'REPLAY_CONNECTION');
    assert.ok(error.message.includes('连接 WebSocket 失败'));
    assert.ok(error.message.includes(url));
    return true;
  });
});

// ---------------------------------------------------------------------------
// capture-cli.mjs (subprocess)
// ---------------------------------------------------------------------------

test('CLI import: --id/--name override and write a compilable profile JSON', async (t) => {
  const dir = await tempDir(t);
  const out = join(dir, 'capture-profile.json');
  const result = await runCli(['import', '--capture', exampleCapturePath, '--out', out, '--id', 'custom.sensor-demo', '--name', '抓包导入示例']);
  assert.equal(result.code, 0, result.stderr);
  assert.ok(result.stdout.includes('OK:'));
  assert.ok(result.stdout.includes('custom.sensor-demo'));
  assert.ok(result.stdout.includes('3 个特征'));
  assert.ok(result.stdout.includes('mtu=64'));
  const profile = JSON.parse(await readFile(out, 'utf8'));
  assert.equal(profile.id, 'custom.sensor-demo');
  assert.equal(profile.name, '抓包导入示例');
  assert.equal(profile.gatt.services[0].characteristics.length, 3);
  assert.equal(profile.gatt.services[0].characteristics[2].value, '1A 37');
  assertProfileSchema('CLI import', profile);
  const compiled = compileProfile(profile);
  assert.equal(compiled.characteristics.size, 3);
});

test('CLI import: default id/name; invalid capture exits 1; argument error exits 2', async (t) => {
  const dir = await tempDir(t);
  const out = join(dir, 'default-profile.json');
  const ok = await runCli(['import', '--capture', exampleCapturePath, '--out', out]);
  assert.equal(ok.code, 0, ok.stderr);
  const profile = JSON.parse(await readFile(out, 'utf8'));
  assert.equal(profile.id, 'custom-sensor');
  assert.equal(profile.name, exampleCapture.name);
  compileProfile(profile);

  const badCapture = join(dir, 'bad-capture.json');
  await writeFile(badCapture, JSON.stringify({ format: 'ble2wifi-capture', version: 1, name: '坏抓包', steps: [{ op: 'read', result: { ok: 'yes' } }] }));
  const badOut = join(dir, 'should-not-exist.json');
  const bad = await runCli(['import', '--capture', badCapture, '--out', badOut]);
  assert.equal(bad.code, 1);
  assert.ok(bad.stderr.includes('FAIL'));
  assert.ok(bad.stderr.includes('steps[0].result.ok'));
  await assert.rejects(readFile(badOut), (error) => error.code === 'ENOENT');

  const badJson = join(dir, 'bad.json');
  await writeFile(badJson, '{ not json');
  const parseFail = await runCli(['import', '--capture', badJson, '--out', out]);
  assert.equal(parseFail.code, 1);
  assert.ok(parseFail.stderr.includes('不是有效 JSON'));

  const missingOut = await runCli(['import', '--capture', exampleCapturePath]);
  assert.equal(missingOut.code, 2);
  assert.ok(missingOut.stderr.includes('--out'));
  const unknown = await runCli(['import', '--capture', exampleCapturePath, '--out', out, '--bogus']);
  assert.equal(unknown.code, 2);
  assert.ok(unknown.stderr.includes('未知选项'));
});

test('CLI replay --profile: starts an in-process simulator, replays, and prints PASS / --verbose', async () => {
  const result = await runCli(['replay', '--capture', exampleCapturePath, '--profile', exampleProfilePath, '--verbose'], { timeout: 20000 });
  assert.equal(result.code, 0, result.stderr);
  assert.ok(result.stdout.includes('PASS: 回放通过'));
  assert.ok(result.stdout.includes('8 步'));
  assert.ok(result.stdout.includes('[1/8] scan.start'));
  assert.ok(result.stdout.includes('[8/8] disconnect'));
  assert.equal(result.stderr, '');
});

test('CLI replay: expected failure exits 1 and prints step info', async (t) => {
  const dir = await tempDir(t);
  const bad = clone(exampleCapture);
  bad.steps[4].result.value = 'AAA=';
  const file = join(dir, 'bad-replay.json');
  await writeFile(file, JSON.stringify(bad));
  const result = await runCli(['replay', '--capture', file, '--profile', exampleProfilePath], { timeout: 20000 });
  assert.equal(result.code, 1);
  assert.ok(result.stderr.includes('FAIL'));
  assert.ok(result.stderr.includes('第 5 步（read）'));
  assert.ok(!result.stdout.includes('PASS'));
});

test('CLI replay --url: supports --token for replaying against a running simulator', async () => {
  await withExampleServer(async ({ url }) => {
    // Omitting the ws:// prefix also works (the CLI adds ws://, and replay appends /ble to a root path).
    const plain = await runCli(['replay', '--capture', exampleCapturePath, '--url', url.replace('ws://', '')], { timeout: 20000 });
    assert.equal(plain.code, 0, plain.stderr);
    assert.ok(plain.stdout.includes('PASS: 回放通过'));
  });
  await withExampleServer(async ({ url }) => {
    const authed = await runCli(['replay', '--capture', exampleCapturePath, '--url', url, '--token', 'cli-secret'], { timeout: 20000 });
    assert.equal(authed.code, 0, authed.stderr);
    assert.ok(authed.stdout.includes('PASS: 回放通过'));
  }, { bearerToken: 'cli-secret' });
  await withExampleServer(async ({ url }) => {
    const denied = await runCli(['replay', '--capture', exampleCapturePath, '--url', url], { timeout: 20000 });
    assert.equal(denied.code, 1);
    assert.ok(denied.stderr.includes('401'));
  }, { bearerToken: 'cli-secret' });
});

test('CLI: argument errors exit 2 and --help exits 0', async () => {
  const none = await runCli([]);
  assert.equal(none.code, 2);
  assert.ok(none.stderr.includes('缺少子命令'));
  const both = await runCli(['replay', '--capture', exampleCapturePath, '--profile', exampleProfilePath, '--url', 'ws://127.0.0.1:1/ble']);
  assert.equal(both.code, 2);
  assert.ok(both.stderr.includes('二选一'));
  const badTimeout = await runCli(['replay', '--capture', exampleCapturePath, '--profile', exampleProfilePath, '--timeout', 'nope']);
  assert.equal(badTimeout.code, 2);
  assert.ok(badTimeout.stderr.includes('--timeout'));
  const unknown = await runCli(['replay', '--capture', exampleCapturePath, '--profile', exampleProfilePath, '--what']);
  assert.equal(unknown.code, 2);
  const help = await runCli(['--help']);
  assert.equal(help.code, 0);
  assert.ok(help.stdout.includes('用法:'));
  assert.ok(help.stdout.includes('--capture'));
});

test('CLI: invoking through a symlink (npm bin layout) still enters the entry point', async (t) => {
  const dir = await tempDir(t);
  const link = join(dir, 'ble2wifi-capture');
  await symlink(cliPath, link);
  const help = await runCli(['--help'], { entry: link });
  assert.equal(help.code, 0);
  assert.ok(help.stdout.includes('用法:'));
  const replay = await runCli(['replay', '--capture', exampleCapturePath, '--profile', exampleProfilePath], { entry: link, timeout: 20000 });
  assert.equal(replay.code, 0, replay.stderr);
  assert.ok(replay.stdout.includes('PASS: 回放通过'));
});
