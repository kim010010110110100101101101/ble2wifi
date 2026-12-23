// Tests for root CLI i18n: default English, --lang/BLE2WIFI_LANG switching, error paths and catalog coverage.
// Run: npm run test:tools (test-locale.mjs defaults the test process to zh-CN; subprocess tests clear it explicitly).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import * as i18n from './i18n.mjs';
import { enMessages, enMessageCount } from './i18n-messages.mjs';

const TEST_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = dirname(TEST_DIR);
const CLI = {
  preflight: join(TEST_DIR, 'real-device-preflight.mjs'),
  sdk: join(TEST_DIR, 'sdk-selfcheck.mjs'),
  check: join(TEST_DIR, 'check.mjs'),
};
const FIXTURES = join(TEST_DIR, 'fixtures', 'sdk-selfcheck');
const CJK = /[\u3000-\u303f\u3400-\u9fff\uff00-\uffef]/;
const hasCjk = (value) => CJK.test(String(value));

function cleanEnv(extra = {}) {
  const env = { ...process.env };
  delete env.BLE2WIFI_LANG;
  Object.assign(env, extra);
  return env;
}

function runNode(args, { env = {}, timeout = 120000 } = {}) {
  return spawnSync(process.execPath, args, { cwd: REPO_ROOT, encoding: 'utf8', env: cleanEnv(env), timeout, maxBuffer: 32 * 1024 * 1024 });
}

function runCli(name, args, options = {}) {
  return runNode([CLI[name], ...args], options);
}

test('i18n module: English default, env/--lang switching, translation and error helpers', () => {
  const savedEnv = process.env.BLE2WIFI_LANG;
  try {
    delete process.env.BLE2WIFI_LANG;
    i18n.setLanguage(undefined);
    assert.equal(i18n.getLanguage(), 'en');
    assert.equal(i18n.translate('预检执行异常: '), 'Preflight execution error: ');
    assert.equal(i18n.translate('unknown option'), 'unknown option');
    assert.equal(i18n.translate('预检执行异常: ', 'zh-CN'), '预检执行异常: ');
    assert.equal(i18n.translate('路径不存在: /tmp/x', 'en'), 'Path does not exist: /tmp/x');

    process.env.BLE2WIFI_LANG = 'zh-CN';
    assert.equal(i18n.getLanguage(), 'zh-CN');
    assert.equal(i18n.translate('路径不存在: /tmp/x'), '路径不存在: /tmp/x');
    assert.equal(i18n.setLanguage('en'), 'en');
    assert.equal(i18n.getLanguage(), 'en');
    assert.equal(i18n.translate('路径不存在: /tmp/x'), 'Path does not exist: /tmp/x');
    i18n.setLanguage(undefined);
    assert.equal(i18n.getLanguage(), 'zh-CN');

    assert.equal(i18n.normalizeLanguage('zh'), 'zh-CN');
    assert.equal(i18n.normalizeLanguage('zh-CN'), 'zh-CN');
    assert.equal(i18n.normalizeLanguage('en-US'), 'en');
    assert.equal(i18n.normalizeLanguage(''), undefined);
    assert.throws(() => i18n.normalizeLanguage('fr'), /Unsupported language: fr/);
    assert.equal(i18n.languageFromArgs(['--json', '--lang', 'zh-CN', '--path', 'x']), 'zh-CN');
    assert.equal(i18n.languageFromArgs(['--lang=en']), 'en');
    assert.throws(() => i18n.languageFromArgs(['--lang']), /--lang requires a value/);
    assert.throws(() => i18n.languageFromArgs(['--lang', 'bogus']), /Unsupported language: bogus/);

    const error = Object.assign(new Error('路径不存在: /tmp/x'), { code: 'ENOENT', gattStatus: 5 });
    const translated = i18n.translateError(error, 'en');
    assert.notEqual(translated, error);
    assert.equal(translated.message, 'Path does not exist: /tmp/x');
    assert.equal(translated.code, 'ENOENT');
    assert.equal(translated.gattStatus, 5);
    assert.equal(i18n.translateError('路径不存在: /tmp/x', 'en'), 'Path does not exist: /tmp/x');

    const localized = i18n.localizeValue({ status: 'blocked', count: 3, nested: ['未知错误', { title: 'Node.js 版本' }] }, 'en');
    assert.deepEqual(localized, { status: 'blocked', count: 3, nested: ['unknown error', { title: 'Node.js version' }] });
    assert.deepEqual(i18n.localizeValue({ title: 'Node.js 版本' }, 'zh-CN'), { title: 'Node.js 版本' });
  } finally {
    if (savedEnv === undefined) delete process.env.BLE2WIFI_LANG; else process.env.BLE2WIFI_LANG = savedEnv;
    i18n.setLanguage(undefined);
  }
});

