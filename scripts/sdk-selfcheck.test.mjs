// Tests for scripts/sdk-selfcheck.mjs: fixture hits, exit codes, --json, integration hints.
// Run: node --test scripts/sdk-selfcheck.test.mjs
// The legacy assertions below expect the original Chinese messages; test-locale defaults
// BLE2WIFI_LANG to zh-CN when it is unset so standalone and `npm run test:tools` runs agree.

import './test-locale.mjs';

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const TEST_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = dirname(TEST_DIR);
const CLI = join(TEST_DIR, 'sdk-selfcheck.mjs');
const FIXTURES = join(TEST_DIR, 'fixtures', 'sdk-selfcheck');
const IOS = join(FIXTURES, 'ios');
const ANDROID = join(FIXTURES, 'android');
const INTEGRATION = join(FIXTURES, 'integration');

function runCli(args) {
  return spawnSync(process.execPath, [CLI, ...args], { cwd: REPO_ROOT, encoding: 'utf8' });
}

function runJson(args) {
  const res = runCli([...args, '--json']);
  assert.equal(res.stderr, '', 'unexpected stderr: ' + res.stderr);
  let report;
  try {
    report = JSON.parse(res.stdout);
  } catch (error) {
    assert.fail('--json stdout is not parseable: ' + error.message + '\n' + res.stdout.slice(0, 400));
  }
  assert.equal(report.schema, 'ble2wifi-sdk-selfcheck/v1');
  const counted = { supported: 0, unsupported: 0, localOnly: 0, unknown: 0 };
  for (const finding of report.findings) counted[finding.status] = (counted[finding.status] || 0) + 1;
  assert.deepEqual(counted, report.summary.findings, 'summary.findings must match findings[]');
  assert.equal(report.summary.findings.supported + report.summary.findings.unsupported +
    report.summary.findings.localOnly + report.summary.findings.unknown, report.findings.length);
  for (const finding of report.findings) {
    assert.equal(typeof finding.file, 'string');
    assert.ok(finding.line >= 1, 'line must be 1-based');
    assert.ok(finding.platform === 'ios' || finding.platform === 'android');
    assert.equal(typeof finding.label, 'string');
    assert.equal(typeof finding.advice, 'string');
  }
  return { res, report };
}

function byRule(report, rule) {
  return report.findings.filter((f) => f.rule === rule);
}

test('supported fixtures: clean exit 0, --json parseable, supported + localOnly hits', () => {
  const { res, report } = runJson([
    '--platform', 'all',
    '--path', join(IOS, 'supported.swift'),
    '--path', join(ANDROID, 'SupportedHost.java')
  ]);
  assert.equal(res.status, 0);
  assert.equal(report.summary.failed, false);
  assert.equal(report.summary.exitCode, 0);
  assert.equal(report.summary.findings.unsupported, 0);
  assert.equal(report.summary.findings.unknown, 0);
  assert.ok(report.summary.findings.supported > 30, 'expected many supported hits');
  assert.ok(report.summary.findings.localOnly > 5, 'expected localOnly hits');
  assert.equal(report.summary.codeFiles.ios, 1);
  assert.equal(report.summary.codeFiles.android, 1);

  assert.ok(byRule(report, 'ios-central-scan').length >= 1, 'iOS scanForPeripherals should hit');
  assert.ok(byRule(report, 'ios-cb-did-discover').length >= 1, 'iOS didDiscover callback should hit');
  assert.ok(byRule(report, 'ios-peripheral-write-value').length >= 1, 'iOS writeValue should hit');
  assert.ok(byRule(report, 'android-gatt-write-characteristic').length >= 1, 'Android writeCharacteristic should hit');
  assert.ok(byRule(report, 'android-cb-characteristic-changed').length >= 1, 'Android onCharacteristicChanged should hit');
  assert.ok(byRule(report, 'android-local-connection-priority').length >= 1, 'requestConnectionPriority should be localOnly');
  assert.ok(byRule(report, 'ios-local-read-rssi').length >= 1, 'readRSSI should be localOnly');

  // Comment + string mentions of unsupported names must NOT be reported.
  const text = JSON.stringify(report.findings);
  assert.ok(!text.includes('CBPeripheralManager'), 'comment/string CBPeripheralManager must not be reported');
  assert.ok(!text.includes('BluetoothGattServer'), 'string BluetoothGattServer must not be reported');
  assert.ok(!text.includes('BluetoothLeAdvertiser'), 'comment BluetoothLeAdvertiser must not be reported');

  // file:line points at the real call site.
  const scan = byRule(report, 'ios-central-scan')[0];
  assert.ok(scan.file.endsWith('supported.swift'));
  assert.ok(scan.line > 0 && scan.column > 0);
  assert.ok(scan.snippet.includes('scanForPeripherals'));
});

