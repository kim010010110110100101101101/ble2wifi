import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { createActions } from './actions.mjs';
import { createBridge } from './bridge.mjs';
import {
  deviceLibraryVersion, persistDeviceFile, resolveDeviceStorage, restoreDeviceFile,
} from './device-storage.mjs';
import { resolveMockStorage } from './mock-storage.mjs';

async function directory(context) {
  const path = await mkdtemp(join(tmpdir(), 'ble2wifi-devices-'));
  context.after(() => rm(path, { recursive: true, force: true }));
  return path;
}

function fakeBridge() {
  const calls = { restored: [], warnings: [] };
  return {
    calls,
    restoreDevices(profiles) { calls.restored.push(profiles); return undefined; },
    setDeviceWarning(warning) { calls.warnings.push(warning); return warning; },
  };
}

const sampleProfile = (id) => ({ schemaVersion: 3, id, name: id });

function widgetProfile(overrides = {}) {
  return {
    schemaVersion: 3,
    id: 'custom.widget',
    name: '测试传感器',
    description: '快速周期通知与规则测试',
    category: 'custom',
    peripheral: {
      deviceId: '7b2d1e4a-1c2b-4d3e-8f4a-1234567890ab', address: '02:00:00:00:00:77',
      name: 'Widget-77', rssi: -52, chunkSize: 20,
    },
    gatt: {
      services: [
        { uuid: 'FFF0', characteristics: [
          { uuid: 'FFF1', properties: ['read', 'writeWithoutResponse', 'notify'], value: { text: 'boot' } },
          { uuid: 'FFF2', properties: ['write'], value: '00' },
        ] },
        { uuid: '180F', characteristics: [
          { uuid: '2A19', properties: ['read', 'notify'], value: '58', read: { bytes: [{ u8: 'state.battery' }] } },
        ] },
      ],
    },
    state: { battery: 88, label: 'init' },
    behavior: {
      initialState: 'idle',
      streams: [
        { id: 'battery-tick', characteristic: 'FFF0/FFF1', everyMs: 30, delayMs: 0, start: 'subscribe',
          value: { bytes: [0xaa, { u8: 'state.battery' }] } },
      ],
      rules: [
        { name: 'set-battery', characteristic: 'FFF0/FFF2', match: { type: 'hex', value: '01 ??' },
          set: { battery: { u8: 'payload', offset: 1 } },
          notify: [{ characteristic: '180F/2A19', value: { bytes: [{ u8: 'state.battery' }] } }] },
      ],
    },
    ...overrides,
  };
}

function soloProfile() {
  const profile = widgetProfile({
    id: 'custom.solo', name: '单通知特征设备',
    peripheral: {
      deviceId: '8c3e2f5b-2d3c-4e3f-9a5b-1234567890cd', address: '02:00:00:00:00:78',
      name: 'Solo-78', rssi: -54, chunkSize: 20,
    },
  });
  profile.gatt.services = profile.gatt.services.filter((service) => service.uuid === 'FFF0');
  profile.behavior.rules = [];
  return profile;
}

function withIdentity(profile, { id, name, address, deviceId }) {
  const next = structuredClone(profile);
  next.id = id;
  next.name = name;
  next.peripheral.address = address;
  next.peripheral.deviceId = deviceId;
  return next;
}

test('device library resolves beside the Mock library and isolates explicit profiles', async (context) => {
  const appData = await directory(context);
  const standard = resolveDeviceStorage(appData);
  const isolated = resolveDeviceStorage(appData, join(appData, 'test-profile'));
  assert.deepEqual(standard, { file: join(appData, 'BLE2WiFi', 'devices.json'), isolated: false });
  assert.deepEqual(isolated, { file: join(appData, 'test-profile', 'devices.json'), isolated: true });
  assert.deepEqual(resolveDeviceStorage(appData, join(appData, 'BLE2WiFi')), standard);
  assert.equal(dirname(standard.file), dirname(resolveMockStorage(appData).file));
  assert.equal(dirname(isolated.file), dirname(resolveMockStorage(appData, join(appData, 'test-profile')).file));

  const custom = [sampleProfile('custom.one')];
  persistDeviceFile(standard.file, custom);
  persistDeviceFile(isolated.file, [sampleProfile('custom.isolated')]);
  assert.deepEqual(JSON.parse(await readFile(standard.file, 'utf8')), { version: deviceLibraryVersion, profiles: custom });
  const standardBridge = fakeBridge();
  assert.equal(restoreDeviceFile(standard.file, standardBridge), undefined);
  assert.deepEqual(standardBridge.calls.restored, [custom]);
  const isolatedBridge = fakeBridge();
  restoreDeviceFile(isolated.file, isolatedBridge);
  assert.deepEqual(isolatedBridge.calls.restored, [[sampleProfile('custom.isolated')]]);
});

