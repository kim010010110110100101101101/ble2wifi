#!/usr/bin/env node
// Audit the public API surface that the Android Hook remaps onto dev.ble2wifi.BridgeBle$*.
//
// When an app compiled against android.jar runs through the BLE2WiFi Gradle Hook, calls such as
// BluetoothAdapter.setName() or ScanRecord.getBytes() are rewritten to BridgeBle$Adapter /
// BridgeBle$ScanRecord. Any method that is absent there fails at runtime with NoSuchMethodError
// (or IncompatibleClassChangeError for fields). This script diffs the bridge classes against the
// real android-35 android.jar via `javap`, normalises remapped descriptors, and compares the
// remaining gaps with android/api-diff-baseline.json so CI fails when a gap regresses.
//
// Usage:
//   node scripts/android-api-diff.mjs                 # audit, exit 1 on new gaps/conflicts
//   node scripts/android-api-diff.mjs --json          # machine-readable report
//   node scripts/android-api-diff.mjs --update-baseline  # rewrite baseline from current gaps
//   node scripts/android-api-diff.mjs --report-only   # print gaps, always exit 0 unless tooling fails
//   node scripts/android-api-diff.mjs --classes <dir> # override compiled BridgeBle class directory
//
// Exit codes: 0 = clean; 1 = API drift, conflict, or missing core method; 2 = tooling error.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const ANDROID_DIR = join(ROOT, 'android');
const API_LEVEL = 35;
const BASELINE_PATH = join(ANDROID_DIR, 'api-diff-baseline.json');
const BRIDGE_PREFIX = 'dev.ble2wifi.BridgeBle$';

// BridgeBle nested class -> android framework type it replaces in hooked app bytecode.
// Keep in sync with android/sdk/hook/src/main/java/dev/ble2wifi/hook/BleVisitor.java TYPES.
export const REMAPPED_TYPES = {
  Manager: 'android.bluetooth.BluetoothManager',
  Adapter: 'android.bluetooth.BluetoothAdapter',
  Device: 'android.bluetooth.BluetoothDevice',
  Gatt: 'android.bluetooth.BluetoothGatt',
  GattCallback: 'android.bluetooth.BluetoothGattCallback',
  Scanner: 'android.bluetooth.le.BluetoothLeScanner',
  ScanCallback: 'android.bluetooth.le.ScanCallback',
  ScanResult: 'android.bluetooth.le.ScanResult',
  ScanRecord: 'android.bluetooth.le.ScanRecord',
};

// Methods the bridge explicitly promises to support. A gap here is always fatal, even if a
// baseline entry exists: bump this list together with the compatibility implementation + test.
export const REQUIRED_CORE = {
  ScanRecord: [
    'getBytes', // API 33: raw advertisement bytes
    'getAdvertisingDataMap', // API 33: parsed advertising data sections
    'getAdvertiseFlags', // API 21: AD flags byte
    'getServiceSolicitationUuids', // API 29: service solicitation UUID list
    'getDeviceName', 'getServiceUuids', 'getManufacturerSpecificData', 'getServiceData', 'getTxPowerLevel',
  ],
  Adapter: [
    'getDefaultAdapter', 'isEnabled', 'getState', 'getBluetoothLeScanner', 'getRemoteDevice', 'getAddress',
    'getName', 'setName', 'getScanMode', 'getDiscoverableTimeout', 'setDiscoverableTimeout', 'getBondedDevices',
    'checkBluetoothAddress', 'getProfileConnectionState', 'getBluetoothLeAdvertiser',
  ],
  Device: [
    'getAddress', 'getName', 'getAlias', 'setAlias', 'getType', 'getBondState', 'createBond', 'setPin',
    'setPairingConfirmation', 'fetchUuidsWithSdp', 'getUuids', 'getBluetoothClass', 'connectGatt',
  ],
  Gatt: [
    'getDevice', 'getServices', 'getService', 'discoverServices', 'readCharacteristic', 'writeCharacteristic',
    'setCharacteristicNotification', 'writeDescriptor', 'readDescriptor', 'requestMtu', 'requestConnectionPriority',
    'readRemoteRssi', 'beginReliableWrite', 'executeReliableWrite', 'abortReliableWrite', 'readPhy',
    'setPreferredPhy', 'connect', 'disconnect', 'close', 'getConnectionState', 'getConnectedDevices',
    'getDevicesMatchingConnectionStates',
  ],
  GattCallback: [
    'onConnectionStateChange', 'onServicesDiscovered', 'onCharacteristicRead', 'onCharacteristicWrite',
    'onCharacteristicChanged', 'onDescriptorRead', 'onDescriptorWrite', 'onReliableWriteCompleted',
    'onReadRemoteRssi', 'onMtuChanged', 'onPhyUpdate', 'onPhyRead', 'onServiceChanged',
  ],
  Scanner: ['startScan', 'stopScan', 'flushPendingScanResults'],
  ScanCallback: ['onScanResult', 'onBatchScanResults', 'onScanFailed'],
  ScanResult: ['getDevice', 'getRssi', 'getScanRecord', 'isConnectable', 'getTimestampNanos', 'isLegacy', 'getDataStatus', 'getPrimaryPhy', 'getSecondaryPhy', 'getAdvertisingSid', 'getTxPower', 'getPeriodicAdvertisingInterval'],
  Manager: ['getAdapter', 'getConnectionState', 'getConnectedDevices', 'getDevicesMatchingConnectionStates'],
};

