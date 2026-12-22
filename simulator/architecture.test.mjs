import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { posix } from 'node:path';
import { test } from 'node:test';

const root = new URL('.', import.meta.url);
const read = (name) => readFileSync(new URL(name, root), 'utf8');
const coreModules = [
  'uuid.mjs', 'gatt-error.mjs', 'profile.mjs', 'values.mjs', 'scheduler.mjs', 'behavior.mjs', 'device.mjs', 'packs.mjs',
  'packs/demo-heart-rate-band.mjs', 'packs/demo-uart-echo.mjs',
];

function stripComments(source) {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:\\])\/\/.*$/gm, '$1');
}

test('generic core modules exist and do not depend on Legacy VCI/Thinkcar/ECU code', () => {
  for (const name of coreModules) assert.equal(existsSync(new URL(name, root)), true, `缺少核心模块 ${name}`);
  const bannedImports = /(?:from\s+|import\s*\()['"](?:\.\/)?(?:project|protocol|thinkcar|thinkcar-aes|ecu|elm327)(?:\.mjs)?['"]/;
  for (const name of coreModules) {
    const code = stripComments(read(name));
    assert.doesNotMatch(code, bannedImports, `${name} 不应直接 import Legacy 业务模块`);
    assert.doesNotMatch(code, /thinkcar|elm327|obd[-_ ]?ii|\bvci\b|\becu\b/i,
      `${name} 的核心代码不应包含业务特判`);
  }
});

test('WS server delegates every business mode through driver packs', () => {
  const source = stripComments(read('server.mjs'));
  assert.doesNotMatch(source,
    /(?:from\s+|import\s*\()['"]\.\/(?:project|protocol|thinkcar|thinkcar-aes|ecu|elm327)\.mjs['"]/,
    'server.mjs 不得直接 import Legacy 业务引擎');
  assert.match(source, /createLegacyDriver/, 'Legacy 模式应通过 packs/legacy-vci.mjs 的 driver 适配器');
});

test('Legacy engine modules remain isolated inside the legacy pack', () => {
  const pack = stripComments(read('packs/legacy-vci.mjs'));
  assert.match(pack, /from ['"]\.\.\/project\.mjs['"]/);
  assert.match(pack, /createProjectSession/);
});

test('generic P0/P1 runtime import graph stays inside simulator and never reaches legacy or Electron code', () => {
  const roots = ['device.mjs', 'profile.mjs', 'values.mjs', 'behavior.mjs', 'gatt-error.mjs', 'packs.mjs'];
  const legacyModules = new Set(['project.mjs', 'protocol.mjs', 'thinkcar.mjs', 'thinkcar-aes.mjs', 'ecu.mjs', 'elm327.mjs', 'packs/legacy-vci.mjs']);
  const specifiersOf = (name) => [...stripComments(read(name)).matchAll(/(?:from\s+|import\s*\(\s*|import\s+)['"]([^'"]+)['"]/g)].map((match) => match[1]);
  const visited = new Set();
  const visit = (name) => {
    if (visited.has(name)) return;
    visited.add(name);
    assert.equal(existsSync(new URL(name, root)), true, `缺少通用运行时模块 ${name}`);
    for (const specifier of specifiersOf(name)) {
      if (specifier.startsWith('node:')) continue;
      assert.match(specifier, /^\.\//, `${name} 只能依赖 node: 内置模块或 simulator 内相对模块，发现 ${specifier}`);
      const resolved = posix.normalize(posix.join(posix.dirname(name), specifier));
      assert.equal(resolved.startsWith('../'), false, `${name} 不应越出 simulator 反向依赖 ${specifier}`);
      assert.equal(legacyModules.has(resolved), false, `${name} 不应依赖 Legacy 模块 ${resolved}`);
      visit(resolved);
    }
  };
  for (const name of roots) visit(name);
  for (const name of ['device.mjs', 'profile.mjs', 'values.mjs', 'behavior.mjs', 'gatt-error.mjs', 'scheduler.mjs', 'uuid.mjs']) {
    assert.equal(visited.has(name), true, `通用运行时 import 图应包含 P1 模块 ${name}`);
  }
});