test('iOS unsupported fixture exits 2 and reports rule, file:line and advice', () => {
  const { res, report } = runJson(['--platform', 'ios', '--path', join(IOS, 'unsupported.swift')]);
  assert.equal(res.status, 2);
  assert.equal(report.summary.failed, true);
  assert.equal(report.summary.exitCode, 2);
  assert.ok(report.summary.findings.unsupported >= 3);
  assert.equal(report.summary.findings.supported, 0);

  const rules = new Set(report.findings.map((f) => f.rule));
  assert.ok(rules.has('ios-unsupported-peripheral-role'));
  assert.ok(rules.has('ios-unsupported-restore'));
  assert.ok(rules.has('ios-unsupported-corebluetooth-qualified'));

  const peripheralManager = report.findings.find((f) => f.matched.includes('CBPeripheralManager'));
  assert.ok(peripheralManager, 'CBPeripheralManager finding missing');
  assert.equal(peripheralManager.status, 'unsupported');
  assert.equal(peripheralManager.platform, 'ios');
  assert.equal(peripheralManager.line, 11, 'file:line should point at the CBPeripheralManager call');
  assert.ok(peripheralManager.advice.length > 0);
  assert.ok(peripheralManager.file.endsWith('unsupported.swift'));
});

test('Android unsupported fixture exits 2 with advertiser / discovery / hook / scan rules', () => {
  const { res, report } = runJson(['--platform', 'android', '--path', join(ANDROID, 'UnsupportedHost.java')]);
  assert.equal(res.status, 2);
  assert.ok(report.summary.findings.unsupported >= 6);
  const rules = new Set(report.findings.map((f) => f.rule));
  for (const expected of [
    'android-unsupported-advertiser',
    'android-unsupported-classic-discovery',
    'android-unsupported-string-system-service',
    'android-unsupported-le-scan',
    'android-unsupported-report-delay',
    'android-unsupported-scanfilter'
  ]) {
    assert.ok(rules.has(expected), 'missing unsupported rule: ' + expected);
  }
  const stringService = report.findings.find((f) => f.rule === 'android-unsupported-string-system-service');
  assert.ok(stringService.matched.includes('getSystemService'));
  assert.ok(stringService.advice.includes('getSystemService(BluetoothManager.class)'));
});

test('unknown tokens exit 0 by default and become failures with --fail-on unknown', () => {
  const ios = runJson(['--platform', 'ios', '--path', join(IOS, 'unknown.swift')]);
  assert.equal(ios.res.status, 0);
  assert.equal(ios.report.summary.findings.unknown, 1);
  assert.equal(ios.report.findings[0].matched, 'CBAdvertisementDataScanResponseDataKey');
  assert.equal(ios.report.findings[0].rule, 'unknown-token');
  assert.ok(ios.report.findings.some((f) => f.status === 'supported'), 'supported call alongside unknown');

  const strict = runCli(['--platform', 'ios', '--path', join(IOS, 'unknown.swift'), '--fail-on', 'unknown', '--json']);
  assert.equal(strict.status, 2);

  const android = runJson(['--platform', 'android', '--path', join(ANDROID, 'UnknownHost.java')]);
  assert.equal(android.res.status, 0);
  assert.ok(android.report.summary.findings.unknown >= 2);
  const tokens = android.report.findings.filter((f) => f.rule === 'unknown-token').map((f) => f.matched);
  assert.ok(tokens.includes('BluetoothHeadset'));
  assert.ok(android.report.findings.some((f) => f.rule === 'android-unknown-callback-type'));
});

test('--fail-on none turns unsupported into exit 0; --fail-on accepts comma lists', () => {
  const none = runJson(['--platform', 'ios', '--path', join(IOS, 'unsupported.swift'), '--fail-on', 'none']);
  assert.equal(none.res.status, 0);
  assert.equal(none.report.summary.failed, false);
  assert.ok(none.report.summary.findings.unsupported > 0, 'findings still reported');

  const both = runJson(['--platform', 'all', '--path', join(IOS, 'unknown.swift'), '--path', join(IOS, 'unsupported.swift'), '--fail-on', 'unsupported,unknown']);
  assert.equal(both.res.status, 2);
  assert.deepEqual(both.report.failOn, ['unsupported', 'unknown']);
  assert.ok(both.report.summary.findings.unsupported > 0);
  assert.ok(both.report.summary.findings.unknown > 0);
});

test('--platform filters code files and counts skipped files', () => {
  const { res, report } = runJson(['--platform', 'android', '--path', FIXTURES]);
  assert.equal(res.status, 2);
  assert.ok(report.findings.length > 0);
  assert.ok(report.findings.every((f) => f.platform === 'android'));
  assert.equal(report.summary.codeFiles.ios, 0);
  assert.ok(report.summary.codeFiles.android >= 3);
  assert.ok(report.summary.skippedByPlatform >= 4, 'iOS fixtures should be skipped for --platform android');

  const ios = runJson(['--platform', 'ios', '--path', FIXTURES]);
  assert.equal(ios.res.status, 2);
  assert.ok(ios.report.findings.every((f) => f.platform === 'ios'));
  assert.equal(ios.report.summary.codeFiles.android, 0);
  assert.ok(ios.report.summary.skippedByPlatform >= 3);
});

