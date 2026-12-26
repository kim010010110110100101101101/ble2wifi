#!/usr/bin/env node
// BLE2WiFi release readiness check (no external npm dependencies).
//
// Verifies licensing/community docs, English README, package/Podspec/Maven metadata,
// CI + release workflows, and (unless --skip-pack) the simulator npm tarball contents via
// `npm pack --dry-run --json`.
//
// Usage: node scripts/release-check.mjs [--skip-pack] [--tag vX.Y.Z]
// Exit codes: 0 = all checks pass, 1 = at least one check failed, 2 = bad usage.

import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, realpathSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const REPO = 'https://github.com/kim010010110110100101101101/ble2wifi';
const SIMULATOR_URL = REPO;

const HELP = [
  'Usage: node scripts/release-check.mjs [--skip-pack] [--tag <tag>]',
  '',
  'Checks release readiness for BLE2WiFi:',
  '  - required files, LICENSE/NOTICE/THIRD_PARTY_NOTICES.md, English README',
  '  - simulator/electron package metadata, Podspec, Android Maven POM metadata',
  '  - CI and release workflow contents (YAML parsed when python3+PyYAML or ruby is available)',
  '  - simulator npm tarball via npm pack --dry-run --json',
  '',
  'Options:',
  '  --skip-pack     skip the npm pack dry-run',
  '  --tag <tag>     verify the release tag (v0.1.1 or 0.1.1) matches all manifest versions',
  '  --help, -h      show this help',
  '',
].join('\n');

const argv = process.argv.slice(2);
let skipPack = false;
let tag = null;
for (let i = 0; i < argv.length; i += 1) {
  const arg = argv[i];
  if (arg === '--help' || arg === '-h') { console.log(HELP); process.exit(0); }
  if (arg === '--skip-pack') { skipPack = true; continue; }
  if (arg === '--tag' || arg.startsWith('--tag=')) {
    tag = arg === '--tag' ? argv[++i] : arg.slice('--tag='.length);
    if (!tag || tag.startsWith('--')) { console.error('release-check: --tag requires a value\n'); console.error(HELP); process.exit(2); }
    continue;
  }
  console.error(`release-check: unknown argument: ${arg}\n`);
  console.error(HELP);
  process.exit(2);
}

const passed = [];
const failed = [];
const skipped = [];

function section(title) { console.log(`\n== ${title} ==`); }
function assert(condition, message) { if (!condition) throw new Error(message); }
function read(rel) {
  const path = join(root, rel);
  assert(existsSync(path) && statSync(path).isFile(), `missing file: ${rel}`);
  return readFileSync(path, 'utf8');
}
function readJson(rel) {
  try { return JSON.parse(read(rel)); }
  catch (error) { throw new Error(`${rel} is not valid JSON: ${error.message}`); }
}
function git(args) {
  return spawnSync('git', ['-C', root, ...args], { encoding: 'utf8' });
}
function workingTreeFiles(patterns) {
  const listed = git(['ls-files', '-z', '--cached', '--others', '--exclude-standard', '--', ...patterns]);
  assert(listed.status === 0, `git ls-files failed: ${(listed.stderr || '').trim()}`);
  return listed.stdout.split('\0').filter((rel) => rel && existsSync(join(root, rel)));
}
async function check(label, fn) {
  try {
    const detail = await fn();
    if (detail && typeof detail === 'object' && detail.skip) {
      skipped.push({ label, reason: detail.skip });
      console.log(`  SKIP  ${label} (${detail.skip})`);
    } else {
      passed.push(label);
      console.log(`  PASS  ${label}${detail ? ` (${detail})` : ''}`);
    }
  } catch (error) {
    failed.push({ label, reason: error.message });
    console.log(`  FAIL  ${label}: ${error.message}`);
  }
}
function requireFiles(label, rels) {
  const missing = rels.filter((rel) => !existsSync(join(root, rel)));
  assert(missing.length === 0, `missing: ${missing.join(', ')}`);
  return `${rels.length} present`;
}

console.log('BLE2WiFi release readiness check');
console.log(`root: ${root}`);
console.log(`repository: ${REPO}`);

// ---------------------------------------------------------------------------
// 1. Required files
// ---------------------------------------------------------------------------
section('Required files');
await check('legal and community files', () => requireFiles('legal/docs', [
  'LICENSE', 'NOTICE', 'THIRD_PARTY_NOTICES.md', 'README.md', 'README.zh-CN.md', 'README.en.md',
  'CONTRIBUTING.md', 'SECURITY.md', 'CHANGELOG.md', 'CODE_OF_CONDUCT.md', 'SUPPORT.md',
  'RELEASING.md', '.github/CODEOWNERS', '.github/PULL_REQUEST_TEMPLATE.md',
  '.github/ISSUE_TEMPLATE/bug_report.yml', '.github/ISSUE_TEMPLATE/feature_request.yml',
  '.github/ISSUE_TEMPLATE/config.yml', 'package.json',
]));
await check('release automation files', () => requireFiles('automation', [
  '.github/workflows/ci.yml', '.github/workflows/release.yml',
  'scripts/release-check.mjs', 'scripts/check.mjs', 'scripts/sdk-selfcheck.mjs',
  'scripts/real-device-preflight.mjs', 'scripts/package-smoke.mjs',
  'scripts/android-api-diff.mjs', 'scripts/android-smoke.mjs', 'scripts/release-assets-verify.mjs',
  'electron/e2e/i18n.spec.mjs', 'electron/e2e/language.mjs',
  'electron/e2e/native-language.spec.mjs', 'ios/demo/verify-localization.mjs',
  'scripts/i18n.mjs', 'scripts/i18n-messages.mjs', 'scripts/i18n.test.mjs', 'scripts/test-locale.mjs',
  'android/sdk/runtime/src/test/java/dev/ble2wifi/BridgeSocketTest.java',
  'android/sdk/runtime/src/test/java/dev/ble2wifi/BridgeBleCompatTest.java',
  'android/sdk/runtime/src/test/java/dev/ble2wifi/ScanRecordTest.java',
]));
await check('simulator package files', () => requireFiles('simulator', [
  'simulator/package.json', 'simulator/package-lock.json', 'simulator/server.mjs',
  'simulator/serve-profile.mjs', 'simulator/pack-loader.mjs', 'simulator/profile.mjs',
  'simulator/device.mjs', 'simulator/device-profile-v3.schema.json', 'simulator/packs.mjs',
  'simulator/packs/legacy-vci.mjs', 'simulator/packs/demo-heart-rate-band.mjs',
  'simulator/packs/demo-uart-echo.mjs', 'simulator/eslint.config.mjs',
  'simulator/pack-loader.mjs', 'simulator/capture.mjs', 'simulator/capture-cli.mjs',
  'simulator/i18n.mjs', 'simulator/i18n-messages.mjs', 'simulator/i18n.test.mjs',
]));
await check('electron package files', () => requireFiles('electron', [
  'electron/package.json', 'electron/package-lock.json', 'electron/main.mjs',
  'electron/preload.cjs', 'electron/eslint.config.mjs', 'electron/ui/i18n.js',
  'electron/ui/index.html', 'electron/i18n.mjs', 'electron/i18n-messages.mjs',
  'electron/i18n.test.mjs', 'electron/ipc.mjs', 'electron/test-locale.mjs',
]));
await check('SDK files (iOS + Android)', () => requireFiles('sdk', [
  'ios/sdk/BLE2WiFi.podspec', 'BLE2WiFi.podspec', 'ios/sdk/Package.swift', 'ios/sdk/Sources/BLE2WiFi/Central.swift',
  'android/sdk/build.gradle', 'android/sdk/settings.gradle', 'android/sdk/runtime/build.gradle',
  'android/sdk/hook/build.gradle', 'android/gradlew',
]));
await check('docs and examples', () => requireFiles('docs', [
  'examples/custom-device/device-profile.json', 'examples/custom-device/capture.json',
  'examples/hooks-pack/checksum-pack.mjs', 'docs/device-profile-v3.md', 'docs/capture-format.md',
  'docs/sdk-coverage.md', 'docs/real-device-acceptance.md',
  'docs/development-plan.md', 'sdk-coverage.json', 'protocol/README.md',
  'protocol/ACCEPTANCE.md', 'ios/README.md', 'android/README.md', 'electron/README.md',
]));

