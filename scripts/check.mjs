#!/usr/bin/env node
// P2-14 maintainability: one command for JS syntax + ESLint across electron and simulator,
// plus syntax checks for root tooling scripts (release/package/Android helpers).
// Optional `--with-tests` also runs each package's `node --test` unit suite.
// Swift, Android, Playwright UI and Electron native e2e suites are intentionally out of scope.

import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { dirname, extname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { getLanguage, languageFromArgs, translate } from './i18n.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const rawArgs = process.argv.slice(2);
let language;
try {
  language = languageFromArgs(rawArgs) ?? getLanguage();
} catch (error) {
  console.error(error.message);
  process.exit(2);
}
const t = (text) => translate(text, language);
// Remove --lang/--lang= from the argv seen by the flag parser (the language was resolved above).
const cliArgs = [];
for (let index = 0; index < rawArgs.length; index += 1) {
  const arg = rawArgs[index];
  if (arg === '--lang') { index += 1; continue; }
  if (arg.startsWith('--lang=')) continue;
  cliArgs.push(arg);
}

const help = `用法: node scripts/check.mjs [--with-tests] [--lang en|zh-CN]

步骤:
  1. node --check 逐个检查 electron 与 simulator 的 JS 文件语法
  2. 在两个包中运行 ESLint 9（等价于各自的 npm run lint）
  3. 可选: --with-tests 运行两个包的 node --test 单测（不含 Playwright UI/e2e）

选项:
  --lang <en|zh-CN>  输出语言（默认 en；也可用 BLE2WIFI_LANG）

也可用: npm run check / npm run check:tests`;

const knownFlags = new Set(['--with-tests', '--tests']);
if (cliArgs.includes('--help') || cliArgs.includes('-h')) {
  console.log(t(help));
  process.exit(0);
}
const unknownFlags = cliArgs.filter((flag) => !knownFlags.has(flag));
if (unknownFlags.length > 0) {
  console.error(t(`未知参数: ${unknownFlags.join(' ')}\n`));
  console.error(t(help));
  process.exit(2);
}
const withTests = cliArgs.some((flag) => knownFlags.has(flag));

const packages = [
  {
    name: 'electron',
    dir: join(root, 'electron'),
    extensions: new Set(['.mjs', '.js', '.cjs']),
    ignoredDirs: new Set(['node_modules', 'out', 'test-results', 'playwright-report']),
  },
  {
    name: 'simulator',
    dir: join(root, 'simulator'),
    extensions: new Set(['.mjs']),
    ignoredDirs: new Set(['node_modules']),
  },
];

function collectJsFiles(dir, { extensions, ignoredDirs }) {
  const files = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (!ignoredDirs.has(entry.name)) files.push(...collectJsFiles(join(dir, entry.name), { extensions, ignoredDirs }));
    } else if (entry.isFile() && extensions.has(extname(entry.name))) {
      files.push(join(dir, entry.name));
    }
  }
  return files.sort();
}

const failures = [];
console.log('P2-14 static check (electron + simulator + root scripts)');

// 1. Syntax: node --check on every JS file in the lint scope (same ignores as ESLint).
let syntaxFileCount = 0;
for (const pkg of packages) {
  const files = collectJsFiles(pkg.dir, pkg);
  syntaxFileCount += files.length;
  let failed = 0;
  for (const file of files) {
    const result = spawnSync(process.execPath, ['--check', file], { encoding: 'utf8' });
    if (result.status !== 0) {
      failed += 1;
      console.error(`  FAIL node --check ${relative(root, file)}`);
      if (result.stderr) console.error(result.stderr.trimEnd());
    }
  }
  if (failed > 0) failures.push(`${pkg.name}: ${failed} 个文件 node --check 失败`);
  console.log(t(`  ${failed === 0 ? 'OK' : 'FAIL'} ${pkg.name}: node --check ${files.length - failed}/${files.length} 个 JS 文件`));
}

// 1b. Root scripts have no ESLint config, but every executable helper must at least parse.
const rootScriptDir = join(root, 'scripts');
const rootScripts = existsSync(rootScriptDir)
  ? readdirSync(rootScriptDir).filter((name) => name.endsWith('.mjs')).sort()
  : [];
{
  syntaxFileCount += rootScripts.length;
  let failed = 0;
  for (const name of rootScripts) {
    const result = spawnSync(process.execPath, ['--check', join(rootScriptDir, name)], { encoding: 'utf8' });
    if (result.status !== 0) {
      failed += 1;
      console.error(`  FAIL node --check scripts/${name}`);
      if (result.stderr) console.error(result.stderr.trimEnd());
    }
  }
  if (failed > 0) failures.push(`scripts: ${failed} 个文件 node --check 失败`);
  console.log(t(`  ${failed === 0 ? 'OK' : 'FAIL'} scripts: node --check ${rootScripts.length - failed}/${rootScripts.length} 个 JS 文件`));
}

// 2. ESLint: use each package's local install so no global/npx network access is needed.
for (const pkg of packages) {
  const eslintBin = join(pkg.dir, 'node_modules', 'eslint', 'bin', 'eslint.js');
  if (!existsSync(eslintBin)) {
    console.error(t(`  FAIL ${pkg.name}: 找不到 ${relative(root, eslintBin)}；请先在 ${pkg.name}/ 执行 npm install`));
    failures.push(`${pkg.name}: 未安装 eslint（需要 npm install）`);
    continue;
  }
  console.log(t(`\n[eslint] ${pkg.name}: eslint . --max-warnings 0`));
  const result = spawnSync(process.execPath, [eslintBin, '.', '--max-warnings', '0'], { cwd: pkg.dir, stdio: 'inherit' });
  if (result.error) console.error(result.error.message);
  if (result.status !== 0) failures.push(`${pkg.name}: ESLint 未通过`);
  else console.log(t(`  OK ${pkg.name}: ESLint 通过`));
}

// 3. Optional unit tests (kept out of the default static-check path; no Playwright/SDK suites).
if (withTests) {
  if (failures.length > 0) {
    console.log(t('\n[test] 静态检查未通过，跳过 node --test。'));
  } else {
    for (const pkg of packages) {
      console.log(`\n[test] ${pkg.name}: node --test`);
      // Package tests assert original runtime messages; use the package's test-locale bootstrap
      // (which defaults BLE2WIFI_LANG to zh-CN) when present, just like each package's `npm test`.
      const testArgs = existsSync(join(pkg.dir, 'test-locale.mjs'))
        ? ['--import', './test-locale.mjs', '--test']
        : ['--test'];
      const result = spawnSync(process.execPath, testArgs, { cwd: pkg.dir, stdio: 'inherit' });
      if (result.error) console.error(result.error.message);
      if (result.status !== 0) failures.push(`${pkg.name}: node --test 未通过`);
      else console.log(t(`  OK ${pkg.name}: node --test 通过`));
    }
  }
} else {
  console.log(t('\n[test] 跳过 node --test（加 --with-tests 可一并运行两个包的单测）。'));
}

if (failures.length > 0) {
  console.error(t(`\ncheck 未通过 (${failures.length} 项):`));
  for (const failure of failures) console.error('  - ' + t(failure));
  process.exit(1);
}
console.log(t(`\ncheck 通过: ${syntaxFileCount} 个 JS 文件语法正常，electron/simulator ESLint 通过` +
  `${withTests ? '，两个包 node --test 通过' : ''}。`));