function parseArgs(argv) {
  const options = { json: false, reportOnly: false, updateBaseline: false, classes: null, baseline: BASELINE_PATH, verbose: false };
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index];
    if (arg === '--json') options.json = true;
    else if (arg === '--report-only') options.reportOnly = true;
    else if (arg === '--update-baseline') options.updateBaseline = true;
    else if (arg === '--verbose') options.verbose = true;
    else if (arg === '--classes') options.classes = argv[++index];
    else if (arg === '--baseline') options.baseline = resolve(argv[++index]);
    else if (arg === '--help' || arg === '-h') { console.log(readFileSync(fileURLToPath(import.meta.url), 'utf8').split('// Exit codes:')[0].replace(/^#!.*\n/, '').replace(/^\/\/ ?/gm, '')); process.exit(0); }
    else throw new Error('Unknown argument: ' + arg);
  }
  return options;
}

function findJavaBin(name) {
  const candidates = [];
  if (process.env.JAVA_HOME) candidates.push(join(process.env.JAVA_HOME, 'bin', name));
  // macOS: ask /usr/libexec/java_home for the installed JDK instead of hardcoding a user path.
  if (process.platform === 'darwin' && existsSync('/usr/libexec/java_home')) {
    for (const args of [[], ['-v', '17']]) {
      try {
        const home = execFileSync('/usr/libexec/java_home', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
        if (home) candidates.push(join(home, 'bin', name));
      } catch { /* no matching JDK registered with java_home */ }
    }
  }
  for (const dir of (process.env.PATH || '').split(':').filter(Boolean)) candidates.push(join(dir, name));
  for (const candidate of candidates) if (candidate && existsSync(candidate)) return candidate;
  return null;
}

function findAndroidJar() {
  const homes = [process.env.ANDROID_HOME, process.env.ANDROID_SDK_ROOT, join(process.env.HOME || '', 'Library/Android/sdk'), join(process.env.HOME || '', 'Android/Sdk')].filter(Boolean);
  for (const home of homes) {
    const jar = join(home, 'platforms', 'android-' + API_LEVEL, 'android.jar');
    if (existsSync(jar)) return { jar, home };
  }
  return null;
}

function findBridgeClasses(options) {
  const candidates = [options.classes, join(ANDROID_DIR, 'sdk/runtime/build/intermediates/javac/release/compileReleaseJavaWithJavac/classes'), join(ANDROID_DIR, 'sdk/runtime/build/intermediates/javac/debug/compileDebugJavaWithJavac/classes')].filter(Boolean);
  for (const dir of candidates) {
    if (existsSync(join(dir, 'dev/ble2wifi/BridgeBle.class'))) return dir;
  }
  return null;
}

function javap(javapBin, classpath, className) {
  return execFileSync(javapBin, ['-public', '-s', '-cp', classpath, className], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
}

// Parse `javap -public -s` into fields and methods with descriptors.
export function parseJavap(text) {
  const lines = text.split(/\r?\n/);
  const members = [];
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index];
    if (!/^  (public|protected) /.test(line)) continue;
    const signature = line.trim();
    const descriptorLine = lines[index + 1] || '';
    const descriptorMatch = /^\s+descriptor: (.+)$/.exec(descriptorLine);
    const descriptor = descriptorMatch ? descriptorMatch[1].trim() : '';
    const methodName = /(?:^|\s)([\w$]+)\(/.exec(signature)?.[1] || null;
    if (methodName) {
      members.push({ kind: 'method', name: methodName, descriptor, signature });
      continue;
    }
    // Field: public [static] [final] <type> <name>;
    const fieldMatch = /(?:^|\s)([\w$]+);$/.exec(signature);
    if (fieldMatch) members.push({ kind: 'field', name: fieldMatch[1], descriptor, signature });
  }
  return members;
}

const ANDROID_TO_BRIDGE = new Map(Object.entries(REMAPPED_TYPES).map(([simple, fq]) => [fq.replace(/\./g, '/'), 'dev/ble2wifi/BridgeBle$' + simple]));

// Canonicalise a descriptor/type reference so BridgeBle$X and its hooked android type compare equal.
export function canonicalDescriptor(descriptor) {
  let result = descriptor;
  for (const [androidType, bridgeType] of ANDROID_TO_BRIDGE) {
    result = result.split('L' + androidType + ';').join('L' + bridgeType + ';');
  }
  return result;
}

// Display form: bridge types shown as the framework type apps actually call.
export function displayDescriptor(descriptor) {
  let result = descriptor;
  for (const [androidType, bridgeType] of ANDROID_TO_BRIDGE) {
    result = result.split('L' + bridgeType + ';').join('L' + androidType + ';');
  }
  return result;
}

export function keyOf(member) {
  return member.kind + ':' + member.name + (member.kind === 'method' ? canonicalDescriptor(member.descriptor) : ':' + canonicalDescriptor(member.descriptor));
}

export function audit({ javapBin, androidJar, classesDir, includeExtra = true }) {
  const classes = [];
  const allMissing = [];
  const allConflicts = [];
  for (const [simple, fq] of Object.entries(REMAPPED_TYPES)) {
    const bridgeMembers = parseJavap(javap(androidJar && classesDir ? javapBin : javapBin, classesDir, BRIDGE_PREFIX + simple));
    const androidMembers = parseJavap(javap(javapBin, androidJar, fq));
    // Skip constructors (none are public in the bridge) and synthetic members.
    const bridgeKeys = new Map();
    for (const member of bridgeMembers) {
      if (member.name === simple || member.name === 'BridgeBle') continue;
      bridgeKeys.set(keyOf(member), member);
    }
    const androidKeys = new Map();
    for (const member of androidMembers) {
      if (member.name === fq.split('.').pop() || member.name === simple) continue;
      androidKeys.set(keyOf(member), member);
    }
    const missing = [];
    const conflicts = [];
    for (const [key, androidMember] of androidKeys) {
      if (bridgeKeys.has(key)) continue;
      if (androidMember.kind === 'method') {
        // Same method name + parameter types but a different return type is a hard conflict.
        const paramPart = canonicalDescriptor(androidMember.descriptor).slice(0, canonicalDescriptor(androidMember.descriptor).lastIndexOf(')') + 1);
        const near = [...bridgeKeys.values()].find((member) => member.kind === 'method' && member.name === androidMember.name && canonicalDescriptor(member.descriptor).slice(0, canonicalDescriptor(member.descriptor).lastIndexOf(')') + 1) === paramPart);
        if (near) {
          conflicts.push({ className: simple, android: androidMember, bridge: near });
          continue;
        }
      } else {
        const near = [...bridgeKeys.values()].find((member) => member.kind === 'field' && member.name === androidMember.name);
        if (near) { conflicts.push({ className: simple, android: androidMember, bridge: near }); continue; }
      }
      missing.push(androidMember);
    }
    const extra = includeExtra ? [...bridgeKeys.entries()].filter(([key]) => !androidKeys.has(key)).map(([, member]) => member) : [];
    const covered = androidKeys.size - missing.length - conflicts.length;
    classes.push({ bridgeClass: BRIDGE_PREFIX + simple, androidClass: fq, androidMembers: androidKeys.size, bridgeMembers: bridgeKeys.size, covered, missing, conflicts, extra });
    for (const member of missing) allMissing.push({ className: simple, ...member });
    for (const conflict of conflicts) allConflicts.push(conflict);
  }
  return { classes, missing: allMissing, conflicts: allConflicts, generatedAt: new Date().toISOString(), apiLevel: API_LEVEL };
}

function baselineEntries(auditResult) {
  return auditResult.missing.map((member) => member.className + '#' + member.kind + ':' + member.name + displayDescriptor(member.descriptor)).sort();
}

function requiredMissing(auditResult) {
  const result = [];
  for (const [className, names] of Object.entries(REQUIRED_CORE)) {
    for (const [key, member] of Object.entries(auditResult.missing.filter((entry) => entry.className === className))) {
      if (names.includes(member.name)) result.push({ className, name: member.name, descriptor: displayDescriptor(member.descriptor) });
    }
  }
  return result;
}

function humanReport(result, baselineInfo) {
  const lines = [];
  lines.push('Android Hook API diff: android-' + result.apiLevel + ' android.jar vs BridgeBle$* (remapped types)');
  lines.push('');
  for (const entry of result.classes) {
    lines.push(entry.bridgeClass.replace(BRIDGE_PREFIX, 'BridgeBle$') + '  <->  ' + entry.androidClass + '   covered ' + entry.covered + '/' + entry.androidMembers + ', missing ' + entry.missing.length + ', conflicts ' + entry.conflicts.length + ', bridge extras ' + entry.extra.length);
    for (const conflict of entry.conflicts) {
      lines.push('  CONFLICT ' + conflict.android.name + ': android=' + conflict.android.descriptor + ' bridge=' + displayDescriptor(conflict.bridge.descriptor));
    }
    for (const member of entry.missing) {
      lines.push('  gap  ' + member.name + displayDescriptor(member.descriptor));
    }
  }
  lines.push('');
  lines.push('Total: ' + result.classes.reduce((sum, entry) => sum + entry.covered, 0) + ' covered, ' + result.missing.length + ' missing, ' + result.conflicts.length + ' conflicts.');
  if (baselineInfo) lines.push(baselineInfo);
  return lines.join('\n');
}

async function main() {
  let options;
  try { options = parseArgs(process.argv.slice(2)); } catch (error) { console.error(error.message); process.exit(2); }
  const javapBin = findJavaBin('javap');
  if (!javapBin) { console.error('android-api-diff: javap not found. Set JAVA_HOME to a JDK 17 installation.'); process.exit(2); }
  const android = findAndroidJar();
  if (!android) { console.error('android-api-diff: platforms/android-' + API_LEVEL + '/android.jar not found. Set ANDROID_HOME.'); process.exit(2); }
  const classesDir = findBridgeClasses(options);
  if (!classesDir) {
    console.error('android-api-diff: compiled BridgeBle classes not found. Run `cd android && ./gradlew -p sdk :runtime:compileReleaseJavaWithJavac` first, or pass --classes <dir>.');
    process.exit(2);
  }
  const result = audit({ javapBin, androidJar: android.jar, classesDir });
  const generated = baselineEntries(result);
  const coreGaps = requiredMissing(result);

  if (options.updateBaseline) {
    const baseline = { apiLevel: API_LEVEL, description: 'Known android.jar API gaps for Hook-remapped BridgeBle$* types. Generated by scripts/android-api-diff.mjs --update-baseline. Every entry here fails at runtime with NoSuchMethodError/NoSuchFieldError if app code calls it; keep this list shrinking.', gaps: generated };
    writeFileSync(options.baseline, JSON.stringify(baseline, null, 2) + '\n');
    const message = 'Wrote ' + generated.length + ' known gaps to ' + options.baseline;
    if (options.json) console.log(JSON.stringify({ ...result, coreGaps, baselineWritten: options.baseline, gaps: generated }, null, 2));
    else console.log(humanReport(result, message));
    process.exit(coreGaps.length || result.conflicts.length ? 1 : 0);
  }

  let baseline = null;
  if (existsSync(options.baseline)) {
    try { baseline = JSON.parse(readFileSync(options.baseline, 'utf8')); }
    catch (error) { console.error('android-api-diff: baseline is not valid JSON: ' + options.baseline + ' (' + error.message + ')'); process.exit(2); }
  }
  const known = new Set(baseline?.gaps || []);
  const newGaps = generated.filter((entry) => !known.has(entry));
  const stale = [...known].filter((entry) => !generated.includes(entry));
  const drift = [];
  if (newGaps.length) drift.push('NEW gaps not in baseline (' + newGaps.length + '):\n  ' + newGaps.join('\n  '));
  if (stale.length) drift.push('STALE baseline entries (' + stale.length + ') - implemented or renamed; run --update-baseline:\n  ' + stale.join('\n  '));
  if (coreGaps.length) drift.push('REQUIRED core methods missing (' + coreGaps.length + '):\n  ' + coreGaps.map((entry) => entry.className + '#' + entry.name + entry.descriptor).join('\n  '));
  if (result.conflicts.length) drift.push('SIGNATURE CONFLICTS (' + result.conflicts.length + '):\n  ' + result.conflicts.map((conflict) => conflict.className + '#' + conflict.android.name + ' android=' + conflict.android.descriptor + ' bridge=' + displayDescriptor(conflict.bridge.descriptor)).join('\n  '));

  const summary = 'Baseline: ' + (baseline ? known.size + ' known gaps (' + options.baseline.replace(ROOT + '/', '') + ')' : 'not found at ' + options.baseline) + '; new=' + newGaps.length + ', stale=' + stale.length + ', required-core-missing=' + coreGaps.length + ', conflicts=' + result.conflicts.length + '.';
  if (options.json) {
    console.log(JSON.stringify({ ...result, baseline: { known: known.size, newGaps, stale, coreGaps, drift }, gaps: generated, summary }, null, 2));
  } else {
    console.log(humanReport(result, summary));
    for (const entry of drift) console.log('\n' + entry);
  }
  if (options.reportOnly) process.exit(0);
  process.exit(drift.length ? 1 : 0);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