test('integration hints: found on the integration fixture, not counted as findings, exit 0', () => {
  const { res, report } = runJson(['--platform', 'all', '--path', INTEGRATION]);
  assert.equal(res.status, 0);
  assert.equal(report.summary.failed, false);
  assert.equal(report.summary.findings.unsupported, 0);
  const ids = new Set(report.integration.map((h) => h.id));
  for (const expected of [
    'ios-podfile', 'ios-swift-import', 'ios-compile-condition', 'ios-configure',
    'android-hook-plugin', 'android-runtime-dep', 'android-packages',
    'android-configure', 'android-cleartext', 'android-class-system-service'
  ]) {
    assert.ok(ids.has(expected), 'missing integration hint: ' + expected);
  }
  assert.ok(report.integration.every((h) => h.status === 'found'));
  assert.ok(report.integration.every((h) => h.platform === 'ios' || h.platform === 'android'));
  assert.ok(report.integration.filter((h) => h.line).length >= 8, 'hints carry file:line when matched');
  // Hints are not findings.
  assert.ok(!report.findings.some((f) => f.rule.startsWith('integration')));
  assert.equal(report.summary.integrationHints.found, report.integration.length);
});

test('missing integration hints are advisory and keep exit 0', () => {
  const { res, report } = runJson(['--platform', 'android', '--path', join(ANDROID, 'UnknownHost.java')]);
  assert.equal(res.status, 0);
  assert.ok(report.summary.findings.unknown > 0);
  assert.ok(report.integration.some((h) => h.id === 'android-gradle' && h.status === 'info'));
  assert.ok(report.integration.some((h) => h.id === 'android-configure' && h.status === 'missing'));
  assert.ok(report.summary.integrationHints.missing >= 1);
  assert.equal(report.summary.failed, false);
});

test('Demo sources scan: supported hits, no unsupported/unknown, integration found', () => {
  const { res, report } = runJson([
    '--platform', 'all',
    '--path', join(REPO_ROOT, 'ios', 'demo'),
    '--path', join(REPO_ROOT, 'android', 'demo')
  ]);
  assert.equal(res.status, 0, 'Demo scan should be clean: ' + JSON.stringify(report.summary.findings));
  assert.equal(report.summary.findings.unsupported, 0);
  assert.equal(report.summary.findings.unknown, 0);
  assert.ok(report.summary.findings.supported > 100, 'Demo should produce many supported hits');
  assert.ok(report.summary.findings.localOnly > 10, 'Demo exercises localOnly APIs');
  assert.ok(report.summary.codeFiles.ios >= 5);
  assert.ok(report.summary.codeFiles.android >= 3);
  const hintIds = new Set(report.integration.map((h) => h.id));
  assert.ok(hintIds.has('ios-podfile'));
  assert.ok(hintIds.has('android-hook-plugin'));
  assert.ok(hintIds.has('android-packages'));
  assert.ok(report.integration.every((h) => h.status === 'found'), 'Demo integration should all be found');
});

test('--path repeatable + directory recursion: scanning fixture root finds both platforms', () => {
  const { res, report } = runJson(['--platform', 'all', '--path', FIXTURES]);
  assert.equal(res.status, 2, 'fixture root includes unsupported fixtures');
  assert.ok(report.summary.filesScanned >= 8, 'recursive scan should include fixture files');
  assert.ok(report.summary.findings.supported > 0);
  assert.ok(report.summary.findings.unsupported > 0);
  assert.ok(report.findings.some((f) => f.platform === 'ios'));
  assert.ok(report.findings.some((f) => f.platform === 'android'));

  const single = runJson(['--platform', 'ios', '--path', join(IOS, 'supported.swift')]);
  assert.equal(single.res.status, 0);
  assert.equal(single.report.summary.filesScanned, 1);
});

test('usage errors exit 1: missing path, unknown flag, bad platform, help exits 0', () => {
  const missing = runCli(['--path', join(FIXTURES, 'does-not-exist')]);
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /路径不存在/);

  const unknownFlag = runCli(['--bogus']);
  assert.equal(unknownFlag.status, 1);
  assert.match(unknownFlag.stderr, /未知参数/);

  const badPlatform = runCli(['--platform', 'windows']);
  assert.equal(badPlatform.status, 1);
  assert.match(badPlatform.stderr, /无效 --platform/);

  const help = runCli(['--help']);
  assert.equal(help.status, 0);
  assert.match(help.stdout, /--platform/);
  assert.match(help.stdout, /--fail-on/);
});
