import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createActions } from './actions.mjs';
import { createBridge } from './bridge.mjs';
import { persistMockFile, resolveMockStorage, restoreMockFile } from './mock-storage.mjs';

const fixture = JSON.parse(readFileSync(new URL('./project-vci-example.json', import.meta.url), 'utf8'));

async function directory(context) {
  const path = await mkdtemp(join(tmpdir(), 'ble2wifi-actions-'));
  context.after(() => rm(path, { recursive: true, force: true }));
  return path;
}

test('production actions save project JSON and long body TXT through the same export flow', async (context) => {
  const path = await directory(context);
  const config = structuredClone(fixture);
  config.groups[0].rules[0].responses = ['AB'.repeat(700)];
  const bridge = createBridge();
  const actions = createActions({ bridge, showSaveDialog: async ({ defaultPath }) => ({ filePath: join(path, defaultPath), canceled: false }) });
  const source = JSON.stringify(config);
  assert.equal(await actions.saveMockFile('json', source), true);
  assert.deepEqual(JSON.parse(await readFile(join(path, 'mock-rules.json'), 'utf8')), config);
  const text = actions.exportMock('text', source, { bodyOnly: true });
  const { groups, ...settings } = config;
  assert.equal(await actions.saveMockFile('text', text, settings), true);
  const textResponse = (await readFile(join(path, 'mock-rules.txt'), 'utf8')).match(/^Ans:\s*(.*)$/m)[1];
  assert.deepEqual(Buffer.from(textResponse.replace(/\s/g, ''), 'hex'), Buffer.alloc(700, 0xab));
});

test('cancelling export leaves files untouched and failed persistence does not change the active project', async (context) => {
  const path = await directory(context);
  const file = join(path, 'existing.json');
  await writeFile(file, 'untouched');
  const bridge = createBridge();
  const actions = createActions({ bridge, persistMock: () => { throw new Error('disk unavailable'); },
    showSaveDialog: async () => ({ canceled: true, filePath: file }) });
  assert.equal(await actions.saveMockFile('json', JSON.stringify(fixture)), false);
  assert.equal(await readFile(file, 'utf8'), 'untouched');
  assert.throws(() => actions.saveMock(true, JSON.stringify(fixture)), /disk unavailable/);
  assert.equal(actions.mockConfig().enabled, false);
  assert.equal(actions.mockConfig().groups.length, 0);
});

test('saved protocol, scene and body rules restore from disk after process restart', async (context) => {
  const path = await directory(context);
  const file = join(path, 'mock-rules.json');
  const original = createBridge();
  createActions({ bridge: original, persistMock: (config) => persistMockFile(file, config) }).saveMock(true, JSON.stringify(fixture));
  const restored = createBridge();
  assert.equal(restoreMockFile(file, restored), undefined);
  assert.equal(restored.mockConfig().enabled, true);
  assert.deepEqual(restored.mockConfig().protocol, fixture.protocol);
  assert.deepEqual(restored.mockConfig().scenario, fixture.scenario);
  assert.deepEqual(restored.mockConfig().groups, fixture.groups);
  const preview = createActions({ bridge: restored }).previewMock(restored.mockConfig().source, 'hex', fixture.groups[0].rules[0].request);
  assert.equal(preview.responses[0].packet.fields.messageType, 0x61);
});

test('normal launches share the existing Mock library and explicit profiles save separately', async (context) => {
  const appData = await directory(context);
  const standardDirectory = join(appData, 'BLE2WiFi');
  const profile = join(appData, 'test-profile');
  const standard = resolveMockStorage(appData);
  const isolated = resolveMockStorage(appData, profile);

  assert.deepEqual(standard, { file: join(standardDirectory, 'mock-rules.json'), isolated: false });
  assert.deepEqual(resolveMockStorage(appData, standardDirectory), standard);
  assert.deepEqual(isolated, { file: join(profile, 'mock-rules.json'), isolated: true });

  const config = (name) => ({ enabled: true, source: JSON.stringify({ groups: [
    { name, matchType: 'text', responseTypes: ['text'], rules: [{ name: 'Status', request: 'STATUS', responses: ['READY'] }] },
  ] }) });
  const original = config('Saved groups');
  persistMockFile(standard.file, original);
  persistMockFile(isolated.file, config('Test groups'));

  for (const [storage, name] of [[resolveMockStorage(appData), 'Saved groups'], [isolated, 'Test groups']]) {
    const bridge = createBridge();
    assert.equal(restoreMockFile(storage.file, bridge), undefined);
    assert.deepEqual(bridge.mockConfig().groups.map((group) => group.name), [name]);
  }
  assert.deepEqual(JSON.parse(await readFile(standard.file, 'utf8')), original);
});

