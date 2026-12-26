#!/usr/bin/env node
// Automated Android emulator smoke for the BLE2WiFi Debug Demo.
//
// For each scenario this Node driver:
//   1. starts a temporary local WebSocket fixture (killed afterwards),
//   2. optionally builds + installs the Debug Demo APK,
//   3. adb reverse's the fixture port, clears logcat and starts the smoke Activity,
//   4. polls logcat until the Activity logs its PASS summary (or FAIL/timeout),
//   5. tears down the fixture, reverses and (when it created them) emulator + AVD.
//
// Scenarios: generic (41 checks), gatt-status (9 checks), echo (legacy IntegrationActivity).
//
// Typical local run on a clean machine (creates a temporary API 35 AVD, boots it headless,
// runs all three smokes and deletes the AVD + emulator at the end):
//   ANDROID_HOME=$HOME/Library/Android/sdk JAVA_HOME=<jdk17> \
//     node scripts/android-smoke.mjs --avd ble2wifi-review-api35 --create-avd
//
// CI with an already running emulator (e.g. reactivecircus/android-emulator-runner):
//   node scripts/android-smoke.mjs --serial emulator-5554 --skip-build
//
// Never pass an existing non-test AVD to --create-avd: the script refuses to overwrite AVDs
// and only deletes an AVD it created itself in this run.
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const ANDROID_DIR = join(ROOT, 'android');
const APK = join(ANDROID_DIR, 'demo/build/outputs/apk/debug/ble2wifi-android-demo-debug.apk');
const DEMO_PACKAGE = 'dev.ble2wifi.demo';
const LOGCAT_TAG = 'BLE2WiFiDemo';
const DEFAULT_AVD = 'ble2wifi-review-api35';
const API_LEVEL = 35;

export const SCENARIOS = {
  generic: {
    title: 'GenericSmokeActivity',
    activity: DEMO_PACKAGE + '/.GenericSmokeActivity',
    port: 8765,
    fixture: { script: 'simulator/fixtures/serve-generic-sdk.mjs', label: 'generic SDK fixture' },
    args: ['--ez', 'smoke', 'true', '--es', 'url', 'ws://127.0.0.1:8765/ble', '--es', 'payload', 'BLE2WiFiBody'],
    expectedChecks: 41,
    summaryPattern: /PASS: Android generic SDK smoke \((\d+) checks\)/,
    timeoutMs: 90000,
  },
  'gatt-status': {
    title: 'GattStatusSmokeActivity',
    activity: DEMO_PACKAGE + '/.GattStatusSmokeActivity',
    port: 8766,
    fixture: { script: 'android/demo/p0-gatt-status-fixture.mjs', label: 'P0 GATT status fixture' },
    args: ['--ez', 'smoke', 'true', '--es', 'url', 'ws://127.0.0.1:8766/ble'],
    expectedChecks: 9,
    summaryPattern: /PASS: Android GATT status smoke \((\d+) checks\)/,
    timeoutMs: 90000,
  },
  echo: {
    title: 'IntegrationActivity (legacy Echo)',
    activity: DEMO_PACKAGE + '/.IntegrationActivity',
    port: 8765,
    fixture: { script: 'simulator/server.mjs', label: 'legacy Echo fixture' },
    args: ['--ez', 'smoke', 'true', '--es', 'url', 'ws://127.0.0.1:8765/ble', '--es', 'payload', 'BLE2WiFi'],
    summaryPattern: /PASS: BLE echo matched/,
    timeoutMs: 60000,
  },
};

const USAGE = `Android emulator smoke driver

Usage: node scripts/android-smoke.mjs [options]

Options:
  --scenario <all|generic|gatt-status|echo>  Scenarios to run (default all).
  --serial <adb-serial>    Use an already running device/emulator (no boot or cleanup of it).
  --avd <name>             Target AVD (default: ${DEFAULT_AVD} when --create-avd is used). Reuses an
                           online emulator already running that AVD; otherwise boots it headless.
  --create-avd             Create <name> from the local android-35 system image before booting. Refuses
                           to overwrite an existing AVD; deletes only the AVD it created at the end.
  --system-image <pkg>     System image for --create-avd (default: system-images;android-35;default;<abi>).
  --skip-build             Reuse the existing Debug APK instead of running Gradle publish + assembleDebug.
  --timeout <seconds>      Per-scenario logcat wait budget (default: scenario specific).
  --keep-emulator          Leave the emulator running after the run (still removes reverses/fixtures).
  --keep-avd               Keep a script-created AVD after the run (still kills the emulator).
  --verbose                Print full logcat for every scenario.
  --diagnostics-dir <dir>  Write a failure diagnostics bundle (summary.json, per-scenario
                           fixture output and logcat, adb/emulator status) into <dir>.
  --help, -h               Show this help.

Environment: ANDROID_HOME (or ANDROID_SDK_ROOT) with platform-tools, emulator, cmdline-tools and
platforms/android-35; JAVA_HOME (or a JDK 17 java on PATH) for Gradle. macOS falls back to
~/Library/Android/sdk and /usr/libexec/java_home -v 17.`;