test('device library writes atomically to a clean versioned document without leaving temporary files', async (context) => {
  const path = await directory(context);
  const file = join(path, 'nested', 'devices.json');
  persistDeviceFile(file, [sampleProfile('custom.first')]);
  persistDeviceFile(file, [sampleProfile('custom.first'), sampleProfile('custom.second')]);
  assert.deepEqual(JSON.parse(await readFile(file, 'utf8')), {
    version: 1, profiles: [sampleProfile('custom.first'), sampleProfile('custom.second')],
  });
  assert.deepEqual(await readdir(join(path, 'nested')), ['devices.json']);
  assert.throws(() => persistDeviceFile(file, 'not-an-array'), /设备库数据无效/);
  assert.equal(JSON.parse(await readFile(file, 'utf8')).profiles.length, 2);
});

test('missing device library is empty while unreadable or malformed files warn and stay untouched', async (context) => {
  const path = await directory(context);
  const file = join(path, 'devices.json');
  const empty = fakeBridge();
  assert.equal(restoreDeviceFile(file, empty), undefined);
  assert.deepEqual(empty.calls.restored, [[]]);
  assert.deepEqual(empty.calls.warnings, []);

  for (const content of ['{', JSON.stringify({ version: 2, profiles: [] }), JSON.stringify({ version: 1, profiles: {} }), '[]']) {
    await writeFile(file, content);
    const bridge = fakeBridge();
    const warning = restoreDeviceFile(file, bridge);
    assert.match(warning, /未能加载设备库/);
    assert.match(warning, /自定义设备未启用/);
    assert.match(warning, /内置设备仍可用/);
    assert.deepEqual(bridge.calls.restored, []);
    assert.equal(await readFile(file, 'utf8'), content);
  }

  const directoryPath = join(path, 'as-directory');
  await mkdir(directoryPath);
  const unreadable = fakeBridge();
  assert.match(restoreDeviceFile(directoryPath, unreadable), /未能加载设备库/);
  assert.deepEqual(unreadable.calls.restored, []);
});

test('a failed atomic write leaves the previous device library intact', async (context) => {
  const path = await directory(context);
  const file = join(path, 'devices.json');
  persistDeviceFile(file, [sampleProfile('custom.keep')]);
  const before = await readFile(file, 'utf8');
  await mkdir(file + '.tmp');
  assert.throws(() => persistDeviceFile(file, [sampleProfile('custom.next')]), (error) => error.code === 'EISDIR');
  assert.equal(await readFile(file, 'utf8'), before);
  await rm(file + '.tmp', { recursive: true, force: true });
  persistDeviceFile(file, [sampleProfile('custom.next')]);
  assert.deepEqual(JSON.parse(await readFile(file, 'utf8')), {
    version: 1, profiles: [sampleProfile('custom.next')],
  });
});