// ---------------------------------------------------------------------------
// 2. Licensing
// ---------------------------------------------------------------------------
section('Licensing');
await check('LICENSE is the full Apache-2.0 text', () => {
  const text = read('LICENSE');
  for (const marker of ['Apache License', 'Version 2.0, January 2004',
    'TERMS AND CONDITIONS FOR USE, REPRODUCTION, AND DISTRIBUTION',
    'END OF TERMS AND CONDITIONS', 'http://www.apache.org/licenses/LICENSE-2.0',
    'Copyright 2026 BLE2WiFi contributors']) assert(text.includes(marker), `missing text: ${marker}`);
  assert(text.length > 10000, `unexpectedly short LICENSE (${text.length} chars)`);
  const lines = text.trimEnd().split('\n').length;
  assert(lines >= 190, `expected a full license (got ${lines} lines)`);
  return `${lines} lines, ${text.length} chars`;
});
await check('NOTICE attribution', () => {
  const text = read('NOTICE');
  assert(text.includes('Copyright 2026 BLE2WiFi contributors'), 'missing copyright line');
  assert(text.includes('Apache License, Version 2.0'), 'missing Apache-2.0 reference');
  assert(text.includes('THIRD_PARTY_NOTICES.md'), 'missing pointer to third-party notices');
  return 'copyright + Apache-2.0 reference present';
});
await check('THIRD_PARTY_NOTICES covers principal dependencies', () => {
  const text = read('THIRD_PARTY_NOTICES.md');
  for (const name of ['ws', 'Electron', 'lucide-static', 'Playwright', 'ESLint', 'Ajv', 'OkHttp', 'ASM']) {
    assert(text.toLowerCase().includes(name.toLowerCase()), `missing dependency: ${name}`);
  }
  for (const license of ['Apache-2.0', 'MIT', 'ISC', 'BSD-3-Clause']) assert(text.includes(license), `missing license: ${license}`);
  assert(/has \*\*no third-party runtime dependencies\*\*/i.test(text), 'must state that the iOS SDK has no third-party runtime dependencies');
  return 'runtime + build/test deps listed';
});
await check('distributable artifacts bundle LICENSE / NOTICE / THIRD_PARTY_NOTICES', () => {
  const copies = [
    'simulator/LICENSE', 'simulator/NOTICE', 'simulator/THIRD_PARTY_NOTICES.md',
    'android/sdk/runtime/src/main/resources/META-INF/LICENSE',
    'android/sdk/runtime/src/main/resources/META-INF/NOTICE',
    'android/sdk/runtime/src/main/resources/META-INF/THIRD_PARTY_NOTICES.md',
    // AGP strips LICENSE/NOTICE from classes.jar META-INF, so the AAR carries all three
    // under assets/licenses as well; the hook plugin JAR keeps its META-INF copies.
    'android/sdk/runtime/src/main/assets/licenses/LICENSE',
    'android/sdk/runtime/src/main/assets/licenses/NOTICE',
    'android/sdk/runtime/src/main/assets/licenses/THIRD_PARTY_NOTICES.md',
    'android/sdk/hook/src/main/resources/META-INF/LICENSE',
    'android/sdk/hook/src/main/resources/META-INF/NOTICE',
    'android/sdk/hook/src/main/resources/META-INF/THIRD_PARTY_NOTICES.md',
  ];
  for (const rel of copies) {
    const base = rel.split('/').pop();
    assert(read(rel) === read(base), `${rel} must be an exact copy of root ${base}`);
  }
  const files = readJson('simulator/package.json').files || [];
  for (const name of ['LICENSE', 'NOTICE', 'THIRD_PARTY_NOTICES.md']) {
    assert(files.includes(name), `simulator/package.json files must include ${name}`);
  }
  return `${copies.length} payload copies match root legal files`;
});