function parseArgs(argv) {
  const options = { scenario: 'all', serial: null, avd: null, createAvd: false, systemImage: null, skipBuild: false,
    timeout: null, keepEmulator: false, keepAvd: false, verbose: false, diagnosticsDir: null, help: false };
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index];
    const next = () => {
      if (index + 1 >= argv.length) throw new Error(arg + ' requires a value');
      return argv[++index];
    };
    if (arg === '--scenario' || arg === '--only') options.scenario = next();
    else if (arg === '--serial') options.serial = next();
    else if (arg === '--avd') options.avd = next();
    else if (arg === '--system-image') options.systemImage = next();
    else if (arg === '--timeout') options.timeout = Number(next());
    else if (arg === '--create-avd') options.createAvd = true;
    else if (arg === '--skip-build') options.skipBuild = true;
    else if (arg === '--keep-emulator') options.keepEmulator = true;
    else if (arg === '--keep-avd') options.keepAvd = true;
    else if (arg === '--verbose') options.verbose = true;
    else if (arg === '--diagnostics-dir') options.diagnosticsDir = resolve(next());
    else if (arg === '--help' || arg === '-h') options.help = true;
    else throw new Error('Unknown option: ' + arg);
  }
  if (options.scenario !== 'all' && !SCENARIOS[options.scenario]) throw new Error('Unknown scenario: ' + options.scenario + ' (use all, generic, gatt-status, echo)');
  if (options.avd && options.serial) throw new Error('Use either --avd or --serial, not both');
  if (options.timeout !== null && (!Number.isFinite(options.timeout) || options.timeout <= 0)) throw new Error('--timeout must be a positive number of seconds');
  return options;
}

const log = (message) => console.log('[android-smoke] ' + message);
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

function findSdk() {
  const candidates = [process.env.ANDROID_HOME, process.env.ANDROID_SDK_ROOT,
    join(homedir(), 'Library/Android/sdk'), join(homedir(), 'Android/Sdk')].filter(Boolean);
  for (const candidate of candidates) {
    if (existsSync(join(candidate, 'platform-tools/adb')) && existsSync(join(candidate, 'platforms/android-' + API_LEVEL))) {
      return resolve(candidate);
    }
  }
  return null;
}

function resolveTool(sdk, relative, fallbackName) {
  const direct = join(sdk, relative);
  if (existsSync(direct)) return direct;
  const which = spawnSync('which', [fallbackName], { encoding: 'utf8' });
  const found = (which.stdout || '').trim();
  return which.status === 0 && found ? found : null;
}

function resolveJavaHome() {
  if (process.env.JAVA_HOME && existsSync(join(process.env.JAVA_HOME, 'bin/java'))) return process.env.JAVA_HOME;
  if (process.platform === 'darwin' && existsSync('/usr/libexec/java_home')) {
    for (const args of [['-v', '17'], []]) {
      const result = spawnSync('/usr/libexec/java_home', args, { encoding: 'utf8' });
      const home = (result.stdout || '').trim();
      if (result.status === 0 && home && existsSync(join(home, 'bin/java'))) return home;
    }
  }
  return null;
}

function findAvdManager(sdk) {
  return resolveTool(sdk, 'cmdline-tools/latest/bin/avdmanager', 'avdmanager')
    || resolveTool(sdk, 'tools/bin/avdmanager', 'avdmanager');
}

function avdHome() { return process.env.ANDROID_AVD_HOME || join(homedir(), '.android/avd'); }

function avdExists(name) {
  const home = avdHome();
  return existsSync(join(home, name + '.ini')) || existsSync(join(home, name + '.avd'));
}

function run(command, args, { cwd = ROOT, env = process.env, timeoutMs = 120000, input = undefined, allowFailure = false } = {}) {
  const result = spawnSync(command, args, { cwd, env, encoding: 'utf8', timeout: timeoutMs, input, maxBuffer: 16 * 1024 * 1024 });
  if (result.error) {
    if (allowFailure) return { ok: false, stdout: result.stdout || '', stderr: String(result.error), status: null };
    throw new Error('Failed to run ' + command + ' ' + args.join(' ') + ': ' + result.error.message);
  }
  const ok = result.status === 0;
  if (!ok && !allowFailure) {
    throw new Error('Command failed (' + result.status + '): ' + command + ' ' + args.join(' ') + '\n' + (result.stdout || '') + '\n' + (result.stderr || ''));
  }
  return { ok, status: result.status, stdout: result.stdout || '', stderr: result.stderr || '' };
}