test('device library merges built-in packs before custom profiles and persists validated profiles', async (context) => {
  const path = await directory(context);
  const file = join(path, 'devices.json');
  const bridge = createBridge();
  const actions = createActions({ bridge, persistDevices: (profiles) => persistDeviceFile(file, profiles) });
  const initial = actions.deviceLibrary();
  const builtins = initial.devices.filter((device) => device.builtin);
  assert.ok(builtins.length >= 2);
  assert.ok(builtins.some((device) => device.id === 'demo.heart-rate-band'));
  assert.ok(initial.devices.slice(0, builtins.length).every((device) => device.builtin));
  assert.ok(initial.devices.slice(builtins.length).every((device) => !device.builtin));
  assert.equal(initial.devices.length, builtins.length);
  assert.equal(bridge.snapshot().deviceWarning, null);
  for (const device of initial.devices) {
    assert.equal(device.source, 'builtin');
    assert.equal(device.profile.id, device.id);
    assert.equal(device.profile.schemaVersion, 3);
    assert.equal(device.address, device.profile.peripheral.address);
    assert.equal(device.deviceId, device.profile.peripheral.deviceId);
    assert.equal(device.serviceCount, device.profile.gatt.services.length);
    assert.equal(device.characteristicCount, device.profile.gatt.services.reduce((total, service) => total + service.characteristics.length, 0));
    assert.ok(Array.isArray(device.services));
    for (const service of device.services) {
      for (const characteristic of service.characteristics) {
        assert.ok(Array.isArray(characteristic.properties));
        assert.equal(characteristic.notify, characteristic.properties.includes('notify'));
        assert.equal(characteristic.indicate, characteristic.properties.includes('indicate'));
        assert.equal(characteristic.writable, characteristic.properties.includes('write') || characteristic.properties.includes('writeWithoutResponse'));
      }
    }
  }
  assert.ok(bridge.snapshot().devices.every((device) => device.profile === undefined));
  assert.ok(bridge.snapshot().devices.some((device) => device.id === 'demo.heart-rate-band'));

  assert.deepEqual(actions.saveDevice(widgetProfile()), { id: 'custom.widget' });
  const alpha = withIdentity(widgetProfile(), {
    id: 'custom.alpha', name: 'Alpha', address: '02:00:00:00:00:81', deviceId: 'a1b2c3d4-e5f6-4a7b-8c9d-1234567890ab',
  });
  assert.deepEqual(actions.saveDevice(alpha), { id: 'custom.alpha' });
  let library = actions.deviceLibrary().devices;
  assert.deepEqual(library.filter((device) => !device.builtin).map((device) => device.id), ['custom.widget', 'custom.alpha']);
  assert.ok(library.slice(0, builtins.length).every((device) => device.builtin));
  assert.equal(library.at(-1).builtin, false);
  assert.equal(library.find((device) => device.id === 'custom.widget').source, 'custom');

  let saved = JSON.parse(await readFile(file, 'utf8'));
  assert.equal(saved.version, 1);
  assert.deepEqual(saved.profiles.map((profile) => profile.id), ['custom.widget', 'custom.alpha']);
  assert.equal(saved.profiles[0].peripheral.address, '02:00:00:00:00:77');
  assert.equal(saved.profiles[0].gatt.services[0].uuid, '0000fff0-0000-1000-8000-00805f9b34fb');
  assert.equal(Object.hasOwn(saved.profiles[0], 'builtin'), false);

  assert.deepEqual(actions.saveDevice({ ...structuredClone(widgetProfile()), name: '测试传感器 v2' }), { id: 'custom.widget' });
  library = actions.deviceLibrary().devices;
  assert.deepEqual(library.filter((device) => !device.builtin).map((device) => device.id), ['custom.widget', 'custom.alpha']);
  assert.equal(library.find((device) => device.id === 'custom.widget').name, '测试传感器 v2');
  saved = JSON.parse(await readFile(file, 'utf8'));
  assert.equal(saved.profiles[0].name, '测试传感器 v2');
  assert.equal(saved.profiles.length, 2);
  assert.deepEqual((await readdir(path)).sort(), ['devices.json']);

  const restored = createBridge();
  assert.equal(restoreDeviceFile(file, restored), undefined);
  assert.equal(restored.snapshot().deviceWarning, null);
  assert.deepEqual(restored.deviceLibrary().devices.filter((device) => !device.builtin).map((device) => device.id), ['custom.widget', 'custom.alpha']);
  assert.equal(restored.deviceLibrary().devices.find((device) => device.id === 'custom.widget').name, '测试传感器 v2');
  assert.equal(restored.deviceLibrary().devices.find((device) => device.id === 'custom.alpha').profile.id, 'custom.alpha');
});

