#!/usr/bin/env node
// Install the packed simulator tarball into a clean temporary project and exercise both
// npm bins through npm's .bin symlinks. This catches missing packed files, broken bin
// guards and broken runtime imports that a `npm pack --dry-run` listing cannot detect.
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const work = mkdtempSync(join(tmpdir(), 'ble2wifi-pack-smoke-'));
const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
let failed = false;

function run(command, args, options = {}) {
  const result = spawnSync(command, args, { encoding: 'utf8', cwd: work, env: { ...process.env, npm_config_loglevel: 'error' }, ...options });
  if (result.error) throw result.error;
  return result;
}

function pass(label, detail = '') { console.log(`PASS ${label}${detail ? ' — ' + detail : ''}`); }
function fail(label, detail) { failed = true; console.error(`FAIL ${label}${detail ? ': ' + detail : ''}`); }

try {
  const pack = run(npm, ['pack', '--json', '--pack-destination', work], { cwd: join(root, 'simulator') });
  if (pack.status !== 0) throw new Error(`npm pack failed: ${(pack.stderr || pack.stdout).trim().slice(-500)}`);
  const meta = JSON.parse(pack.stdout.slice(pack.stdout.indexOf('[')))[0];
  const tarball = join(work, meta.filename);
  if (!existsSync(tarball)) throw new Error(`tarball missing: ${tarball}`);
  pass('npm pack', `${meta.filename} (${meta.entryCount} files)`);

  writeFileSync(join(work, 'package.json'), JSON.stringify({ name: 'ble2wifi-pack-smoke-host', private: true, version: '0.0.0' }, null, 2));
  const install = run(npm, ['install', '--no-audit', '--no-fund', '--ignore-scripts', tarball], { timeout: 120000 });
  if (install.status !== 0) throw new Error(`npm install tarball failed: ${(install.stderr || install.stdout).trim().slice(-800)}`);
  pass('clean npm install', 'tarball installed with runtime dependency');

  for (const file of ['LICENSE', 'NOTICE', 'THIRD_PARTY_NOTICES.md', 'device-profile-v3.schema.json']) {
    if (!existsSync(join(work, 'node_modules', 'ble2wifi-simulator', file))) throw new Error(`installed package is missing ${file}`);
  }
  pass('installed package carries legal files and schema');

  const binDir = join(work, 'node_modules', '.bin');
  const profile = join(work, 'device-profile.json');
  copyFileSync(join(root, 'examples/custom-device/device-profile.json'), profile);
  const serveName = process.platform === 'win32' ? 'ble2wifi-serve-profile.cmd' : 'ble2wifi-serve-profile';
  const check = run(join(binDir, serveName), ['--check', '--profile', profile], { timeout: 30000 });
  if (check.status !== 0 || !/Profile \/ Pack (?:校验通过|validation passed)/.test(check.stdout) || !/OK custom\.sensor-demo/.test(check.stdout)) {
    throw new Error(`installed serve-profile bin failed: code=${check.status}, stdout=${check.stdout.trim().slice(-300)}, stderr=${check.stderr.trim().slice(-300)}`);
  }
  pass('installed ble2wifi-serve-profile bin', 'validated example DeviceProfile');

  const captureName = process.platform === 'win32' ? 'ble2wifi-capture.cmd' : 'ble2wifi-capture';
  const help = run(join(binDir, captureName), ['--help'], { timeout: 30000 });
  if (help.status !== 0 || !/capture/.test(help.stdout.toLowerCase())) {
    throw new Error(`installed capture bin failed: code=${help.status}, stderr=${help.stderr.trim().slice(-300)}`);
  }
  pass('installed ble2wifi-capture bin', '--help exits 0');

  // Import the JS API through the package main just as a dependent would.
  const imported = run(process.execPath, ['--input-type=module', '-e',
    "import { startSimulator } from 'ble2wifi-simulator/server.mjs'; import { compileDevice } from 'ble2wifi-simulator/device.mjs'; import { readFileSync } from 'node:fs'; const p=JSON.parse(readFileSync('device-profile.json','utf8')); const s=startSimulator({port:0, device:compileDevice(p)}); s.once('listening',()=>{ console.log('SIM_OK:'+s.address().port); s.close(()=>process.exit(0)); });"], { timeout: 30000 });
  if (imported.status !== 0 || !/SIM_OK:\d+/.test(imported.stdout)) {
    throw new Error(`installed server import failed: code=${imported.status}, stderr=${imported.stderr.trim().slice(-500)}`);
  }
  pass('installed JS API', 'startSimulator/compileDevice import and listen');
} catch (error) {
  fail('package smoke', error.message);
} finally {
  rmSync(work, { recursive: true, force: true });
}
process.exitCode = failed ? 1 : 0;