export async function waitForPort(port, timeoutMs, isOpen = true) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const open = await new Promise((done) => {
      const socket = net.connect({ host: '127.0.0.1', port });
      const finish = (value) => { socket.destroy(); done(value); };
      socket.setTimeout(500);
      socket.once('connect', () => finish(true));
      socket.once('error', () => finish(false));
      socket.once('timeout', () => finish(false));
    });
    if (open === isOpen) return true;
    await sleep(120);
  }
  return false;
}

function adbDevices(adb) {
  const result = run(adb, ['devices'], { allowFailure: true, timeoutMs: 15000 });
  if (!result.ok) return [];
  return result.stdout.split(/\r?\n/).slice(1).map((line) => line.trim()).filter(Boolean).map((line) => {
    const [serial, state] = line.split(/\s+/);
    return { serial, state };
  }).filter((entry) => entry.serial && entry.state);
}

function emulatorAvdName(adb, serial) {
  const result = run(adb, ['-s', serial, 'emu', 'avd', 'name'], { allowFailure: true, timeoutMs: 10000 });
  if (!result.ok) return null;
  const name = result.stdout.split(/\r?\n/).map((line) => line.trim()).find((line) => line && line !== 'OK');
  return name || null;
}

function findOnlineEmulatorForAvd(adb, avd) {
  for (const device of adbDevices(adb)) {
    if (!device.serial.startsWith('emulator-') || device.state !== 'device') continue;
    if (emulatorAvdName(adb, device.serial) === avd) return device.serial;
  }
  return null;
}

// Mutable cleanup state shared by the main flow, failure paths and signal handlers.
const state = {
  sdk: null, adb: null, emulator: null, avdmanager: null, serial: null,
  fixture: null, fixtureOutput: '',
  emulatorChild: null, emulatorLog: '', emulatorExit: null, launchedEmulator: false,
  createdAvd: null, reversedPorts: new Set(), keepEmulator: false, keepAvd: false,
  cleanupPromise: null, diagnosticsDir: null, results: [], phase: 'startup', fatalError: null,
};

function adbSnapshot(label, args, timeoutMs = 20000) {
  if (!state.adb || !state.serial) return '';
  const result = run(state.adb, ['-s', state.serial, ...args], { allowFailure: true, timeoutMs });
  return '=== ' + label + ' ===\n' + ((result.stdout || '') + (result.stderr || '')).trim() + '\n\n';
}

// Collect enough state for a CI failure to be localised without re-running the workflow.
// The driver writes this bundle itself so both local --create-avd runs and CI --serial runs
// leave the same evidence (the workflow additionally snapshots adb after the runner action).
function writeDiagnostics() {
  const dir = state.diagnosticsDir;
  if (!dir) return;
  try {
    mkdirSync(dir, { recursive: true });
    const results = state.results;
    const summary = {
      generatedAt: new Date().toISOString(), phase: state.phase, fatalError: state.fatalError,
      serial: state.serial, sdk: state.sdk, diagnosticsDir: dir,
      platform: process.platform, arch: process.arch, node: process.version,
      ci: process.env.CI === 'true' || process.env.CI === '1',
      emulator: { launched: state.launchedEmulator, exit: state.emulatorExit, log: state.emulatorLog ? 'emulator-log.txt' : null },
      scenarios: results.map((result) => ({
        id: result.id, pass: result.pass, checks: result.checks ?? null, reason: result.reason ?? null,
        durationMs: result.durationMs ?? null,
      })),
    };
    writeFileSync(join(dir, 'summary.json'), JSON.stringify(summary, null, 2) + '\n');
    const lines = [
      'Android smoke diagnostics',
      'generated: ' + summary.generatedAt,
      'phase: ' + summary.phase,
      'serial: ' + (summary.serial || '(none)'),
      'sdk: ' + (summary.sdk || '(none)'),
      'platform: ' + summary.platform + '/' + summary.arch + ' node ' + summary.node,
      'fatal error: ' + (summary.fatalError || '(none)'),
      '',
      'scenarios:',
      ...(results.length ? results.map((result) =>
        '  ' + (result.pass ? 'PASS' : 'FAIL') + '  ' + result.id + '  ' +(result.checks ?? '-') + ' checks  ' + (result.reason || '')) : ['  (none recorded)']),
    ];
    writeFileSync(join(dir, 'summary.txt'), lines.join('\n') + '\n');
    for (const result of results) {
      writeFileSync(join(dir, 'scenario-' + result.id + '.logcat.txt'), result.log || '');
      writeFileSync(join(dir, 'scenario-' + result.id + '.fixture.txt'), result.fixtureLog || '');
    }
    if (state.emulatorLog) writeFileSync(join(dir, 'emulator-log.txt'), state.emulatorLog);
    let status = '';
    if (state.adb) {
      const devices = run(state.adb, ['devices', '-l'], { allowFailure: true, timeoutMs: 15000 });
      status += '=== adb devices -l ===\n' + ((devices.stdout || '') + (devices.stderr || '')).trim() + '\n\n';
    }
    status += adbSnapshot('getprop', ['shell', 'getprop']);
    status += adbSnapshot('pm path ' + DEMO_PACKAGE, ['shell', 'pm', 'path', DEMO_PACKAGE]);
    status += adbSnapshot('pidof ' + DEMO_PACKAGE, ['shell', 'pidof', DEMO_PACKAGE]);
    const activity = adbSnapshot('dumpsys activity activities (tail)', ['shell', 'dumpsys', 'activity', 'activities']);
    status += activity ? activity.split(/\r?\n/).slice(-80).join('\n') + '\n\n' : '';
    writeFileSync(join(dir, 'emulator-status.txt'), status);
    const envLines = ['node=' + process.version, 'platform=' + process.platform + '/' + process.arch,
      'CI=' + (process.env.CI || ''), 'GITHUB_JOB=' + (process.env.GITHUB_JOB || ''),
      'ANDROID_HOME=' + (process.env.ANDROID_HOME || ''), 'JAVA_HOME=' + (process.env.JAVA_HOME || '')];
    writeFileSync(join(dir, 'environment.txt'), envLines.join('\n') + '\n');
    log('diagnostics written to ' + dir);
  } catch (error) {
    console.error('[android-smoke] could not write diagnostics to ' + dir + ': ' + error.message);
  }
}

