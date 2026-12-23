import assert from 'node:assert/strict';
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { PACK_HOOK_NAMES, loadPackFile, loadPackSource, normalizePack } from './pack-loader.mjs';

function baseProfile(overrides = {}) {
  return {
    schemaVersion: 3,
    id: 'pack.hooks-demo',
    name: 'Pack Hooks Demo',
    description: 'Pack loader test device',
    category: 'test',
    peripheral: { deviceId: '7e44c0f0-cccc-4a2a-8a4b-cccccccccccc', address: '02:00:00:00:00:C1', name: 'Pack-Hooks' },
    gatt: { services: [{ uuid: 'FFF0', characteristics: [
      { uuid: 'FFF1', properties: ['read', 'write', 'notify'], value: '00' },
      { uuid: 'FFF2', properties: ['read'], value: '00' },
    ] }] },
    state: { counter: 0 },
    ...overrides,
  };
}

test('PACK_HOOK_NAMES lists exactly the seven supported hook names', () => {
  assert.deepEqual([...PACK_HOOK_NAMES], ['onConnect', 'onSubscribe', 'onWrite', 'onRead',
    'onDisconnect', 'onDescriptorRead', 'onDescriptorWrite']);
});

test('normalizePack validates a pack, defaults metadata and canonicalizes the profile', () => {
  const hooks = { onWrite() {} };
  const normalized = normalizePack({ profile: baseProfile(), hooks }, 'demo-pack.mjs');
  assert.equal(normalized.id, 'pack.hooks-demo');
  assert.equal(normalized.name, 'Pack Hooks Demo');
  assert.equal(normalized.description, 'Pack loader test device');
  assert.equal(normalized.category, 'test');
  assert.equal(normalized.hooks, hooks);
  assert.equal(normalized.sourceFile, 'demo-pack.mjs');
  assert.equal(normalized.external, true);
  assert.equal(normalized.profile.schemaVersion, 3);
  assert.equal(normalized.profile.id, 'pack.hooks-demo');
  assert.equal(normalized.profile.options.mtu, null, 'normalized profile fills DeviceProfile v3 defaults');
  assert.equal(normalized.profile.gatt.services.length, 1);
  assert.deepEqual(Object.keys(normalized).sort(),
    ['category', 'description', 'external', 'hooks', 'id', 'name', 'profile', 'sourceFile']);

  const plain = normalizePack({ profile: baseProfile() });
  assert.equal(plain.hooks, null);
  assert.equal(plain.sourceFile, null);
  assert.equal(plain.external, true);
  assert.equal(plain.description, 'Pack loader test device');

  const renamed = normalizePack({ id: 'display.id', name: 'Display Name', profile: baseProfile() });
  assert.equal(renamed.id, 'display.id');
  assert.equal(renamed.name, 'Display Name');

  const withoutExtras = normalizePack({ profile: baseProfile({ description: undefined, category: undefined }) });
  assert.equal(withoutExtras.description, '');
  assert.equal(withoutExtras.category, 'custom');
});

test('normalizePack rejects bad hooks, invalid profiles and metadata with the module name in errors', () => {
  const expectBad = (pack, pattern) => assert.throws(() => normalizePack(pack, 'broken-pack.mjs'), (error) => {
    assert.match(error.message, pattern);
    assert.ok(error.message.includes('broken-pack.mjs'), `error should name the pack module: ${error.message}`);
    return true;
  });
  expectBad(null, /必须导出对象/);
  expectBad({}, /缺少 profile/);
  expectBad({ profile: baseProfile(), hooks: [] }, /hooks 必须为普通对象/);
  expectBad({ profile: baseProfile(), hooks: { onNope() {} } }, /onNope/);
  expectBad({ profile: baseProfile(), hooks: { onWrite: 'nope' } }, /hooks\.onWrite/);
  expectBad({ profile: baseProfile({ schemaVersion: 2 }) }, /校验失败/);
  expectBad({ profile: baseProfile({ id: 'INVALID ID' }) }, /校验失败/);
  expectBad({ id: 42, profile: baseProfile() }, /id 必须/);
  expectBad({ name: 5, profile: baseProfile() }, /name 必须/);
  expectBad({ profile: baseProfile({ peripheral: undefined }) }, /校验失败/);
});