test('catalog: 400+ Chinese source phrases, every English value is CJK-free', () => {
  assert.ok(enMessageCount >= 400, 'expected a broad catalog, got ' + enMessageCount);
  assert.equal(Object.keys(enMessages).length, enMessageCount);
  for (const [source, target] of Object.entries(enMessages)) {
    assert.ok(source.length > 0, 'empty catalog key');
    assert.equal(typeof target, 'string', 'non-string translation for ' + source);
    assert.ok(hasCjk(source), 'catalog key should be Chinese source text: ' + JSON.stringify(source));
    assert.ok(!hasCjk(target), 'translation still contains CJK: ' + JSON.stringify(target));
  }
  for (const expected of ['Preflight execution error: ', 'Path does not exist: ', 'Unknown option: ', 'Simulator dependencies']) {
    assert.ok(Object.values(enMessages).includes(expected), 'missing translation: ' + expected);
  }
});

test('test-locale bootstrap: defaults to zh-CN only when BLE2WIFI_LANG is unset', () => {
  const script = ['--import', './scripts/test-locale.mjs', '--input-type=module', '-e', "console.log(process.env.BLE2WIFI_LANG ?? '')"];
  const unset = runNode(script);
  assert.equal(unset.status, 0, unset.stderr);
  assert.equal(unset.stdout.trim(), 'zh-CN');
  const empty = runNode(script, { env: { BLE2WIFI_LANG: '' } });
  assert.equal(empty.stdout.trim(), 'zh-CN');
  const explicit = runNode(script, { env: { BLE2WIFI_LANG: 'en' } });
  assert.equal(explicit.stdout.trim(), 'en');
});

test('real-device-preflight: default English help/JSON, zh-CN and env switching', () => {
  const help = runCli('preflight', ['--help']);
  assert.equal(help.status, 0, help.stderr);
  assert.match(help.stdout, /^Usage: node scripts\/real-device-preflight\.mjs \[options\]/);
  assert.match(help.stdout, /--lang <en\|zh-CN>/);
  assert.ok(!hasCjk(help.stdout), 'default help must be English');
  assert.equal(help.stderr, '');

  const en = runCli('preflight', ['--json']);
  assert.equal(en.status, 0, en.stderr);
  assert.equal(en.stderr, '');
  const enReport = JSON.parse(en.stdout);
  assert.equal(enReport.schemaVersion, 1);
  assert.ok(['ready', 'blocked'].includes(enReport.summary.status));
  assert.equal(enReport.options.target, 'all');
  assert.equal(enReport.checks.find((c) => c.id === 'node-version').title, 'Node.js version');
  assert.ok(enReport.checks.every((c) => !hasCjk(c.title)), 'check titles should be English');
  assert.ok(enReport.artifacts.every((a) => !hasCjk(a.label)), 'artifact labels should be English');
  assert.ok(enReport.artifacts.some((a) => a.label === 'Simulator dependencies'));
  assert.ok(enReport.nextSteps.length > 0);
  assert.ok(enReport.nextSteps.every((step) => !hasCjk(step)), 'next steps should be English: ' + enReport.nextSteps.join(' | '));
  assert.ok(enReport.nextSteps.some((step) => step.includes('docs/real-device-acceptance.md')));
  assert.ok(enReport.tools.every((t) => !hasCjk(t.note)), 'tool notes should be English');
  assert.equal(enReport.artifacts.find((a) => a.id === 'sim-deps').label, 'Simulator dependencies');

  const enEnv = runCli('preflight', ['--help'], { env: { BLE2WIFI_LANG: 'zh-CN' } });
  assert.match(enEnv.stdout, /^用法: node scripts\/real-device-preflight\.mjs \[选项\]/);
  const override = runCli('preflight', ['--help', '--lang', 'en'], { env: { BLE2WIFI_LANG: 'zh-CN' } });
  assert.match(override.stdout, /^Usage: node scripts\/real-device-preflight\.mjs \[options\]/);
  assert.ok(!hasCjk(override.stdout));
  const zhFlag = runCli('preflight', ['--lang', 'zh-CN', '--help']);
  assert.match(zhFlag.stdout, /^用法: /);
  assert.match(zhFlag.stdout, /--lang <en\|zh-CN>/);

  const zh = runCli('preflight', ['--json'], { env: { BLE2WIFI_LANG: 'zh-CN' } });
  assert.equal(zh.status, 0, zh.stderr);
  const zhReport = JSON.parse(zh.stdout);
  assert.equal(zhReport.checks.find((c) => c.id === 'node-version').title, 'Node.js 版本');
  assert.equal(zhReport.artifacts.find((a) => a.id === 'sim-deps').label, 'Simulator 依赖');
  assert.ok(zhReport.nextSteps.some((step) => hasCjk(step)), 'zh JSON next steps should stay Chinese');
  assert.deepEqual(zhReport.checks.map((c) => c.id), enReport.checks.map((c) => c.id), 'machine fields/order must stay stable');
  assert.deepEqual(zhReport.artifacts.map((a) => a.id), enReport.artifacts.map((a) => a.id));
  assert.equal(zhReport.summary.status, enReport.summary.status);
  assert.equal(zhReport.schemaVersion, enReport.schemaVersion);
});