// ---------------------------------------------------------------------------
// 2b. Release hygiene: do not publish personal emails or device identifiers
// ---------------------------------------------------------------------------
section('Release hygiene');
await check('tracked documentation contains no unredacted emails, Apple signing identities or device UDIDs', () => {
  const files = workingTreeFiles(['*.md']);
  const allowedEmails = /(?:github\.com|users\.noreply\.github\.com|example\.(?:test|com|invalid)|\.invalid)$/i;
  const findings = [];
  for (const rel of files) {
    const text = read(rel);
    for (const match of text.matchAll(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g)) {
      if (!allowedEmails.test(match[0])) findings.push(`${rel}: email ${match[0]}`);
    }
    for (const match of text.matchAll(/\b[0-9A-F]{8}-[0-9A-F]{16}\b/g)) {
      findings.push(`${rel}: device-UDID-like identifier ${match[0]}`);
    }
    for (const match of text.matchAll(/Apple Development:\s*([^\s<(][^\n<]*)/g)) {
      findings.push(`${rel}: unredacted signing identity ${match[1].slice(0, 40)}`);
    }
    for (const match of text.matchAll(/(?:team|Team)\s+`?([A-Z0-9]{10})`?/g)) {
      findings.push(`${rel}: Apple team-like identifier ${match[1]}`);
    }
  }
  assert(findings.length === 0, findings.slice(0, 8).join('; '));
  return `${files.length} Markdown files scanned`;
});
await check('repository sources contain no hardcoded local home-directory paths', () => {
  const exts = ['*.mjs', '*.js', '*.cjs', '*.json', '*.gradle', '*.java', '*.kt', '*.swift', '*.m', '*.h',
    '*.yml', '*.yaml', '*.plist', '*.pbxproj', '*.sh', '*.properties', '*.txt', '*.md'];
  const files = workingTreeFiles(exts);
  const findings = [];
  for (const rel of files) {
    const text = read(rel);
    for (const match of text.matchAll(/\/Users\/([A-Za-z0-9._-]+)/g)) {
      if (match[1] === 'Shared') continue;
      findings.push(`${rel}: ${match[0]}`);
    }
  }
  assert(findings.length === 0, findings.slice(0, 8).join('; '));
  return `${files.length} source/doc files scanned`;
});

// ---------------------------------------------------------------------------
// 3. English README (primary) and Chinese README
// ---------------------------------------------------------------------------
section('English README');
await check('README.md (English primary) length is 150-320 lines', () => {
  const text = read('README.md');
  const count = text.trimEnd().split('\n').length;
  assert(count >= 150 && count <= 320, `got ${count} lines (expected 150-320)`);
  return `${count} lines`;
});
await check('README.md covers required sections and language links', () => {
  const text = read('README.md');
  for (const heading of ['## Interface and documentation language', '## Features', '## Quick start', '## Path A', '## Connecting apps', '## Testing',
    '## Capability boundaries', '## Documentation', '## License']) {
    assert(text.includes(heading), `missing section: ${heading}`);
  }
  for (const term of ['DeviceProfile', 'serve-profile.mjs', 'iOS', 'Android', 'Playwright', 'Apache License, Version 2.0', REPO]) {
    assert(text.includes(term), `missing topic: ${term}`);
  }
  assert(text.includes('README.zh-CN.md'), 'README.md must link the Chinese README');
  assert(read('README.zh-CN.md').includes('README.md'), 'README.zh-CN.md must link the English README');
  return 'all required sections present';
});
await check('README.md relative links resolve', () => {
  const text = read('README.md');
  const links = [...text.matchAll(/\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g)].map((match) => match[1]);
  const broken = [];
  let checked = 0;
  for (const raw of links) {
    let target = raw.replace(/^<|>$/g, '');
    if (/^(?:[a-z][a-z0-9+.-]*:|#)/i.test(target)) continue;
    target = target.split('#')[0].split('?')[0];
    if (!target) continue;
    try { target = decodeURIComponent(target); } catch { /* keep as-is */ }
    checked += 1;
    if (!existsSync(resolve(root, target))) broken.push(raw);
  }
  assert(checked >= 12, `only ${checked} relative links found`);
  assert(broken.length === 0, `broken links: ${broken.join(', ')}`);
  return `${checked} links checked`;
});
await check('README.md npm scripts exist in the root package.json', () => {
  const scripts = readJson('package.json').scripts || {};
  const names = new Set();
  for (const line of read('README.md').split('\n')) {
    for (const match of line.matchAll(/npm run ([a-z0-9:_-]+)/g)) {
      const name = match[1];
      if (scripts[name]) { names.add(name); continue; }
      // Commands such as `(cd simulator && npm ci && npm run lint && npm test)` use package-level scripts.
      if (/\(cd (?:simulator|electron) &&/.test(line)) continue;
      throw new Error(`root package.json is missing script referenced by README.md: ${name}`);
    }
  }
  assert(names.size >= 8, `expected at least 8 root npm scripts in README.md, found ${names.size}`);
  return [...names].sort().join(', ');
});

// ---------------------------------------------------------------------------
// 3b. Bilingual documentation layout (English primary + *.zh-CN.md copies)
// ---------------------------------------------------------------------------
section('Bilingual documentation');
const bilingualPairs = [
  'README.md',
  'ios/README.md', 'android/README.md', 'electron/README.md', 'ios/demo/README.md',
  ...['device-profile-v3', 'capture-format', 'sdk-coverage', 'real-device-acceptance',
    'development-plan'].map((name) => 'docs/' + name + '.md'),
  ...['README', 'PROJECTS', 'ACCEPTANCE'].map((name) => 'protocol/' + name + '.md'),
  'examples/custom-device/README.md', 'examples/hooks-pack/README.md',
];
await check('every English-primary guide has a zh-CN copy and visible language switcher', () => {
  const missing = [];
  for (const en of bilingualPairs) {
    const zh = en.replace(/\.md$/, '.zh-CN.md');
    if (!existsSync(join(root, zh))) { missing.push(zh); continue; }
    const enText = read(en);
    const zhText = read(zh);
    if (!new RegExp('\\]\\([^)]*' + zh.split('/').pop().replace(/[.]/g, '\\.') + '(?:#[^)]*)?\\)').test(enText)) missing.push(`${en}: link to ${zh.split('/').pop()}`);
    if (!/\]\([^)]*\.md(?:#[^)]*)?\)/.test(zhText) || !/English/.test(zhText)) missing.push(`${zh}: link back to English`);
    // Headings inside fenced examples (shell/Podfile comments, expected output) are not
    // document headings; strip fenced blocks before checking translated headings.
    const prose = enText.replace(/^```[\s\S]*?^```/gm, '');
    const cjkHeadings = prose.split('\n').filter((line) => /^#{1,6}\s/.test(line) && /[\u4e00-\u9fff]/.test(line));
    if (cjkHeadings.length) missing.push(`${en}: untranslated heading(s): ${cjkHeadings[0].slice(0, 60)}`);
  }
  assert(missing.length === 0, missing.slice(0, 10).join('; '));
  return `${bilingualPairs.length} English/Chinese pairs with switchers`;
});
await check('relative Markdown links resolve across bilingual documentation', () => {
  const files = workingTreeFiles(['*.md']);
  const broken = [];
  let checked = 0;
  for (const rel of files) {
    const text = read(rel).replace(/^```[\s\S]*?^```/gm, '').replace(/`[^`\n]*`/g, '');
    for (const match of text.matchAll(/\[[^\]\n]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g)) {
      let raw = match[1].replace(/^<|>$/g, '');
      if (/^(?:[a-z][a-z0-9+.-]*:|#)/i.test(raw)) continue;
      let target = raw.split('#')[0].split('?')[0];
      if (!target) continue;
      try { target = decodeURIComponent(target); } catch { /* keep */ }
      checked += 1;
      if (!existsSync(resolve(dirname(join(root, rel)), target))) broken.push(`${rel} -> ${raw}`);
    }
  }
  assert(broken.length === 0, broken.slice(0, 10).join('; '));
  return `${checked} relative links in ${files.length} Markdown files`;
});

// ---------------------------------------------------------------------------
// 3c. Electron UI i18n contract (English default, persisted zh-CN switch)
// ---------------------------------------------------------------------------
section('Electron UI i18n');
await check('renderer defaults to English with a visible persisted zh-CN switch', () => {
  const i18n = read('electron/ui/i18n.js');
  const html = read('electron/ui/index.html');
  const main = read('electron/main.mjs');
  for (const marker of ["const LANGUAGE_STORAGE_KEY = 'ble2wifi.ui.language'", "const DEFAULT_LANGUAGE = 'en'",
    "'zh-CN'", 'data-i18n', 'setLanguage', 'localStorage.setItem']) {
    assert(i18n.includes(marker), `electron/ui/i18n.js missing: ${marker}`);
  }
  assert(html.includes('<html lang="en">'), 'index.html must default to html lang=en');
  assert(html.includes('src="i18n.js"'), 'index.html must load i18n.js before UI modules');
  assert(html.indexOf('src="i18n.js"') < html.indexOf('src="mock-directory.js"'), 'i18n.js must load before UI modules');
  for (const marker of ['id="language-switch"', 'id="language-english"', 'data-language="en"',
    'id="language-chinese"', 'data-language="zh-CN"', 'aria-pressed="true"']) {
    assert(html.includes(marker), `index.html missing language switch marker: ${marker}`);
  }
  assert(!main.includes('page-title-updated') && !main.includes("title: mockStorage.isolated"),
    'native window title must follow the renderer language instead of freezing a Chinese-only title');
  assert(read('electron/e2e/i18n.spec.mjs').includes('defaults to English'), 'missing English-default Playwright test');
  return 'English default + English/简体中文 switch + localStorage + localized window title';
});

// ---------------------------------------------------------------------------
// 3d. Runtime CLI/backend i18n (English default, --lang/BLE2WIFI_LANG zh-CN)
// ---------------------------------------------------------------------------
section('Runtime i18n');
const cleanLangEnv = { ...process.env };
delete cleanLangEnv.BLE2WIFI_LANG;
const runCli = (args, extraEnv = {}) => spawnSync(process.execPath, args, {
  cwd: root, encoding: 'utf8', timeout: 30000, env: { ...cleanLangEnv, ...extraEnv },
});
const hasCjk = (text) => /[\u3400-\u9fff]/.test(text);
await check('CLI help and diagnostics default to English with no Chinese output', () => {
  const cases = [
    ['simulator/serve-profile.mjs', ['--help'], 'Usage:'],
    ['simulator/capture-cli.mjs', ['--help'], 'Usage:'],
    ['scripts/real-device-preflight.mjs', ['--help'], 'Usage:'],
    ['scripts/sdk-selfcheck.mjs', ['--help'], 'Usage:'],
  ];
  for (const [script, args, expected] of cases) {
    const result = runCli([script, ...args]);
    assert(result.status === 0, `${script} ${args.join(' ')} exited ${result.status}: ${(result.stderr || '').trim().slice(0, 200)}`);
    assert(result.stdout.includes(expected), `${script} default help missing ${JSON.stringify(expected)}`);
    assert(!hasCjk(result.stdout) && !hasCjk(result.stderr), `${script} default output contains Chinese`);
  }
  const checkRun = runCli(['simulator/serve-profile.mjs', '--check', '--profile', 'examples/custom-device/device-profile.json']);
  assert(checkRun.status === 0, `serve-profile --check exited ${checkRun.status}: ${(checkRun.stderr || '').trim().slice(0, 200)}`);
  assert(checkRun.stdout.includes('Profile / Pack validation passed (1).'), 'serve-profile English check summary missing');
  assert(!hasCjk(checkRun.stdout) && !hasCjk(checkRun.stderr), 'serve-profile --check default output contains Chinese');
  return 'serve-profile, capture-cli, real-device-preflight and sdk-selfcheck default to English';
});
await check('Chinese CLI switching works via --lang zh-CN and BLE2WIFI_LANG', () => {
  const flag = runCli(['simulator/serve-profile.mjs', '--lang', 'zh-CN', '--help']);
  assert(flag.status === 0 && flag.stdout.includes('用法:'), 'serve-profile --lang zh-CN --help did not print Chinese usage');
  const envZh = runCli(['scripts/sdk-selfcheck.mjs', '--help'], { BLE2WIFI_LANG: 'zh-CN' });
  assert(envZh.status === 0 && envZh.stdout.includes('用法:'), 'sdk-selfcheck BLE2WIFI_LANG=zh-CN did not print Chinese usage');
  const bad = runCli(['scripts/real-device-preflight.mjs', '--lang', 'fr']);
  assert(bad.status !== 0 && /Unsupported language: fr/.test(`${bad.stdout}${bad.stderr}`), 'invalid --lang must fail clearly');
  const badEnv = runCli(['simulator/serve-profile.mjs', '--help'], { BLE2WIFI_LANG: 'fr' });
  assert(badEnv.status !== 0 && /Invalid BLE2WIFI_LANG value: fr/.test(`${badEnv.stdout}${badEnv.stderr}`), 'invalid BLE2WIFI_LANG must fail clearly');
  return '--lang/BLE2WIFI_LANG zh-CN switch and invalid-value errors verified';
});
await check('runtime catalogs, backend language sync and iOS Demo localization are wired', () => {
  for (const [file, minEntries] of [['simulator/i18n-messages.mjs', 500], ['electron/i18n-messages.mjs', 80], ['scripts/i18n-messages.mjs', 400]]) {
    const text = read(file);
    assert(text.length > minEntries * 20, `${file} is unexpectedly small`);
    assert(text.includes('enMessages'), `${file} must export enMessages`);
  }
  const preload = read('electron/preload.cjs');
  const uiI18n = read('electron/ui/i18n.js');
  const ipc = read('electron/ipc.mjs');
  assert(preload.includes("setLanguage: call('setLanguage')"), 'preload must expose setLanguage');
  assert(uiI18n.includes('setLanguage') && uiI18n.includes('bleBridge'), 'renderer must sync the backend language');
  assert(ipc.includes('Invalid IPC source'), 'IPC boundary must validate the sender');
  const iosAudit = runCli(['ios/demo/verify-localization.mjs']);
  assert(iosAudit.status === 0 && iosAudit.stdout.includes('localization audit OK'), `iOS localization audit failed: ${(iosAudit.stderr || iosAudit.stdout).trim().slice(0, 200)}`);
  return 'simulator/electron/scripts catalogs + preload/UI language sync + iOS Demo 109-key audit';
});
await check('test titles are English across simulator, Electron and scripts suites', () => {
  const files = [
    ...readdirSync(join(root, 'simulator')).filter((n) => n.endsWith('.test.mjs')).map((n) => `simulator/${n}`),
    ...readdirSync(join(root, 'electron')).filter((n) => n.endsWith('.test.mjs')).map((n) => `electron/${n}`),
    ...readdirSync(join(root, 'scripts')).filter((n) => n.endsWith('.test.mjs')).map((n) => `scripts/${n}`),
    ...readdirSync(join(root, 'electron/e2e')).filter((n) => n.endsWith('.spec.mjs')).map((n) => `electron/e2e/${n}`),
  ];
  const bad = [];
  for (const file of files) {
    for (const line of read(file).split('\n')) {
      if (/^\s*(?:test|it|describe)\(['"`]/.test(line) && hasCjk(line)) bad.push(`${file}: ${line.trim().slice(0, 70)}`);
    }
  }
  assert(bad.length === 0, `Chinese test titles remain: ${bad.slice(0, 6).join('; ')}`);
  return `${files.length} test files checked; all test titles English`;
});

// ---------------------------------------------------------------------------
// 4. Package manifests and versions
// ---------------------------------------------------------------------------
section('Package metadata');
let simulatorPkg;
let electronPkg;
let rootPkg;
await check('simulator/package.json is publishable metadata', () => {
  simulatorPkg = readJson('simulator/package.json');
  const missing = ['name', 'version', 'description', 'license', 'author', 'homepage', 'bugs', 'repository',
    'keywords', 'files', 'engines', 'bin', 'scripts'].filter((key) => simulatorPkg[key] === undefined);
  assert(missing.length === 0, `missing fields: ${missing.join(', ')}`);
  assert(simulatorPkg.name === 'ble2wifi-simulator', `unexpected name: ${simulatorPkg.name}`);
  assert(simulatorPkg.private !== true, 'simulator package must not be private');
  assert(simulatorPkg.license === 'Apache-2.0', `license is ${simulatorPkg.license}`);
  assert(simulatorPkg.repository?.url === `git+${REPO}.git`, 'simulator repository URL differs from the canonical URL');
  assert(simulatorPkg.repository?.directory === 'simulator', 'repository.directory must be simulator');
  assert(simulatorPkg.homepage === `${REPO}#readme`, 'simulator homepage differs from the canonical README URL');
  assert(simulatorPkg.bugs?.url === `${REPO}/issues`, 'simulator bugs.url differs from the canonical issues URL');
  assert(String(simulatorPkg.engines?.node || '').includes('22.12'), 'engines.node must require Node >=22.12');
  assert(simulatorPkg.bin?.['ble2wifi-serve-profile'] === 'serve-profile.mjs', 'bin must expose ble2wifi-serve-profile -> serve-profile.mjs');
  assert(simulatorPkg.bin?.['ble2wifi-capture'] === 'capture-cli.mjs', 'bin must expose ble2wifi-capture -> capture-cli.mjs');
  assert(Array.isArray(simulatorPkg.files) && simulatorPkg.files.includes('packs/') && simulatorPkg.files.includes('*.mjs'), 'files must cover *.mjs and packs/');
  assert(simulatorPkg.files.some((pattern) => pattern.includes('*.test.mjs')), 'files must exclude *.test.mjs');
  assert(simulatorPkg.files.includes('device-profile-v3.schema.json'), 'files must include device-profile-v3.schema.json');
  for (const script of ['test', 'lint', 'test:ios', 'serve:profile']) assert(simulatorPkg.scripts?.[script], `missing script: ${script}`);
  assert(simulatorPkg.scripts['serve:profile'] === 'node serve-profile.mjs', 'serve:profile script should work inside the packed package');
  return `${simulatorPkg.name}@${simulatorPkg.version}, bin keys: ${Object.keys(simulatorPkg.bin).join(', ')}`;
});
await check('electron/package.json is complete and private', () => {
  electronPkg = readJson('electron/package.json');
  const missing = ['name', 'version', 'description', 'license', 'author', 'homepage', 'bugs', 'repository', 'keywords',
    'private', 'engines', 'scripts'].filter((key) => electronPkg[key] === undefined);
  assert(missing.length === 0, `missing fields: ${missing.join(', ')}`);
  assert(electronPkg.name === 'ble2wifi-desktop', `unexpected name: ${electronPkg.name}`);
  assert(electronPkg.private === true, 'electron package must stay private');
  assert(electronPkg.license === 'Apache-2.0', `license is ${electronPkg.license}`);
  assert(electronPkg.repository?.directory === 'electron', 'repository.directory must be electron');
  assert(electronPkg.repository?.url === `git+${REPO}.git`, 'electron repository URL differs from the canonical URL');
  for (const script of ['start', 'lint', 'test', 'test:ui', 'package']) assert(electronPkg.scripts?.[script], `missing script: ${script}`);
  for (const resource of ['../LICENSE', '../NOTICE', '../THIRD_PARTY_NOTICES.md']) {
    assert(electronPkg.scripts.package.includes(`--extra-resource=${resource}`), `package script must bundle ${resource}`);
  }
  assert(electronPkg.dependencies?.['ble2wifi-simulator'] === 'file:../simulator', 'missing local simulator dependency');
  return `${electronPkg.name}@${electronPkg.version} (private)`;
});
let versions;
await check('versions are consistent across manifests', () => {
  rootPkg = readJson('package.json');
  const podspec = read('ios/sdk/BLE2WiFi.podspec');
  const runtimeGradle = read('android/sdk/runtime/build.gradle');
  const hookGradle = read('android/sdk/hook/build.gradle');
  versions = {
    root: rootPkg.version,
    simulator: simulatorPkg?.version,
    electron: electronPkg?.version,
    podspec: podspec.match(/spec\.version\s*=\s*'([^']+)'/)?.[1],
    androidRuntime: runtimeGradle.match(/\bversion\s*=\s*'([^']+)'/)?.[1],
    androidHook: hookGradle.match(/^version\s*=\s*'([^']+)'/m)?.[1],
  };
  for (const [name, value] of Object.entries(versions)) assert(value, `could not read ${name} version`);
  const unique = [...new Set(Object.values(versions))];
  assert(unique.length === 1, `version mismatch: ${JSON.stringify(versions)}`);
  return `all ${unique[0]}`;
});
await check('lockfiles match package versions', () => {
  const simLock = readJson('simulator/package-lock.json');
  const electronLock = readJson('electron/package-lock.json');
  const version = versions?.simulator || simulatorPkg?.version;
  assert(simLock.version === version, `simulator/package-lock.json version ${simLock.version} != ${version}`);
  assert(simLock.packages?.['']?.version === version, 'simulator lock root package version mismatch');
  assert(electronLock.version === version, `electron/package-lock.json version ${electronLock.version} != ${version}`);
  assert(electronLock.packages?.['']?.version === version, 'electron lock root package version mismatch');
  assert(electronLock.packages?.['node_modules/ble2wifi-simulator']?.version === version, 'electron lockfile simulator copy version mismatch');
  return `lockfiles at ${version}`;
});
if (tag) {
  await check('release tag matches manifest versions, HEAD and release tree', () => {
    const normalized = tag.replace(/^refs\/tags\//, '').replace(/^v/, '');
    assert(/^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/.test(normalized), `unexpected tag format: ${tag}`);
    const version = versions ? [...new Set(Object.values(versions))][0] : undefined;
    assert(normalized === version, `tag ${tag} (${normalized}) does not match manifest version ${version}`);
    const refs = tag.startsWith('refs/tags/') ? [tag] : [`refs/tags/${tag}`, `refs/tags/v${tag}`];
    let resolved;
    let resolvedRef;
    for (const ref of refs) {
      const result = git(['rev-parse', '-q', '--verify', `${ref}^{commit}`]);
      if (result.status === 0 && result.stdout.trim()) { resolved = result.stdout.trim(); resolvedRef = ref; break; }
    }
    assert(resolved, `release tag ${tag} does not exist locally (create and push the tag from the release commit)`);
    const head = git(['rev-parse', 'HEAD']);
    assert(head.status === 0, 'git rev-parse HEAD failed');
    assert(resolved === head.stdout.trim(), `tag ${tag} points at ${resolved.slice(0, 12)}, not HEAD ${head.stdout.trim().slice(0, 12)} (stale tag; re-tag the release commit)`);
    for (const rel of ['LICENSE', 'README.md', 'README.zh-CN.md', 'BLE2WiFi.podspec', 'scripts/release-check.mjs', 'simulator/pack-loader.mjs']) {
      const exists = git(['cat-file', '-e', `${resolved}:${rel}`]);
      assert(exists.status === 0, `tag ${tag} tree is missing release file: ${rel}`);
    }
    return `tag ${resolvedRef} at ${resolved.slice(0, 7)} matches ${version} and includes release files`;
  });
}

// ---------------------------------------------------------------------------
// 5. SDK metadata
// ---------------------------------------------------------------------------
section('SDK metadata');
await check('Podspec metadata is complete', () => {
  const text = read('ios/sdk/BLE2WiFi.podspec');
  for (const pattern of [
    /spec\.name\s*=\s*'BLE2WiFi'/,
    /spec\.version\s*=\s*'\d+\.\d+\.\d+'/,
    /spec\.summary\s*=\s*'Core Bluetooth-compatible/,
    /spec\.description\s*=\s*<<~DESC/,
    /spec\.license\s*=\s*\{\s*:type\s*=>\s*'Apache-2\.0'/,
    /spec\.author\s*=\s*\{\s*'BLE2WiFi contributors'/,
    /spec\.frameworks\s*=\s*'CoreBluetooth',\s*'Network'/,
    /core\.source_files\s*=\s*'\{Sources,ios\/sdk\/Sources\}\/BLE2WiFi\/\*\.swift'/,
    /thinkcar\.source_files\s*=\s*'\{Sources,ios\/sdk\/Sources\}\/Thinkcar\/\*\.\{m,h\}'/,
  ]) assert(pattern.test(text), `podspec missing/incorrect: ${pattern}`);
  const homepage = text.match(/spec\.homepage\s*=\s*'([^']+)'/)?.[1];
  const source = text.match(/spec\.source\s*=\s*\{\s*:git\s*=>\s*'([^']+)',\s*:tag\s*=>\s*"v#\{spec\.version\}"\s*\}/)?.[1];
  assert(homepage === REPO, 'podspec homepage differs from the canonical URL');
  assert(source === `${REPO}.git`, 'podspec source must use the canonical Git URL and version tag');
  assert(!text.includes('example.invalid'), 'podspec still contains example.invalid');
  assert(existsSync(join(root, 'BLE2WiFi.podspec')), 'root BLE2WiFi.podspec symlink missing (git-tag CocoaPods installs)');
  assert(realpathSync(join(root, 'BLE2WiFi.podspec')) === realpathSync(join(root, 'ios/sdk/BLE2WiFi.podspec')), 'root podspec must link to ios/sdk/BLE2WiFi.podspec');
  const ruby = spawnSync('ruby', ['-c', join(root, 'ios/sdk/BLE2WiFi.podspec')], { encoding: 'utf8' });
  if (ruby.error?.code === 'ENOENT') return 'metadata complete; ruby not installed (syntax check skipped)';
  assert(ruby.status === 0, `ruby -c failed: ${(ruby.stderr || ruby.stdout || '').trim().split('\n').slice(-1)[0]}`);
  return 'metadata complete; ruby -c OK';
});
await check('Android runtime POM metadata', () => {
  const text = read('android/sdk/runtime/build.gradle');
  for (const marker of ["artifactId = 'runtime'", "groupId = 'dev.ble2wifi'", 'pom {', 'name =', 'description =',
    `url = '${REPO}'`, 'licenses {', "The Apache License, Version 2.0", 'developers {', 'scm {',
    `scm:git:${REPO}.git`]) {
    assert(text.includes(marker), `runtime/build.gradle missing: ${marker}`);
  }
  return 'name/description/url/licenses/developers/scm present';
});
await check('Android hook POM metadata', () => {
  const text = read('android/sdk/hook/build.gradle');
  for (const marker of ['id = \'dev.ble2wifi.hook\'', 'pom {', 'name =', 'description =',
    `url = '${REPO}'`, 'licenses {', "The Apache License, Version 2.0", 'developers {', 'scm {',
    `scm:git:${REPO}.git`, 'withType(MavenPublication)']) {
    assert(text.includes(marker), `hook/build.gradle missing: ${marker}`);
  }
  return 'name/description/url/licenses/developers/scm present';
});

// ---------------------------------------------------------------------------
// 6. Workflows
// ---------------------------------------------------------------------------
section('Workflows');
function parseYamlWorkflow(rel) {
  const file = join(root, rel);
  const python = spawnSync('python3', ['-c',
    'import sys, json, yaml; print(json.dumps(yaml.safe_load(open(sys.argv[1], encoding="utf-8"))))', file], { encoding: 'utf8' });
  if (python.status === 0 && python.stdout.trim()) return { ok: true, value: JSON.parse(python.stdout), parser: 'PyYAML' };
  const pythonMissing = /No module named ['"]?yaml/i.test(python.stderr || '') || python.error;
  const ruby = spawnSync('ruby', ['-ryaml', '-rjson', '-e', 'puts JSON.generate(YAML.load_file(ARGV[0]))', file], { encoding: 'utf8' });
  if (ruby.status === 0 && ruby.stdout.trim()) return { ok: true, value: JSON.parse(ruby.stdout), parser: 'Ruby YAML' };
  const rubyMissing = /cannot load such file/i.test(ruby.stderr || '') || ruby.error;
  if (pythonMissing && rubyMissing) return { ok: false, unavailable: true };
  const reason = (!pythonMissing && python.stderr?.trim().split('\n').slice(-1)[0]) || (!rubyMissing && ruby.stderr?.trim().split('\n').slice(-1)[0]) || 'no YAML parser output';
  return { ok: false, error: reason };
}
const workflowDocs = {};
await check('workflow YAML parses and jobs are well-formed', () => {
  for (const rel of ['.github/workflows/ci.yml', '.github/workflows/release.yml']) {
    const text = read(rel);
    assert(!/^\t/m.test(text), `${rel} contains tab indentation`);
    const parsed = parseYamlWorkflow(rel);
    if (parsed.unavailable) {
      if (rel === '.github/workflows/release.yml') return { skip: 'no YAML parser available (python3+PyYAML or ruby); text checks below still run' };
      continue;
    }
    assert(parsed.ok, `${rel} is not valid YAML: ${parsed.error}`);
    const doc = parsed.value;
    assert(doc && typeof doc === 'object', `${rel} did not parse to a mapping`);
    assert(doc.jobs && typeof doc.jobs === 'object', `${rel} has no jobs mapping`);
    for (const [id, job] of Object.entries(doc.jobs)) {
      assert(job['runs-on'], `job ${id} has no runs-on`);
      assert(Array.isArray(job.steps) && job.steps.length > 0, `job ${id} has no steps`);
      const needs = Array.isArray(job.needs) ? job.needs : job.needs ? [job.needs] : [];
      for (const need of needs) assert(doc.jobs[need], `job ${id} needs unknown job ${need}`);
      for (const step of job.steps) assert(step.uses || step.run, `job ${id} has a step without uses/run`);
    }
    workflowDocs[rel] = doc;
  }
  if (Object.keys(workflowDocs).length === 0) return { skip: 'no YAML parser available (python3+PyYAML or ruby); text checks below still run' };
  return 'YAML syntax + job needs/steps OK';
});
await check('ci.yml covers Node 22, Playwright UI, Swift and Android jobs', () => {
  const text = read('.github/workflows/ci.yml');
  const required = [
    'node-version: \'22\'',
    'working-directory: simulator',
    'working-directory: electron',
    'npm ci', 'npm test', 'npm run lint', 'run: npm run check', 'scripts/release-check.mjs',
    'npm run test:tools', 'npm run test:pack', 'npm run example:custom-device', 'npm run example:hooks-pack',
    'npx playwright install --with-deps chromium', 'npm run test:ui',
    'runs-on: macos-latest', 'xcrun swift build', 'npm run test:ios', 'pod install',
    'BLE2WiFiObjCDemo', 'generic/platform=iOS Simulator',
    'runs-on: ubuntu-latest', 'java-version: \'17\'', 'run: sdkmanager',
    'platforms;android-35', 'build-tools;35.0.0', '-p sdk publish', '-p demo assembleDebug',
    ':runtime:testReleaseUnitTest', 'scripts/android-api-diff.mjs',
    'assets/licenses/', 'META-INF/',
    'android-emulator:', 'reactivecircus/android-emulator-runner@v2', 'scripts/android-smoke.mjs',
  ];
  for (const marker of required) assert(text.includes(marker), `ci.yml missing: ${marker}`);
  const doc = workflowDocs['.github/workflows/ci.yml'];
  if (doc) {
    for (const job of ['node', 'ui', 'swift', 'android', 'android-emulator']) assert(doc.jobs?.[job], `ci.yml missing job: ${job}`);
    assert(String(doc.jobs.node['runs-on']).includes('ubuntu'), 'node job should run on ubuntu-latest');
    assert(String(doc.jobs.swift['runs-on']).includes('macos'), 'swift job should run on macos-latest');
    assert(String(doc.jobs.android['runs-on']).includes('ubuntu'), 'android job should run on ubuntu-latest');
    assert(String(doc.jobs['android-emulator']['runs-on']).includes('ubuntu'), 'android-emulator job should run on ubuntu-latest');
    assert(doc.jobs['ci-summary'], 'ci.yml missing job: ci-summary');
    const summaryNeeds = doc.jobs['ci-summary'].needs || [];
    for (const job of ['node', 'ui', 'swift', 'android', 'android-emulator']) {
      assert(summaryNeeds.includes(job), `ci-summary must need ${job}`);
    }
    assert(String(doc.jobs['ci-summary'].if || '').includes('always()'), 'ci-summary must run with if: always()');
  }
  return '5 jobs (node, ui, swift, android, android-emulator) + ci-summary';
});
await check('ci.yml android-emulator installs simulator deps and saves failure diagnostics', () => {
  const text = read('.github/workflows/ci.yml');
  assert(text.includes('--diagnostics-dir smoke-diagnostics'), 'android-emulator must pass --diagnostics-dir');
  assert(text.includes('android-emulator-diagnostics'), 'android-emulator must upload its diagnostics artifact');
  const doc = workflowDocs['.github/workflows/ci.yml'];
  if (doc) {
    const steps = doc.jobs['android-emulator'].steps || [];
    assert(steps.some((step) => (step.run || '').includes('npm --prefix simulator ci')),
      'android-emulator must run npm --prefix simulator ci (fixtures import simulator/node_modules)');
    assert(steps.some((step) => String((step.run || '') + ' ' + (step.with && step.with.script || ''))
      .includes('--diagnostics-dir smoke-diagnostics')),
      'android-emulator must pass --diagnostics-dir smoke-diagnostics');
    assert(steps.some((step) => String(step.uses || '').startsWith('actions/upload-artifact')
      && /failure\(\)/.test(String(step.if || ''))), 'android-emulator must upload diagnostics on failure');
  }
  return 'simulator deps installed + diagnostics on failure';
});
await check('release.yml builds on v* tags without registry publishing', () => {
  const text = read('.github/workflows/release.yml');
  for (const marker of [
    "      - 'v*'", 'scripts/release-check.mjs --tag', 'npm pack', 'npm run package',
    '-p sdk publish', '-p demo assembleDebug', 'npm run test:ios', 'xcrun swift build',
    'actions/upload-artifact@', 'actions/download-artifact@', 'gh release create',
    '--draft', '--generate-notes', 'SHA256SUMS', 'contents: write',
    'workflow_dispatch:', 'scripts/release-assets-verify.mjs', 'gh release view',
    'gh release delete', '--verify-tag', 'inputs.tag || github.ref_name',
  ]) assert(text.includes(marker), `release.yml missing: ${marker}`);
  const active = text.split('\n').filter((line) => !/^\s*#/.test(line)).join('\n');
  const forbidden = [
    [/^\s*(?:-\s*)?(?:run:\s*)?(?:\$\s*)?npm\s+publish\b/m, 'npm publish'],
    [/^\s*(?:-\s*)?(?:run:\s*)?mvn\b[^\n]*\bdeploy\b/m, 'mvn deploy'],
    [/^\s*(?:-\s*)?(?:run:\s*)?pod\s+trunk\s+push\b/m, 'pod trunk push'],
    [/^\s*(?:-\s*)?(?:run:\s*)?twine\s+upload\b/m, 'twine upload'],
  ];
  for (const [pattern, name] of forbidden) assert(!pattern.test(active), `release.yml must not run ${name}`);
  const doc = workflowDocs['.github/workflows/release.yml'];
  if (doc) {
    for (const job of ['validate', 'simulator', 'desktop', 'android', 'ios', 'release']) assert(doc.jobs?.[job], `release.yml missing job: ${job}`);
    const needs = doc.jobs.release.needs;
    for (const job of ['validate', 'simulator', 'desktop', 'android', 'ios']) {
      assert(Array.isArray(needs) && needs.includes(job), `release job must need ${job}`);
    }
    const triggers = doc.on || doc['true'] || {};
    const dispatch = triggers.workflow_dispatch || {};
    assert(dispatch.inputs && dispatch.inputs.tag && dispatch.inputs.tag.required === true,
      'release.yml workflow_dispatch must declare a required tag input');
    for (const [id, job] of Object.entries(doc.jobs)) {
      const steps = job.steps || [];
      for (const step of steps) {
        if (String(step.uses || '').startsWith('actions/checkout')) {
          const ref = step.with && step.with.ref;
          assert(String(ref || '').includes('inputs.tag'), `release.yml job ${id} checkout must select the dispatched tag`);
        }
      }
    }
    const releaseSteps = doc.jobs.release.steps || [];
    assert(releaseSteps.some((step) => (step.run || '').includes('scripts/release-assets-verify.mjs')),
      'release job must verify downloaded release assets');
  }
  return 'validate + simulator + desktop + android + ios + draft release (manual tag reruns)';
});

// ---------------------------------------------------------------------------
// 7. CLI entry points and npm tarball
// ---------------------------------------------------------------------------
section('Simulator npm package');
await check('CLI entry guards resolve POSIX bin symlinks', () => {
  for (const rel of ['simulator/serve-profile.mjs', 'simulator/capture-cli.mjs']) {
    const text = read(rel);
    assert(text.includes('realpathSync') && text.includes('import.meta.url'), `${rel} must compare real paths so npm's .bin symlink invokes main()`);
  }
  return 'serve-profile.mjs, capture-cli.mjs';
});
if (skipPack) {
  console.log('  SKIP  npm pack --dry-run (--skip-pack)');
  skipped.push({ label: 'npm pack --dry-run', reason: '--skip-pack' });
} else {
  await check('npm pack --dry-run contains runtime files and no tests', () => {
    const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
    const result = spawnSync(npm, ['pack', '--dry-run', '--json'], {
      cwd: join(root, 'simulator'), encoding: 'utf8', env: { ...process.env, npm_config_loglevel: 'error' },
    });
    if (result.error?.code === 'ENOENT') return { skip: 'npm not found on PATH' };
    assert(!result.error, `failed to run npm pack: ${result.error?.message}`);
    assert(result.status === 0, `npm pack --dry-run exited ${result.status}: ${(result.stderr || result.stdout).trim().split('\n').slice(-2).join(' ')}`);
    let parsed;
    try { parsed = JSON.parse(result.stdout.slice(result.stdout.indexOf('['))); }
    catch (error) { throw new Error(`could not parse npm pack JSON: ${error.message}`); }
    const pack = Array.isArray(parsed) ? parsed[0] : parsed;
    assert(pack && Array.isArray(pack.files), 'unexpected npm pack output');
    assert(pack.name === simulatorPkg.name && pack.version === simulatorPkg.version, `tarball is ${pack.name}@${pack.version}`);
    const entries = new Map(pack.files.map((file) => [file.path, file]));
    const required = [
      'LICENSE', 'NOTICE', 'THIRD_PARTY_NOTICES.md',
      'package.json', 'server.mjs', 'serve-profile.mjs', 'capture-cli.mjs', 'capture.mjs', 'pack-loader.mjs',
      'packs.mjs', 'packs/legacy-vci.mjs', 'packs/demo-heart-rate-band.mjs', 'packs/demo-uart-echo.mjs',
      'device-profile-v3.schema.json', 'device.mjs', 'profile.mjs', 'values.mjs', 'behavior.mjs',
      'mock.mjs', 'project.mjs', 'protocol.mjs', 'gatt-error.mjs',
      'i18n.mjs', 'i18n-messages.mjs',
    ];
    for (const file of required) assert(entries.has(file), `missing from tarball: ${file}`);
    for (const name of ['LICENSE', 'NOTICE', 'THIRD_PARTY_NOTICES.md']) {
      assert(readFileSync(join(root, 'simulator', name), 'utf8') === read(name), `tarball input ${name} differs from root legal file`);
    }
    const runtimeModules = readdirSync(join(root, 'simulator')).filter((name) =>
      name.endsWith('.mjs') && !name.endsWith('.test.mjs') && !['verify-ios.mjs', 'eslint.config.mjs', 'test-locale.mjs'].includes(name));
    for (const name of runtimeModules) assert(entries.has(name), `runtime module not packed: ${name}`);
    for (const name of readdirSync(join(root, 'simulator', 'packs'))) {
      if (name.endsWith('.mjs')) assert(entries.has(`packs/${name}`), `pack not packed: packs/${name}`);
    }
    for (const path of entries.keys()) {
      assert(!/(^|\/)node_modules\//.test(path), `tarball contains node_modules: ${path}`);
      assert(!/\.test\.mjs$/.test(path), `tarball contains test file: ${path}`);
      assert(path !== 'test-locale.mjs', 'tarball contains test locale helper: test-locale.mjs');
      assert(!/\.tgz$/.test(path), `tarball contains a tarball: ${path}`);
      assert(!['verify-ios.mjs', 'eslint.config.mjs', 'package-lock.json'].includes(path), `tarball contains dev-only file: ${path}`);
    }
    for (const bin of Object.values(simulatorPkg.bin || {})) {
      const entry = entries.get(bin);
      assert(entry, `bin target not packed: ${bin}`);
      assert((entry.mode & 0o111) !== 0, `bin target is not executable in the tarball: ${bin}`);
    }
    return `${pack.filename}: ${pack.entryCount} files, ${(pack.size / 1024).toFixed(1)} KiB packed / ${(pack.unpackedSize / 1024).toFixed(1)} KiB unpacked`;
  });
}

// ---------------------------------------------------------------------------
// Summary
// ---------------------------------------------------------------------------
console.log('');
if (failed.length > 0) {
  console.log(`FAIL release check: ${passed.length} passed, ${failed.length} failed, ${skipped.length} skipped`);
  for (const item of failed) console.log(`  - ${item.label}: ${item.reason}`);
  process.exitCode = 1;
} else {
  console.log(`PASS release check: ${passed.length} passed, 0 failed, ${skipped.length} skipped`);
  process.exitCode = 0;
}