test('invalid device profiles are rejected without changing memory or the persisted file', async (context) => {
  const path = await directory(context);
  const file = join(path, 'devices.json');
  const bridge = createBridge();
  const actions = createActions({ bridge, persistDevices: (profiles) => persistDeviceFile(file, profiles) });
  assert.deepEqual(actions.saveDevice(widgetProfile()), { id: 'custom.widget' });
  const beforeFile = await readFile(file, 'utf8');
  const beforeLibrary = actions.deviceLibrary();
  const withWidget = (mutate) => { const profile = structuredClone(widgetProfile()); mutate(profile); return profile; };
  const invalidProfiles = [
    null, [], 'text', 42,
    {},
    { ...widgetProfile(), schemaVersion: 2 },
    { ...widgetProfile(), schemaVersion: 4 },
    { ...widgetProfile(), id: 'Bad Id' },
    { ...widgetProfile(), id: 'custom.' + 'x'.repeat(64) },
    { ...widgetProfile(), name: '' },
    withWidget((profile) => { delete profile.peripheral; }),
    withWidget((profile) => { profile.peripheral.address = 'not-a-mac'; }),
    withWidget((profile) => { delete profile.gatt; }),
    withWidget((profile) => { profile.gatt.services = []; }),
    withWidget((profile) => { profile.gatt.services[0].characteristics[0].properties = []; }),
    withWidget((profile) => { profile.gatt.services[0].characteristics[0].value = 'zz'; }),
    withWidget((profile) => { profile.behavior.streams[0].characteristic = 'FFF0/FFFF'; }),
    withWidget((profile) => { profile.behavior.streams[0].characteristic = 'FFF0/FFF2'; }),
    withWidget((profile) => { profile.behavior.streams[0].everyMs = 0; }),
    withWidget((profile) => { profile.behavior.rules[0].characteristic = 'FFF0/FFFF'; }),
    withWidget((profile) => { profile.behavior.rules[0].notify[0].characteristic = 'FFF0/FFF2'; }),
  ];
  for (const profile of invalidProfiles) {
    assert.throws(() => actions.saveDevice(profile), (error) => error instanceof Error && error.message.length > 0);
    assert.deepEqual(actions.deviceLibrary(), beforeLibrary);
    assert.equal(await readFile(file, 'utf8'), beforeFile);
  }
  assert.equal(bridge.snapshot().deviceWarning, null);
});

test('device library loading is all-or-nothing and reports warnings for corrupt or invalid files', async (context) => {
  const path = await directory(context);
  const file = join(path, 'devices.json');
  const fresh = createBridge();
  assert.equal(restoreDeviceFile(file, fresh), undefined);
  assert.equal(fresh.snapshot().deviceWarning, null);
  const builtinIds = fresh.deviceLibrary().devices.map((device) => device.id);
  assert.ok(builtinIds.length >= 2);

  const valid = widgetProfile();
  persistDeviceFile(file, [valid]);
  const loaded = createBridge();
  assert.equal(restoreDeviceFile(file, loaded), undefined);
  assert.equal(loaded.snapshot().deviceWarning, null);
  assert.deepEqual(loaded.deviceLibrary().devices.map((device) => device.id), [...builtinIds, 'custom.widget']);

  for (const content of ['{', JSON.stringify({ version: 2, profiles: [valid] }), JSON.stringify({ version: 1, profiles: 'nope' }), '[]']) {
    await writeFile(file, content);
    const bridge = createBridge();
    const warning = restoreDeviceFile(file, bridge);
    assert.match(warning, /未能加载设备库/);
    assert.equal(bridge.snapshot().deviceWarning, warning);
    assert.match(bridge.snapshot().deviceWarning, /自定义设备未启用/);
    assert.match(bridge.snapshot().deviceWarning, /内置设备仍可用/);
    assert.deepEqual(bridge.deviceLibrary().devices.map((device) => device.id), builtinIds);
    assert.equal(await readFile(file, 'utf8'), content);
  }

  const invalidEntries = [
    [valid, { ...structuredClone(valid), id: 'custom.bad', peripheral: { ...valid.peripheral, address: 'bad' }, gatt: undefined }],
    [valid, { ...structuredClone(valid), id: 'custom.other' }, { ...structuredClone(valid), id: 'custom.widget', name: '重名' }],
    [valid, { ...structuredClone(valid), id: 'demo.heart-rate-band' }],
  ];
  for (const profiles of invalidEntries) {
    await writeFile(file, JSON.stringify({ version: 1, profiles }));
    const bridge = createBridge();
    const warning = restoreDeviceFile(file, bridge);
    assert.match(warning, /未能加载设备库/);
    assert.equal(bridge.snapshot().deviceWarning, warning);
    assert.deepEqual(bridge.deviceLibrary().devices.map((device) => device.id), builtinIds);
    assert.equal(JSON.parse(await readFile(file, 'utf8')).profiles.length, profiles.length);
  }

  await writeFile(file, '{');
  const bridge = createBridge();
  const actions = createActions({ bridge, persistDevices: (profiles) => persistDeviceFile(file, profiles) });
  assert.match(restoreDeviceFile(file, bridge), /未能加载设备库/);
  assert.match(bridge.snapshot().deviceWarning, /未能加载设备库/);
  assert.deepEqual(actions.saveDevice(valid), { id: 'custom.widget' });
  assert.equal(bridge.snapshot().deviceWarning, null);
  assert.equal(JSON.parse(await readFile(file, 'utf8')).profiles[0].id, 'custom.widget');
  assert.ok(bridge.deviceLibrary().devices.some((device) => device.id === 'custom.widget'));
});