function stopFixture() {
  const fixture = state.fixture;
  state.fixture = null;
  if (!fixture || fixture.child.exitCode !== null || fixture.child.killed) return Promise.resolve();
  return new Promise((done) => {
    const child = fixture.child;
    let finished = false;
    const finish = () => { if (finished) return; finished = true; clearTimeout(timer); done(); };
    const timer = setTimeout(() => { try { child.kill('SIGKILL'); } catch { /* already gone */ } finish(); }, 2500);
    child.once('exit', finish);
    try { child.kill('SIGTERM'); } catch { finish(); }
  });
}

function readEmulatorLogTail(lines = 12) {
  return state.emulatorLog.split(/\r?\n/).filter(Boolean).slice(-lines).join('\n');
}

async function cleanup() {
  if (state.cleanupPromise) return state.cleanupPromise;
  state.cleanupPromise = (async () => {
    const { adb, serial } = state;
    await stopFixture();
    if (adb && serial) {
      try { run(adb, ['-s', serial, 'shell', 'am', 'force-stop', DEMO_PACKAGE], { allowFailure: true, timeoutMs: 15000 }); } catch { /* device may be gone */ }
      for (const port of [...state.reversedPorts]) {
        try { run(adb, ['-s', serial, 'reverse', '--remove', 'tcp:' + port], { allowFailure: true, timeoutMs: 10000 }); } catch { /* ignore */ }
      }
      state.reversedPorts.clear();
    }
    if (state.launchedEmulator && serial && !state.keepEmulator) {
      log('cleanup: stopping emulator ' + serial);
      run(adb, ['-s', serial, 'emu', 'kill'], { allowFailure: true, timeoutMs: 15000 });
      const deadline = Date.now() + 8000;
      while (Date.now() < deadline) {
        const listed = adbDevices(adb).some((device) => device.serial === serial);
        const childGone = !state.emulatorChild || state.emulatorChild.exitCode !== null;
        if (!listed || childGone) break;
        await sleep(250);
      }
      const stillListed = adbDevices(adb).some((device) => device.serial === serial);
      const childAlive = state.emulatorChild && state.emulatorChild.exitCode === null;
      if (stillListed || childAlive) {
        log('cleanup: emulator still listed/running after emu kill; terminating launched process');
        if (childAlive) { try { state.emulatorChild.kill('SIGTERM'); } catch { /* ignore */ } }
        await sleep(1500);
        if (state.emulatorChild && state.emulatorChild.exitCode === null) { try { state.emulatorChild.kill('SIGKILL'); } catch { /* ignore */ } }
        await sleep(500);
      }
    } else if (state.emulatorChild && !state.keepEmulator && state.emulatorChild.exitCode === null) {
      // e.g. boot failed before the serial was discovered: never leave our launched qemu behind.
      try { state.emulatorChild.kill('SIGTERM'); } catch { /* ignore */ }
    }
    if (state.createdAvd && state.keepEmulator && state.launchedEmulator) {
      log('cleanup: keeping AVD ' + state.createdAvd + ' because --keep-emulator was requested (emulator still running)');
      state.createdAvd = null;
    }
    if (state.createdAvd && !state.keepAvd) {
      const name = state.createdAvd;
      log('cleanup: deleting temporary AVD ' + name);
      const manager = state.avdmanager;
      if (manager) run(manager, ['delete', 'avd', '-n', name], { allowFailure: true, timeoutMs: 30000, env: { ...process.env, ANDROID_HOME: state.sdk, ANDROID_SDK_ROOT: state.sdk } });
      const deadline = Date.now() + 5000;
      while (Date.now() < deadline && avdExists(name)) await sleep(250);
      if (avdExists(name)) log('cleanup: WARNING AVD ' + name + ' still present under ' + avdHome() + ' (remove it manually)');
      else log('cleanup: AVD ' + name + ' deleted');
      state.createdAvd = null;
    }
  })();
  return state.cleanupPromise;
}