test('sdk-selfcheck: default English help/report/JSON, zh-CN switch keeps source phrases', () => {
  const help = runCli('sdk', ['--help']);
  assert.equal(help.status, 0, help.stderr);
  assert.match(help.stdout, /^Usage: node scripts\/sdk-selfcheck\.mjs \[options\]/);
  assert.ok(!hasCjk(help.stdout), 'default help must be English');
  assert.equal(help.stderr, '');

  const scan = runCli('sdk', ['--platform', 'all', '--path', FIXTURES, '--json']);
  assert.equal(scan.status, 2, scan.stderr);
  assert.ok(!hasCjk(scan.stdout), 'English JSON report must not contain Chinese');
  const report = JSON.parse(scan.stdout);
  assert.equal(report.schema, 'ble2wifi-sdk-selfcheck/v1');
  assert.ok(report.findings.length > 0);
  assert.ok(report.findings.every((f) => !hasCjk(f.advice) && !hasCjk(f.label)));
  assert.ok(report.findings.some((f) => f.advice.startsWith('Unsupported:')));
  assert.ok(report.findings.some((f) => f.advice.startsWith('Mapped')));
  assert.ok(report.warnings.every((w) => !hasCjk(w)));

  const text = runCli('sdk', ['--platform', 'all', '--path', FIXTURES]);
  assert.equal(text.status, 2, text.stderr);
  assert.ok(!hasCjk(text.stdout), 'English text report must not contain Chinese');
  assert.match(text.stdout, /Scanned: \d+ source files/);
  assert.match(text.stdout, /Results: supported /);

  const integrationEn = runCli('sdk', ['--platform', 'all', '--path', join(FIXTURES, 'integration'), '--json']);
  assert.equal(integrationEn.status, 0, integrationEn.stderr);
  const enIntegration = JSON.parse(integrationEn.stdout);
  assert.equal(enIntegration.integration.find((h) => h.id === 'ios-podfile').message, 'Podfile already declares the BLE2WiFi pod');
  assert.ok(!hasCjk(integrationEn.stdout));

  const integrationZh = runCli('sdk', ['--platform', 'all', '--path', join(FIXTURES, 'integration'), '--json', '--lang', 'zh-CN']);
  assert.equal(integrationZh.status, 0, integrationZh.stderr);
  const zhIntegration = JSON.parse(integrationZh.stdout);
  assert.equal(zhIntegration.integration.find((h) => h.id === 'ios-podfile').message, 'Podfile 已声明 BLE2WiFi pod');
  assert.ok(zhIntegration.findings.some((f) => hasCjk(f.advice)), 'zh JSON advice should stay Chinese');
  assert.deepEqual(zhIntegration.findings.map((f) => f.rule), enIntegration.findings.map((f) => f.rule));

  const envZh = runCli('sdk', ['--platform', 'ios', '--path', join(FIXTURES, 'ios', 'unsupported.swift')], { env: { BLE2WIFI_LANG: 'zh-CN' } });
  assert.equal(envZh.status, 2);
  assert.match(envZh.stdout, /路径: /);
  assert.match(envZh.stdout, /结果: supported /);
  const envZhHelp = runCli('sdk', ['--help'], { env: { BLE2WIFI_LANG: 'zh-CN' } });
  assert.match(envZhHelp.stdout, /^用法: node scripts\/sdk-selfcheck\.mjs \[选项\]/);
  const overrideHelp = runCli('sdk', ['--help', '--lang', 'en'], { env: { BLE2WIFI_LANG: 'zh-CN' } });
  assert.match(overrideHelp.stdout, /^Usage: node scripts\/sdk-selfcheck\.mjs \[options\]/);
  assert.ok(!hasCjk(overrideHelp.stdout));
});