test('built-in devices are read-only and persist failures leave memory and file unchanged', async (context) => {
  const path = await directory(context);
  const file = join(path, 'devices.json');
  const readOnly = createBridge();
  const readOnlyActions = createActions({ bridge: readOnly });
  const builtin = readOnlyActions.deviceLibrary().devices.find((device) => device.builtin);
  assert.throws(() => readOnlyActions.saveDevice({ ...structuredClone(builtin.profile), name: '覆盖内置' }), /内置设备不可修改/);
  assert.throws(() => readOnlyActions.saveDevice(builtin.profile), /内置设备不可修改/);
  assert.throws(() => readOnlyActions.deleteDevice(builtin.id), /内置设备不可删除/);
  assert.throws(() => readOnlyActions.deleteDevice('custom.missing'), /设备不存在/);
  assert.equal(readOnlyActions.deviceLibrary().devices.filter((device) => !device.builtin).length, 0);

  const failing = createBridge();
  const failingActions = createActions({ bridge: failing, persistDevices: () => { throw new Error('disk full'); } });
  assert.throws(() => failingActions.saveDevice(widgetProfile()), /disk full/);
  assert.equal(failing.deviceLibrary().devices.some((device) => device.id === 'custom.widget'), false);
  assert.equal(failing.snapshot().deviceWarning, null);
  await assert.rejects(readFile(file, 'utf8'), { code: 'ENOENT' });

  const working = createBridge();
  const workingActions = createActions({ bridge: working, persistDevices: (profiles) => persistDeviceFile(file, profiles) });
  assert.deepEqual(workingActions.saveDevice(widgetProfile()), { id: 'custom.widget' });
  const before = await readFile(file, 'utf8');
  const failingDelete = createActions({ bridge: working, persistDevices: () => { throw new Error('disk full'); } });
  assert.throws(() => failingDelete.deleteDevice('custom.widget'), /disk full/);
  assert.ok(working.deviceLibrary().devices.some((device) => device.id === 'custom.widget'));
  assert.equal(await readFile(file, 'utf8'), before);
  assert.throws(() => failingDelete.saveDevice({ ...structuredClone(widgetProfile()), name: '新名字' }), /disk full/);
  assert.equal(working.deviceLibrary().devices.find((device) => device.id === 'custom.widget').name, '测试传感器');
  assert.equal(await readFile(file, 'utf8'), before);
});

test('explicit profile libraries keep custom devices isolated', async (context) => {
  const appData = await directory(context);
  const isolatedDirectory = join(appData, 'isolated-profile');
  const standard = resolveDeviceStorage(appData);
  const isolated = resolveDeviceStorage(appData, isolatedDirectory);
  const standardBridge = createBridge();
  const isolatedBridge = createBridge();
  const standardActions = createActions({ bridge: standardBridge, persistDevices: (profiles) => persistDeviceFile(standard.file, profiles) });
  const isolatedActions = createActions({ bridge: isolatedBridge, persistDevices: (profiles) => persistDeviceFile(isolated.file, profiles) });
  standardActions.saveDevice(widgetProfile());
  isolatedActions.saveDevice(soloProfile());

  const reloadedStandard = createBridge();
  const reloadedIsolated = createBridge();
  assert.equal(restoreDeviceFile(standard.file, reloadedStandard), undefined);
  assert.equal(restoreDeviceFile(isolated.file, reloadedIsolated), undefined);
  assert.deepEqual(reloadedStandard.deviceLibrary().devices.filter((device) => !device.builtin).map((device) => device.id), ['custom.widget']);
  assert.deepEqual(reloadedIsolated.deviceLibrary().devices.filter((device) => !device.builtin).map((device) => device.id), ['custom.solo']);
  assert.deepEqual(JSON.parse(await readFile(standard.file, 'utf8')).profiles.map((profile) => profile.id), ['custom.widget']);
  assert.deepEqual(JSON.parse(await readFile(isolated.file, 'utf8')).profiles.map((profile) => profile.id), ['custom.solo']);
  assert.deepEqual(JSON.parse(await readFile(join(appData, 'BLE2WiFi', 'devices.json'), 'utf8')).profiles.map((profile) => profile.id), ['custom.widget']);
});