async function buildApk() {
  const env = { ...process.env, ANDROID_HOME: state.sdk, ANDROID_SDK_ROOT: state.sdk };
  const javaHome = resolveJavaHome();
  if (javaHome) env.JAVA_HOME = javaHome;
  const gradlew = join(ANDROID_DIR, 'gradlew');
  log('build: publishing Android SDK to local demo Maven repository');
  const publish = spawnSync(gradlew, ['-p', 'sdk', 'publish', '--console=plain'], { cwd: ANDROID_DIR, env, encoding: 'utf8', timeout: 600000, maxBuffer: 32 * 1024 * 1024 });
  if (publish.status !== 0) throw new Error('Gradle publish failed:\n' + (publish.stdout || '') + '\n' + (publish.stderr || '') + (publish.error ? '\n' + publish.error.message : ''));
  log('build: assembling Debug Demo APK');
  const assemble = spawnSync(gradlew, ['-p', 'demo', 'assembleDebug', '--console=plain'], { cwd: ANDROID_DIR, env, encoding: 'utf8', timeout: 600000, maxBuffer: 32 * 1024 * 1024 });
  if (assemble.status !== 0) throw new Error('Gradle assembleDebug failed:\n' + (assemble.stdout || '') + '\n' + (assemble.stderr || '') + (assemble.error ? '\n' + assemble.error.message : ''));
  if (!existsSync(APK)) throw new Error('APK missing after build: ' + APK);
  log('build: APK ready (' + Math.round(statSync(APK).size / 1024) + ' KiB)');
}

async function ensureDevice(options) {
  const { adb } = state;
  if (!options.skipBuild) await buildApk();
  if (!existsSync(APK)) throw new Error('Debug APK not found at ' + APK + '; run without --skip-build or build with `cd android && ./gradlew -p sdk publish && ./gradlew -p demo assembleDebug`');

  if (options.serial) {
    const device = adbDevices(adb).find((entry) => entry.serial === options.serial);
    if (!device) throw new Error('No device with serial ' + options.serial + '; adb devices lists: ' + JSON.stringify(adbDevices(adb)));
    if (device.state !== 'device') throw new Error('Device ' + options.serial + ' is ' + device.state + ', not ready');
    state.serial = options.serial;
    log('device: using existing ' + state.serial);
    return;
  }

  const avd = options.avd || (options.createAvd ? DEFAULT_AVD : null);
  if (!avd) {
    const online = adbDevices(adb).filter((entry) => entry.state === 'device');
    if (online.length === 1) { state.serial = online[0].serial; log('device: using the only online device ' + state.serial); return; }
    throw new Error(online.length === 0
      ? 'No online Android device/emulator. Pass --avd ' + DEFAULT_AVD + ' --create-avd to create and boot a temporary API 35 AVD, or --serial <serial>.'
      : 'Multiple devices online (' + online.map((entry) => entry.serial).join(', ') + '); choose one with --serial or target an AVD with --avd.');
  }

  const online = findOnlineEmulatorForAvd(adb, avd);
  if (online) { state.serial = online; log('device: reusing running emulator ' + online + ' (AVD ' + avd + ')'); return; }
  if (!options.createAvd && !avdExists(avd)) throw new Error('AVD ' + avd + ' does not exist and is not running. Pass --create-avd to create it, or choose another --avd.');
  if (options.createAvd) {
    if (avdExists(avd)) throw new Error('AVD ' + avd + ' already exists; refusing to overwrite it. Choose a fresh --avd name (temporary AVDs are deleted at the end).');
    await createAvd(avd, options);
  }
  await bootEmulator(avd, options);
}

