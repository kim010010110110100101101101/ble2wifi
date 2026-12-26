#!/usr/bin/env node
// Verify a directory of downloaded BLE2WiFi release assets before a draft release is published.
//
// Usage: node scripts/release-assets-verify.mjs [assets-dir] [--skip-install]
//
// Checks SHA256SUMS, archive layout/versions (the Android archive must preserve the Maven
// repository tree), legal files and a clean npm install of the simulator tarball.
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const HELP = 'Usage: node scripts/release-assets-verify.mjs [assets-dir] [--skip-install]';
let assetsArg = null;
let skipInstall = false;
for (const arg of process.argv.slice(2)) {
  if (arg === '--skip-install') skipInstall = true;
  else if (arg === '--help' || arg === '-h') { console.log(HELP); process.exit(0); }
  else if (arg.startsWith('-')) { console.error('release-assets-verify: unknown option: ' + arg + '\n' + HELP); process.exit(2); }
  else if (assetsArg) { console.error('release-assets-verify: only one assets directory is accepted\n' + HELP); process.exit(2); }
  else assetsArg = arg;
}
const assetsDir = resolve(assetsArg || 'release-assets');
const version = JSON.parse(readFileSync(join(root, 'simulator/package.json'), 'utf8')).version;
const requiredNames = [
  'ble2wifi-simulator-' + version + '.tgz',
  'BLE2WiFi-desktop-linux-x64.tar.gz',
  'BLE2WiFi-android-' + version + '.tar.gz',
];
let failed = false;
function pass(label, detail = '') { console.log('PASS ' + label + (detail ? ' — ' + detail : '')); }
function assert(condition, message) { if (!condition) throw new Error(message); }
function check(label, fn) {
  try { pass(label, fn()); } catch (error) { failed = true; console.error('FAIL ' + label + ': ' + error.message); }
}
function sha256(file) {
  return createHash('sha256').update(readFileSync(file)).digest('hex');
}
function run(command, args, options = {}) {
  const result = spawnSync(command, args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, ...options });
  if (result.error) throw result.error;
  return result;
}
function tarEntries(archive) {
  const result = run('tar', ['-tzf', archive]);
  assert(result.status === 0, 'tar -tzf failed: ' + (result.stderr || result.stdout).trim().slice(-300));
  return result.stdout.split(/\r?\n/).filter(Boolean).map((entry) => entry.replace(/^\.\//, ''));
}
function tarFile(archive, member) {
  const result = run('tar', ['-xzOf', archive, member]);
  assert(result.status === 0, 'tar -xzOf ' + member + ' failed: ' + (result.stderr || '').trim().slice(-300));
  return result.stdout;
}

console.log('BLE2WiFi release asset verification');
console.log('assets: ' + assetsDir);
console.log('version: ' + version);

check('assets directory and required archives', () => {
  assert(existsSync(assetsDir) && statSync(assetsDir).isDirectory(), 'missing directory: ' + assetsDir);
  const files = readdirSync(assetsDir).filter((name) => statSync(join(assetsDir, name)).isFile());
  for (const name of [...requiredNames, 'SHA256SUMS']) assert(files.includes(name), 'missing asset: ' + name);
  return files.length + ' files'
});

check('SHA256SUMS covers every asset and every digest matches', () => {
  const manifest = readFileSync(join(assetsDir, 'SHA256SUMS'), 'utf8').trim().split(/\r?\n/).filter(Boolean);
  const entries = new Map();
  for (const line of manifest) {
    const match = /^([0-9a-f]{64}) [ *](.+)$/.exec(line);
    assert(match, 'invalid SHA256SUMS line: ' + line);
    assert(!entries.has(match[2]), 'duplicate SHA256SUMS entry: ' + match[2]);
    entries.set(match[2], match[1]);
  }
  const files = readdirSync(assetsDir).filter((name) => statSync(join(assetsDir, name)).isFile());
  const covered = files.filter((name) => name !== 'SHA256SUMS');
  for (const name of covered) assert(entries.has(name), 'asset missing from SHA256SUMS: ' + name);
  for (const name of entries.keys()) assert(covered.includes(name), 'SHA256SUMS lists a missing asset: ' + name);
  for (const [name, expected] of entries) {
    assert(sha256(join(assetsDir, name)) === expected, 'sha256 mismatch: ' + name);
  }
  return entries.size + ' entries verified';
});

check('simulator npm tarball contents and version', () => {
  const archive = join(assetsDir, requiredNames[0]);
  const entries = tarEntries(archive);
  for (const name of ['package/package.json', 'package/LICENSE', 'package/NOTICE',
    'package/THIRD_PARTY_NOTICES.md', 'package/serve-profile.mjs', 'package/capture-cli.mjs',
    'package/device-profile-v3.schema.json']) {
    assert(entries.includes(name), 'tarball is missing ' + name);
  }
  assert(!entries.some((name) => name.endsWith('.test.mjs') || name.includes('test-locale')), 'tarball must not ship tests');
  const pkg = JSON.parse(tarFile(archive, 'package/package.json'));
  assert(pkg.version === version, 'tarball version ' + pkg.version + ' != ' + version);
  assert(pkg.name === 'ble2wifi-simulator', 'unexpected package name ' + pkg.name);
  return entries.length + ' files, version ' + pkg.version;
});

check('Android archive preserves the Maven repository layout', () => {
  const archive = join(assetsDir, requiredNames[2]);
  const entries = tarEntries(archive);
  const required = [
    'maven/dev/ble2wifi/runtime/' + version + '/runtime-' + version + '.aar',
    'maven/dev/ble2wifi/runtime/' + version + '/runtime-' + version + '.pom',
    'maven/dev/ble2wifi/hook/' + version + '/hook-' + version + '.jar',
    'maven/dev/ble2wifi/hook/' + version + '/hook-' + version + '.pom',
    'maven/dev/ble2wifi/hook/dev.ble2wifi.hook.gradle.plugin/' + version + '/dev.ble2wifi.hook.gradle.plugin-' + version + '.pom',
    'ble2wifi-android-demo-debug.apk',
  ];
  for (const name of required) assert(entries.includes(name), 'Android archive is missing ' + name);
  for (const name of entries) {
    if (name.endsWith('.aar')) assert(name.startsWith('maven/'), 'AAR is outside the Maven tree: ' + name);
  }
  assert(!entries.some((name) => name.includes('..') || name.startsWith('/')), 'unsafe archive member path');
  return entries.length + ' files';
});

check('desktop archive has one top-level folder with legal files', () => {
  const archive = join(assetsDir, requiredNames[1]);
  const entries = tarEntries(archive);
  const top = 'BLE2WiFi-linux-x64/';
  assert(entries.every((name) => name === 'BLE2WiFi-linux-x64' || name.startsWith(top)), 'unexpected top-level desktop path');
  // electron-packager puts LICENSE at the app root but NOTICE and THIRD_PARTY_NOTICES.md
  // under resources/; accept either location so packaged legal payloads are still required.
  for (const name of ['LICENSE', 'NOTICE', 'THIRD_PARTY_NOTICES.md']) {
    const found = entries.includes(top + name) || entries.includes(top + 'resources/' + name);
    assert(found, 'desktop archive is missing ' + name);
  }
  assert(entries.includes(top + 'BLE2WiFi'), 'desktop archive is missing the BLE2WiFi executable');
  assert(!entries.some((name) => name.includes('..') || name.startsWith('/')), 'unsafe archive member path');
  return entries.length + ' files';
});

if (skipInstall) {
  console.log('SKIP clean npm install (--skip-install)');
} else {
  const work = mkdtempSync(join(tmpdir(), 'ble2wifi-release-assets-'));
  try {
    check('clean npm install of the release tarball and both bins', () => {
      writeFileSync(join(work, 'package.json'), JSON.stringify({ name: 'ble2wifi-release-assets-smoke', private: true, version: '0.0.0' }, null, 2));
      const install = run('npm', ['install', '--no-audit', '--no-fund', '--ignore-scripts', join(assetsDir, requiredNames[0])], {
        cwd: work, timeout: 180000, env: { ...process.env, npm_config_loglevel: 'error' },
      });
      assert(install.status === 0, 'npm install failed: ' + (install.stderr || install.stdout).trim().slice(-500));
      for (const name of ['LICENSE', 'NOTICE', 'THIRD_PARTY_NOTICES.md', 'device-profile-v3.schema.json']) {
        assert(existsSync(join(work, 'node_modules', 'ble2wifi-simulator', name)), 'installed package is missing ' + name);
      }
      const profile = join(root, 'examples/custom-device/device-profile.json');
      const binDir = join(work, 'node_modules', '.bin');
      const serve = run(join(binDir, 'ble2wifi-serve-profile'), ['--check', '--profile', profile], { cwd: work, timeout: 60000 });
      assert(serve.status === 0, 'installed serve-profile bin failed: ' + (serve.stderr || serve.stdout).trim().slice(-300));
      assert(/custom\.sensor-demo/.test(serve.stdout), 'installed serve-profile did not validate the example profile');
      const capture = run(join(binDir, 'ble2wifi-capture'), ['--help'], { cwd: work, timeout: 60000 });
      assert(capture.status === 0, 'installed capture bin failed: ' + (capture.stderr || capture.stdout).trim().slice(-300));
      assert(/capture/i.test(capture.stdout + capture.stderr), 'installed capture bin printed no usage');
      writeFileSync(join(work, 'device-profile.json'), readFileSync(profile));
      const imported = run(process.execPath, ['--input-type=module', '-e',
        "import { startSimulator } from 'ble2wifi-simulator/server.mjs'; import { compileDevice } from 'ble2wifi-simulator/device.mjs'; import { readFileSync } from 'node:fs'; const p = JSON.parse(readFileSync('device-profile.json', 'utf8')); const s = startSimulator({ port: 0, device: compileDevice(p) }); s.once('listening', () => { console.log('SIM_OK:' + s.address().port); s.close(() => process.exit(0)); });"
      ], { cwd: work, timeout: 60000 });
      assert(imported.status === 0 && /SIM_OK:\d+/.test(imported.stdout), 'installed JS API import failed: ' + (imported.stderr || imported.stdout).trim().slice(-400));
      return 'tarball installed; serve-profile, capture and JS API smoke passed';
    });
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

if (failed) {
  console.error('release asset verification failed');
  process.exitCode = 1;
} else {
  console.log('release asset verification passed (' + version + ')');
}