test('missing or corrupt saved projects have a defined recovery result and never enable partial rules', async (context) => {
  const path = await directory(context);
  const file = join(path, 'mock-rules.json');
  assert.equal(restoreMockFile(file, createBridge()), undefined);
  for (const content of ['{', JSON.stringify({ enabled: true, source: '{' })]) {
    await writeFile(file, content);
    const bridge = createBridge();
    assert.match(restoreMockFile(file, bridge), /未能加载/);
    assert.equal(bridge.mockConfig().enabled, false);
    assert.deepEqual(bridge.mockConfig().groups, []);
  }
});

test('legacy replay logs are omitted from restored and imported projects while rules still match', async (context) => {
  const file = join(await directory(context), 'mock-rules.json');
  const current = structuredClone(fixture);
  current.scenario.mode = 'rules';
  const group = current.groups[0];
  const tooling = { name: 'CAN_Double.txt', text: '[BASIC SETTING]\n[COMMAND]\nReq: 02\nAns: 03' };
  group.activeFile = tooling.name;
  group.children = [{ name: 'Tooling', rules: [], files: [tooling] }, { name: 'Recordings', rules: [] }];
  const old = structuredClone(current);
  const log = { name: 'capture.log', type: 'vci', text: 'old full-frame capture' };
  old.groups[0].files = [log];
  old.groups[0].children[0].files.push(log);
  old.groups[0].children[1].files = [log];
  const original = { enabled: true, source: JSON.stringify(old) };
  persistMockFile(file, original);

  const bridge = createBridge();
  const actions = createActions({ bridge, persistMock: (config) => persistMockFile(file, config) });
  assert.equal(restoreMockFile(file, bridge), undefined);
  assert.equal(actions.mockConfig().enabled, true);
  assert.deepEqual(JSON.parse(actions.mockConfig().source), current);
  assert.deepEqual(JSON.parse(await readFile(file, 'utf8')), original);
  assert.deepEqual(JSON.parse(actions.importMock('json', original.source).source), current);
  assert.deepEqual(JSON.parse(actions.exportMock('json', original.source)), current);
  assert.equal(actions.previewMock(actions.mockConfig().source, 'hex', group.rules[0].request).name, group.rules[0].name);
  assert.equal(actions.previewMock(actions.mockConfig().source, 'hex', '02').responses[0].hex, '03');
  actions.saveMock(true, actions.mockConfig().source);
  assert.deepEqual(JSON.parse(JSON.parse(await readFile(file, 'utf8')).source), current);
});

test('listener actions preserve the selected mode and reject unsupported copy targets', async () => {
  const calls = [];
  const bridge = { start: (...args) => calls.push(args), snapshot: () => ({ endpoint: 'ws://127.0.0.1:8765/ble' }) };
  const copied = [];
  const actions = createActions({ bridge, copyText: (value) => copied.push(value) });
  actions.start('127.0.0.1', 8765, 'echo');
  actions.start('127.0.0.1', 8765);
  actions.start('127.0.0.1', 8765, 'project', '1');
  assert.deepEqual(calls.map((args) => args.slice(2)), [['echo', undefined], ['project', undefined], ['project', '1']]);
  actions.copy('endpoint');
  assert.deepEqual(copied, ['ws://127.0.0.1:8765/ble']);
  assert.throws(() => actions.copy('source'), /Nothing to copy/);
});

test('importPackSource action forwards the source and filename to the bridge loader', async () => {
  const calls = [];
  const bridge = { loadExternalPackSource: async (...args) => { calls.push(args); return { id: 'pack.from-action' }; } };
  const actions = createActions({ bridge });
  assert.deepEqual(await actions.importPackSource('export default {}', 'from-action.mjs'), { id: 'pack.from-action' });
  assert.deepEqual(calls, [['export default {}', 'from-action.mjs']]);
});