async function createAvd(avd, options) {
  const manager = state.avdmanager;
  if (!manager) throw new Error('avdmanager not found under ANDROID_HOME/cmdline-tools/latest/bin or PATH');
  const abi = process.arch === 'arm64' ? 'arm64-v8a' : 'x86_64';
  const systemImage = options.systemImage || ('system-images;android-' + API_LEVEL + ';default;' + abi);
  const imageDir = join(state.sdk, 'system-images', 'android-' + API_LEVEL, 'default', abi);
  if (!options.systemImage && !existsSync(imageDir)) {
    const images = [];
    const base = join(state.sdk, 'system-images', 'android-' + API_LEVEL);
    if (existsSync(base)) for (const flavor of readdirSync(base)) {
      const dir = join(base, flavor);
      if (statSync(dir).isDirectory()) for (const entry of readdirSync(dir)) images.push('system-images;android-' + API_LEVEL + ';' + flavor + ';' + entry);
    }
    throw new Error('System image for ' + abi + ' not installed at ' + imageDir + '. Installed: ' + (images.join(', ') || 'none') + '. Pass --system-image <pkg>.');
  }
  log('avd: creating temporary AVD ' + avd + ' from ' + systemImage);
  const result = spawnSync(manager, ['create', 'avd', '-n', avd, '-k', systemImage, '--force'], {
    cwd: ROOT, encoding: 'utf8', input: 'no\n', timeout: 120000, maxBuffer: 16 * 1024 * 1024,
    env: { ...process.env, ANDROID_HOME: state.sdk, ANDROID_SDK_ROOT: state.sdk },
  });
  if (result.status !== 0 || !avdExists(avd)) {
    throw new Error('Failed to create AVD ' + avd + ': ' + (result.stdout || '') + '\n' + (result.stderr || '') + (result.error ? '\n' + result.error.message : ''));
  }
  state.createdAvd = avd;
}

async function bootEmulator(avd, options) {
  if (!state.emulator) throw new Error('Android emulator binary not found under ANDROID_HOME/emulator or PATH');
  const before = new Set(adbDevices(state.adb).map((entry) => entry.serial));
  const args = ['-avd', avd, '-no-window', '-no-audio', '-no-boot-anim', '-no-snapshot', '-gpu', 'swiftshader_indirect', '-netdelay', 'none', '-netspeed', 'full'];
  if (state.createdAvd) args.push('-wipe-data');
  log('emulator: booting ' + avd + ' headless (first boot can take a minute)');
  state.emulatorLog = '';
  state.emulatorExit = null;
  const child = spawn(state.emulator, args, { cwd: ROOT, env: { ...process.env, ANDROID_HOME: state.sdk, ANDROID_SDK_ROOT: state.sdk }, stdio: ['ignore', 'pipe', 'pipe'] });
  state.emulatorChild = child;
  state.launchedEmulator = true;
  child.stdout.on('data', (chunk) => { state.emulatorLog += chunk.toString(); });
  child.stderr.on('data', (chunk) => { state.emulatorLog += chunk.toString(); });
  child.once('exit', (code, signal) => { state.emulatorExit = { code, signal }; });

  const bootDeadline = Date.now() + 240000;
  let serial = null;
  while (Date.now() < bootDeadline) {
    if (state.emulatorExit) throw new Error('Emulator exited before boot (code=' + state.emulatorExit.code + ', signal=' + state.emulatorExit.signal + '):\n' + readEmulatorLogTail());
    const fresh = adbDevices(state.adb).filter((entry) => !before.has(entry.serial) && entry.serial.startsWith('emulator-'));
    if (fresh.length) { serial = fresh[0].serial; break; }
    await sleep(500);
  }
  if (!serial) throw new Error('Timed out waiting for the new emulator to appear in adb devices:\n' + readEmulatorLogTail());
  state.serial = serial;
  log('emulator: ' + serial + ' appeared; waiting for sys.boot_completed=1');
  let booted = false;
  while (Date.now() < bootDeadline) {
    if (state.emulatorExit) throw new Error('Emulator exited while booting: ' + readEmulatorLogTail());
    const result = run(state.adb, ['-s', serial, 'shell', 'getprop', 'sys.boot_completed'], { allowFailure: true, timeoutMs: 10000 });
    if (result.ok && result.stdout.trim() === '1') {
      const pm = run(state.adb, ['-s', serial, 'shell', 'pm', 'path', 'android'], { allowFailure: true, timeoutMs: 15000 });
      if (pm.ok && pm.stdout.includes('package:')) { booted = true; break; }
    }
    await sleep(1000);
  }
  if (!booted) throw new Error('Emulator ' + serial + ' did not finish booting within 240 s:\n' + readEmulatorLogTail());
  // The package manager can still be settling right after boot_completed; wait briefly for the boot animation to stop.
  for (let attempt = 0; attempt < 20; attempt++) {
    const result = run(state.adb, ['-s', serial, 'shell', 'getprop', 'init.svc.bootanim'], { allowFailure: true, timeoutMs: 10000 });
    if (result.ok && result.stdout.trim() === 'stopped') break;
    await sleep(500);
  }
  log('emulator: ' + serial + ' boot completed');
}