test('check.mjs: default English output passes, zh-CN env/--lang produce original Chinese output', () => {
  const help = runCli('check', ['--help']);
  assert.equal(help.status, 0, help.stderr);
  assert.match(help.stdout, /^Usage: node scripts\/check\.mjs/);
  assert.ok(!hasCjk(help.stdout));

  const en = runCli('check', []);
  assert.equal(en.status, 0, en.stderr);
  assert.equal(en.stderr, '');
  assert.ok(!hasCjk(en.stdout), 'default check output must be English: ' + en.stdout);
  assert.match(en.stdout, /check passed: \d+ JS files have valid syntax; electron\/simulator ESLint passed/);
  assert.match(en.stdout, /ESLint passed/);
  assert.match(en.stdout, /Skipping node --test/);

  const zh = runCli('check', [], { env: { BLE2WIFI_LANG: 'zh-CN' } });
  assert.equal(zh.status, 0, zh.stderr);
  assert.match(zh.stdout, /check 通过: \d+ 个 JS 文件语法正常，electron\/simulator ESLint 通过/);
  assert.match(zh.stdout, /ESLint 通过/);
  assert.match(zh.stdout, /跳过 node --test/);

  const zhFlag = runCli('check', ['--help', '--lang', 'zh-CN']);
  assert.equal(zhFlag.status, 0, zhFlag.stderr);
  assert.match(zhFlag.stdout, /^用法: node scripts\/check\.mjs/);
  assert.ok(hasCjk(zhFlag.stdout));
  const enOverride = runCli('check', ['--help', '--lang', 'en'], { env: { BLE2WIFI_LANG: 'zh-CN' } });
  assert.match(enOverride.stdout, /^Usage: /);
  assert.ok(!hasCjk(enOverride.stdout));

  const unknown = runCli('check', ['--bogus']);
  assert.equal(unknown.status, 2);
  assert.match(unknown.stderr, /Unknown argument: --bogus/);
  assert.ok(!hasCjk(unknown.stderr));
  const unknownZh = runCli('check', ['--bogus'], { env: { BLE2WIFI_LANG: 'zh-CN' } });
  assert.equal(unknownZh.status, 2);
  assert.match(unknownZh.stderr, /未知参数: --bogus/);
});

test('invalid --lang / BLE2WIFI_LANG errors are clear and exit with usage codes', () => {
  const cases = [
    { name: 'preflight', code: 2 },
    { name: 'sdk', code: 1 },
    { name: 'check', code: 2 },
  ];
  for (const { name, code } of cases) {
    const badArg = runCli(name, ['--lang', 'fr']);
    assert.equal(badArg.status, code, name + ' bad --lang exit code');
    assert.match(badArg.stderr, /Unsupported language: fr \(expected en or zh-CN\)/);
    assert.equal(badArg.stdout, '', name + ' invalid --lang should not write stdout');
    assert.ok(!hasCjk(badArg.stderr), name + ' invalid --lang error should be English');

    const badEq = runCli(name, ['--lang=fr']);
    assert.equal(badEq.status, code);
    assert.match(badEq.stderr, /Unsupported language: fr/);

    const missing = runCli(name, ['--lang']);
    assert.equal(missing.status, code);
    assert.match(missing.stderr, /--lang requires a value/);

    const badEnv = runCli(name, ['--help'], { env: { BLE2WIFI_LANG: 'fr' } });
    assert.equal(badEnv.status, code, name + ' bad env exit code');
    assert.match(badEnv.stderr, /Unsupported language: fr/);
    assert.equal(badEnv.stdout, '');
  }
});

test('examples/hooks-pack/checksum-pack.mjs ships English sample data', async () => {
  const { default: pack } = await import('../examples/hooks-pack/checksum-pack.mjs');
  assert.equal(pack.id, 'custom.checksum-demo');
  assert.ok(!hasCjk(pack.name));
  assert.ok(!hasCjk(pack.description));
  assert.ok(!hasCjk(pack.profile.name));
  assert.ok(!hasCjk(pack.profile.description));
  assert.match(pack.name, /Checksum/i);
});