test('loadPackFile imports default/named packs, follows relative imports and names paths in errors', async (context) => {
  const dir = await mkdtemp(join(tmpdir(), 'ble2wifi-loader-file-'));
  context.after(() => rm(dir, { recursive: true, force: true }));
  const profileJson = JSON.stringify(baseProfile());

  await writeFile(join(dir, 'hook.mjs'), 'export function onWrite(event) { return { set: { counter: event.bytes[0] } }; }\n');
  const defaultPack = join(dir, 'default-pack.mjs');
  await writeFile(defaultPack, [
    "import { onWrite } from './hook.mjs';",
    `const profile = ${profileJson};`,
    "export default { id: 'pack.file-default', profile, hooks: { onWrite } };",
  ].join('\n'));
  const loaded = await loadPackFile(defaultPack);
  assert.equal(loaded.id, 'pack.file-default');
  assert.equal(loaded.name, 'Pack Hooks Demo');
  assert.equal(loaded.sourceFile, defaultPack);
  assert.equal(loaded.external, true);
  assert.equal(typeof loaded.hooks.onWrite, 'function');
  assert.deepEqual(loaded.hooks.onWrite({ bytes: Buffer.from([9]) }), { set: { counter: 9 } });

  const namedPack = join(dir, 'named-pack.mjs');
  await writeFile(namedPack, [
    `const profile = ${profileJson};`,
    'export const pack = { profile, hooks: { onRead() { return Buffer.from([1]); } } };',
  ].join('\n'));
  const named = await loadPackFile(namedPack);
  assert.equal(named.id, 'pack.hooks-demo');
  assert.equal(named.name, 'Pack Hooks Demo');
  assert.equal(named.sourceFile, namedPack);
  assert.equal(typeof named.hooks.onRead, 'function');

  const syntaxBad = join(dir, 'syntax-error.mjs');
  await writeFile(syntaxBad, 'export default {');
  await assert.rejects(loadPackFile(syntaxBad), (error) => error.message.includes(syntaxBad) && /加载失败/.test(error.message));

  const noExport = join(dir, 'no-default.mjs');
  await writeFile(noExport, 'export const unrelated = 1;');
  await assert.rejects(loadPackFile(noExport), (error) => error.message.includes(noExport) && /默认导出/.test(error.message));

  const invalidProfile = join(dir, 'invalid-profile.mjs');
  await writeFile(invalidProfile, 'export default { profile: { schemaVersion: 2, id: "x", name: "X" } };');
  await assert.rejects(loadPackFile(invalidProfile), (error) => error.message.includes(invalidProfile) && /校验失败/.test(error.message));

  const missing = join(dir, 'missing-file.mjs');
  await assert.rejects(loadPackFile(missing), (error) => error.message.includes(missing) && /加载失败/.test(error.message));
});

test('loadPackSource imports inline ESM, reports the module name and removes temp files', async () => {
  const leftovers = async () => (await readdir(tmpdir())).filter((name) => name.startsWith('ble2wifi-pack-')).sort();
  const before = await leftovers();
  const source = [
    `const profile = ${JSON.stringify(baseProfile())};`,
    'export default { profile, hooks: { onWrite(event) { return { set: { counter: event.bytes[0] } }; } } };',
  ].join('\n');
  const loaded = await loadPackSource(source, 'inline-pack.mjs');
  assert.equal(loaded.id, 'pack.hooks-demo');
  assert.equal(loaded.sourceFile, 'inline-pack.mjs');
  assert.equal(loaded.external, true);
  assert.equal(typeof loaded.hooks.onWrite, 'function');
  assert.equal(loaded.hooks.onWrite({ bytes: Buffer.from([7]) }).set.counter, 7);
  assert.deepEqual(await leftovers(), before, 'successful inline load leaves no temp directory behind');

  const named = await loadPackSource(`export const pack = { profile: ${JSON.stringify(baseProfile())} };`, 'named-inline.mjs');
  assert.equal(named.hooks, null);
  assert.equal(named.sourceFile, 'named-inline.mjs');
  assert.deepEqual(await leftovers(), before);

  await assert.rejects(loadPackSource('export default {', 'broken-inline.mjs'),
    (error) => error.message.includes('broken-inline.mjs') && /加载失败/.test(error.message));
  assert.deepEqual(await leftovers(), before, 'failed inline load still cleans its temp directory');

  await assert.rejects(loadPackSource(
    `export default { profile: ${JSON.stringify(baseProfile())}, hooks: { badHook() {} } };`, 'bad-hook-inline.mjs'),
    (error) => error.message.includes('bad-hook-inline.mjs') && /badHook/.test(error.message));
  assert.deepEqual(await leftovers(), before);

  await assert.rejects(loadPackSource("import './missing-helper.mjs';\nexport default { profile: {} };", 'relative-inline.mjs'),
    (error) => error.message.includes('relative-inline.mjs') && /相对 import/.test(error.message));
  assert.deepEqual(await leftovers(), before);

  await assert.rejects(loadPackSource('', 'empty-inline.mjs'), /源码必须为非空字符串/);
});