function adbOutput(serial, args, timeoutMs = 30000) {
  return run(state.adb, ['-s', serial, ...args], { timeoutMs, allowFailure: true });
}

async function startFixture(scenario) {
  await stopFixture();
  state.fixtureOutput = '';
  const script = join(ROOT, scenario.fixture.script);
  if (!existsSync(script)) throw new Error('Fixture script missing: ' + script);
  // Wait until a previous fixture that used the same port has released it.
  await waitForPort(scenario.port, 3000, false);
  const child = spawn(process.execPath, [script], { cwd: ROOT, env: { ...process.env, PORT: String(scenario.port) }, stdio: ['ignore', 'pipe', 'pipe'] });
  state.fixture = { child, scenario };
  child.stdout.on('data', (chunk) => { state.fixtureOutput += chunk.toString(); });
  child.stderr.on('data', (chunk) => { state.fixtureOutput += chunk.toString(); });
  let exited = null;
  child.once('exit', (code, signal) => { exited = { code, signal }; });
  const deadline = Date.now() + 12000;
  while (Date.now() < deadline) {
    if (exited) throw new Error('Fixture ' + scenario.fixture.label + ' exited during startup (code=' + exited.code + ', signal=' + exited.signal + '):\n' + state.fixtureOutput);
    if (await waitForPort(scenario.port, 250, true)) {
      log('fixture: ' + scenario.fixture.label + ' listening on ws://127.0.0.1:' + scenario.port + '/ble');
      return;
    }
  }
  throw new Error('Fixture ' + scenario.fixture.label + ' did not listen on port ' + scenario.port + ' within 12 s:\n' + state.fixtureOutput);
}

function readLogcat(serial) {
  const result = adbOutput(serial, ['logcat', '-d', '-s', LOGCAT_TAG + ':I', 'AndroidRuntime:E'], 30000);
  return result.ok ? result.stdout : result.stderr || '';
}

async function ensureReverse(serial, port) {
  // First-time mappings print the port; re-adding an existing mapping may print nothing, so
  // confirm via "adb reverse --list" instead of parsing stdout. Retry briefly for adb hiccups.
  let last = '';
  for (let attempt = 0; attempt < 4; attempt++) {
    const reverse = adbOutput(serial, ['reverse', 'tcp:' + port, 'tcp:' + port], 15000);
    const list = adbOutput(serial, ['reverse', '--list'], 10000);
    const listText = (list.stdout + list.stderr).trim();
    const mapped = list.ok && listText.split(/\r?\n/).some((line) => line.includes('tcp:' + port + ' tcp:' + port));
    if (reverse.ok && mapped) return;
    last = 'reverse=' + JSON.stringify((reverse.stdout + reverse.stderr).trim()) + ' status=' + reverse.status + ' list=' + JSON.stringify(listText) + ' mapped=' + mapped;
    await sleep(500);
  }
  throw new Error('adb reverse tcp:' + port + ' failed: ' + last);
}

export async function runScenario(scenarioId, options) {
  const scenario = SCENARIOS[scenarioId];
  const serial = state.serial;
  const startedAt = Date.now();
  let fixtureStarted = false;
  try {
    await startFixture(scenario);
    fixtureStarted = true;
    await ensureReverse(serial, scenario.port);
    state.reversedPorts.add(scenario.port);
    adbOutput(serial, ['shell', 'am', 'force-stop', DEMO_PACKAGE], 15000);
    adbOutput(serial, ['logcat', '-c'], 15000);
    const args = ['shell', 'am', 'start', '-W', '-n', scenario.activity, ...scenario.args];
    const start = adbOutput(serial, args, 60000);
    const startText = start.stdout + start.stderr;
    if (!start.ok || /^Error:/m.test(startText) || !startText.includes('Activity: ')) {
      throw new Error('Activity did not start: ' + startText.trim());
    }
    const timeoutMs = options.timeout !== null ? options.timeout * 1000 : scenario.timeoutMs;
    const deadline = Date.now() + timeoutMs;
    let logText = '';
    while (Date.now() < deadline) {
      logText = readLogcat(serial);
      const summary = scenario.summaryPattern.exec(logText);
      if (summary) {
        const checks = summary[1] !== undefined ? Number(summary[1]) : null;
        if (scenario.expectedChecks !== undefined && checks !== scenario.expectedChecks) {
          return { id: scenarioId, pass: false, checks, log: logText, reason: 'Expected ' + scenario.expectedChecks + ' checks, activity reported ' + checks, durationMs: Date.now() - startedAt };
        }
        const failLine = logText.split(/\r?\n/).find((line) => line.includes('FAIL:'));
        if (failLine) return { id: scenarioId, pass: false, checks, log: logText, reason: failLine, durationMs: Date.now() - startedAt };
        return { id: scenarioId, pass: true, checks, log: logText, durationMs: Date.now() - startedAt };
      }
      const failLine = logText.split(/\r?\n/).find((line) => line.includes('FAIL:'));
      if (failLine) return { id: scenarioId, pass: false, checks: null, log: logText, reason: failLine, durationMs: Date.now() - startedAt };
      if (logText.includes('FATAL EXCEPTION')) return { id: scenarioId, pass: false, checks: null, log: logText, reason: 'App crashed (FATAL EXCEPTION)', durationMs: Date.now() - startedAt };
      await sleep(350);
    }
    return { id: scenarioId, pass: false, checks: null, log: logText, reason: 'Timed out after ' + Math.round(timeoutMs / 1000) + ' s waiting for ' + scenario.summaryPattern, durationMs: Date.now() - startedAt };
  } catch (error) {
    const logText = readLogcat(serial);
    return { id: scenarioId, pass: false, checks: null, log: logText, reason: error.message, durationMs: Date.now() - startedAt };
  } finally {
    if (fixtureStarted) await stopFixture();
  }
}

async function main() {
  let options;
  try { options = parseArgs(process.argv.slice(2)); } catch (error) { console.error('[android-smoke] ' + error.message); process.exitCode = 2; return; }
  if (options.help) { console.log(USAGE); return; }
  state.keepEmulator = options.keepEmulator;
  state.keepAvd = options.keepAvd;
  state.diagnosticsDir = options.diagnosticsDir;
  state.phase = 'sdk';
  state.sdk = findSdk();
  if (!state.sdk) throw new Error('Android SDK with platform-tools and platforms/android-' + API_LEVEL + ' not found. Set ANDROID_HOME (or ANDROID_SDK_ROOT).');
  state.adb = resolveTool(state.sdk, 'platform-tools/adb', 'adb');
  state.emulator = resolveTool(state.sdk, 'emulator/emulator', 'emulator');
  state.avdmanager = findAvdManager(state.sdk);
  if (!state.adb) throw new Error('adb not found under ' + state.sdk + '/platform-tools or PATH');
  log('SDK: ' + state.sdk);

  state.phase = 'device';
  await ensureDevice(options);
  state.phase = 'install';
  log('installing Debug Demo APK on ' + state.serial);
  const install = run(state.adb, ['-s', state.serial, 'install', '-r', APK], { timeoutMs: 180000 });
  if (!/Success/.test(install.stdout + install.stderr)) throw new Error('adb install did not report Success: ' + install.stdout + install.stderr);

  const ids = options.scenario === 'all' ? Object.keys(SCENARIOS) : [options.scenario];
  const results = state.results;
  for (const id of ids) {
    state.phase = 'scenario:' + id;
    log('scenario ' + id + ': starting ' + SCENARIOS[id].title);
    const result = await runScenario(id, options);
    result.fixtureLog = state.fixtureOutput;
    results.push(result);
    if (options.verbose || !result.pass) console.log(result.log.trim());
    if (result.pass) log('scenario ' + id + ': PASS' + (result.checks !== null ? ' (' + result.checks + ' checks)' : '') + ' in ' + result.durationMs + ' ms');
    else log('scenario ' + id + ': FAIL - ' + result.reason + ' [' + result.durationMs + ' ms]');
  }
  const failed = results.filter((result) => !result.pass);
  console.log('');
  console.log('Android smoke summary (' + state.serial + '):');
  for (const result of results) {
    console.log('  ' + (result.pass ? 'PASS' : 'FAIL') + '  ' + result.id.padEnd(12) + (result.checks !== null ? String(result.checks).padStart(3) + ' checks' : '          ') + '  ' + (result.pass ? result.durationMs + ' ms' : result.reason));
  }
  if (failed.length) process.exitCode = 1;
  state.phase = failed.length ? 'failed' : 'done';
}

let terminating = false;
async function terminate(code) {
  if (terminating) return;
  terminating = true;
  writeDiagnostics();
  try { await cleanup(); } catch (error) { console.error('[android-smoke] cleanup error: ' + error.message); }
  process.exit(code);
}
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => { void terminate(130); });

main().catch(async (error) => {
  state.fatalError = error && error.message ? error.message : String(error);
  console.error('[android-smoke] ERROR: ' + error.message);
  process.exitCode = 1;
}).finally(async () => {
  writeDiagnostics();
  try { await cleanup(); } catch (error) { console.error('[android-smoke] cleanup error: ' + error.message); process.exitCode = 1; }
  if (state.launchedEmulator && !state.keepEmulator) log('done (emulator stopped)');
});
