// Locale tests for the simulator runtime: English default, --lang/BLE2WIFI_LANG switching,
// catalog coverage, and translated CLI/server output boundaries.
// The legacy suite runs under BLE2WIFI_LANG=zh-CN (see test-locale.mjs); this file spawns child
// processes with BLE2WIFI_LANG removed and also exercises setLanguage() explicitly.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import net from 'node:net';
import { parse } from 'acorn';
import { WebSocket } from 'ws';
import { enMessages, enPatterns } from './i18n-messages.mjs';
import {
  formatMessage, getLanguage, languageFromArgs, normalizeLanguage, resolveLanguage,
  setLanguage, translate, translateError,
} from './i18n.mjs';
import { startSimulator } from './server.mjs';
import { compileDevice } from './device.mjs';

const simulatorDir = fileURLToPath(new URL('.', import.meta.url));
const root = resolve(simulatorDir, '..');
const exampleProfile = join(root, 'examples/custom-device/device-profile.json');
const exampleCapture = join(root, 'examples/custom-device/capture.json');
const serveProfileCli = join(simulatorDir, 'serve-profile.mjs');
const captureCli = join(simulatorDir, 'capture-cli.mjs');
const CJK_TEXT = /[\u3000-\u303f\u3400-\u9fff\uff00-\uffef]/;

function cleanEnv(language) {
  const env = { ...process.env };
  if (language === undefined) delete env.BLE2WIFI_LANG;
  else env.BLE2WIFI_LANG = language;
  return env;
}

function runCli(script, args, { lang, timeout = 20000 } = {}) {
  return new Promise((resolveRun, rejectRun) => {
    const child = spawn(process.execPath, [script, ...args], { cwd: root, env: cleanEnv(lang), stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => { stdout += chunk; });
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    const timer = setTimeout(() => { child.kill('SIGKILL'); rejectRun(new Error('CLI timeout: ' + script + ' ' + args.join(' '))); }, timeout);
    child.once('exit', (code) => { clearTimeout(timer); resolveRun({ code, stdout, stderr }); });
  });
}

function assertNoCjk(text, label = 'output') {
  const match = CJK_TEXT.exec(text);
  assert.equal(match, null, label + ' contains untranslated CJK text: ' + JSON.stringify(text.slice(Math.max(0, (match?.index ?? 0) - 60), (match?.index ?? 0) + 80)));
}

async function tempDir(t) {
  const dir = await mkdtemp(join(tmpdir(), 'ble2wifi-i18n-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

// ---------------------------------------------------------------------------
// Language primitives
// ---------------------------------------------------------------------------

test('normalizeLanguage accepts en/zh-CN aliases and rejects unknown values', () => {
  assert.equal(normalizeLanguage('en'), 'en');
  assert.equal(normalizeLanguage('en-US'), 'en');
  assert.equal(normalizeLanguage('zh'), 'zh-CN');
  assert.equal(normalizeLanguage('zh-CN'), 'zh-CN');
  assert.equal(normalizeLanguage('zh-hans'), 'zh-CN');
  assert.equal(normalizeLanguage(undefined), undefined);
  assert.equal(normalizeLanguage(''), undefined);
  assert.throws(() => normalizeLanguage('fr'), /Unsupported language: fr \(expected en or zh-CN\)/);
});

test('language defaults to English, BLE2WIFI_LANG selects zh-CN and setLanguage overrides it', () => {
  const previousEnv = process.env.BLE2WIFI_LANG;
  try {
    delete process.env.BLE2WIFI_LANG;
    setLanguage(undefined);
    assert.equal(getLanguage(), 'en');
    process.env.BLE2WIFI_LANG = 'zh-CN';
    assert.equal(getLanguage(), 'zh-CN');
    setLanguage('en');
    assert.equal(getLanguage(), 'en');
    setLanguage(undefined);
    assert.equal(getLanguage(), 'zh-CN');
    process.env.BLE2WIFI_LANG = 'fr';
    assert.throws(() => getLanguage(), /Unsupported language: fr/);
  } finally {
    if (previousEnv === undefined) delete process.env.BLE2WIFI_LANG;
    else process.env.BLE2WIFI_LANG = previousEnv;
    setLanguage(undefined);
  }
});

test('--lang overrides BLE2WIFI_LANG and invalid language values throw clear errors', () => {
  setLanguage(undefined);
  try {
    assert.equal(resolveLanguage([], { BLE2WIFI_LANG: undefined }), 'en');
    assert.equal(resolveLanguage([], { BLE2WIFI_LANG: 'zh-CN' }), 'zh-CN');
    assert.equal(resolveLanguage(['--lang', 'en'], { BLE2WIFI_LANG: 'zh-CN' }), 'en');
    assert.equal(resolveLanguage(['--lang=zh'], {}), 'zh-CN');
    assert.equal(languageFromArgs(['--profile', 'a.json']), undefined);
    assert.throws(() => languageFromArgs(['--lang', 'fr']), /Unsupported language: fr/);
    assert.throws(() => languageFromArgs(['--lang']), /--lang requires a value/);
    assert.throws(() => resolveLanguage([], { BLE2WIFI_LANG: 'fr' }), /Invalid BLE2WIFI_LANG value: fr/);
    // A failed resolution still falls back to a usable language for error output.
    assert.equal(getLanguage(), 'en');
  } finally {
    setLanguage(undefined);
  }
});

test('translate covers exact phrases, fragments, templates and leaves English/empty text alone', () => {
  assert.equal(translate('用法:', 'en'), 'Usage:');
  assert.equal(translate('用法:', 'zh-CN'), '用法:');
  assert.equal(translate('already English', 'en'), 'already English');
  assert.equal(translate('', 'en'), '');
  assert.equal(translate('Profile x 校验失败: y 必须为对象', 'en'), 'Profile x validation failed: y must be an object');
  assert.equal(translate('behavior.rules[0].name 必须为 1–64 个字符', 'en'), 'behavior.rules[0].name must be 1–64 characters');
  assert.equal(translate('第 5 步（read）等待 result 超时（5000ms）', 'en'), 'step 5 (read) timed out waiting for result (5000ms)');
  assert.equal(translate('规则「bad set」：状态缺少字段 missing', 'en'), 'Rule "bad set": state is missing field missing');
});

test('formatMessage translates the template first and leaves user data untouched', () => {
  setLanguage('en');
  try {
    const out = formatMessage('{id} — {name}（{services} 个服务 / {characteristics} 个特征）', {
      id: 'custom.demo', name: '我的设备（测试）', services: 1, characteristics: 3,
    });
    assert.equal(out, 'custom.demo — 我的设备（测试） (1 services / 3 characteristics)');
    assert.ok(out.includes('我的设备（测试）'));
  } finally {
    setLanguage(undefined);
  }
});

test('translateError translates the message and preserves error metadata', () => {
  const error = new Error('behavior.rules[0].name 必须为 1–64 个字符');
  error.code = 'E_RULE';
  error.gattStatus = 13;
  const translated = translateError(error, 'en');
  assert.equal(translated.message, 'behavior.rules[0].name must be 1–64 characters');
  assert.equal(translated.code, 'E_RULE');
  assert.equal(translated.gattStatus, 13);
});

// ---------------------------------------------------------------------------
// Catalog coverage
// ---------------------------------------------------------------------------

test('the catalog covers every Chinese runtime literal in simulator sources', async () => {
  const files = [];
  const walkDir = async (dir) => {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      if (entry.name === 'node_modules') continue;
      const full = join(dir, entry.name);
      if (entry.isDirectory()) await walkDir(full);
      else if (entry.name.endsWith('.mjs') && !entry.name.endsWith('.test.mjs') &&
        entry.name !== 'i18n.mjs' && entry.name !== 'i18n-messages.mjs' && entry.name !== 'eslint.config.mjs') files.push(full);
    }
  };
  await walkDir(simulatorDir);
  const literals = new Set();
  const collect = (node) => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) { node.forEach(collect); return; }
    if (node.type === 'Literal' && typeof node.value === 'string') literals.add(node.value);
    if (node.type === 'TemplateElement') literals.add(node.value.cooked ?? node.value.raw);
    for (const key of Object.keys(node)) {
      if (key === 'loc' || key === 'start' || key === 'end') continue;
      collect(node[key]);
    }
  };
  for (const file of files) {
    const source = await readFile(file, 'utf8');
    collect(parse(source, { ecmaVersion: 'latest', sourceType: 'module' }));
  }
  const chinese = [...literals].filter((value) => CJK_TEXT.test(value));
  assert.ok(chinese.length > 300, 'expected a meaningful number of Chinese literals in simulator sources');
  const untranslated = chinese.filter((value) => CJK_TEXT.test(translate(value, 'en')));
  assert.deepEqual(untranslated, [], 'Chinese runtime literals without an English translation');
  assert.ok(Object.keys(enMessages).length >= 600, 'English message catalog should stay populated');
  for (const [source, target] of Object.entries(enMessages)) {
    assert.equal(typeof target, 'string', 'non-string translation for ' + JSON.stringify(source));
    assert.equal(CJK_TEXT.test(target), false, 'translation still contains CJK for ' + JSON.stringify(source));
  }
});

test('every dynamic template pattern translates its sample message and keeps captured values', () => {
  assert.ok(enPatterns.length >= 60);
  for (const [chinese, english] of enPatterns) {
    const sample = chinese.replace(/\{(\d+)\}/g, () => 'SAMPLE');
    const out = translate(sample, 'en');
    assert.equal(CJK_TEXT.test(out), false, 'pattern left CJK: ' + JSON.stringify(chinese) + ' -> ' + JSON.stringify(out));
    if (chinese.includes('{0}')) assert.ok(out.includes('SAMPLE'), 'captured value lost for pattern ' + JSON.stringify(chinese));
    assert.ok(english.length > 0);
  }
});

// ---------------------------------------------------------------------------
// serve-profile CLI
// ---------------------------------------------------------------------------

test('serve-profile --help is English by default and Chinese via --lang or BLE2WIFI_LANG', async () => {
  const byDefault = await runCli(serveProfileCli, ['--help']);
  assert.equal(byDefault.code, 0, byDefault.stderr);
  assert.equal(byDefault.stderr, '');
  assert.match(byDefault.stdout, /^Usage:/m);
  assert.match(byDefault.stdout, /^Options:/m);
  assert.match(byDefault.stdout, /--lang <lang>/);
  assertNoCjk(byDefault.stdout, 'default serve-profile --help');

  const envZh = await runCli(serveProfileCli, ['--help'], { lang: 'zh-CN' });
  assert.equal(envZh.code, 0);
  assert.match(envZh.stdout, /^用法:/m);
  assert.match(envZh.stdout, /^选项:/m);
  assert.doesNotMatch(envZh.stdout, /^Usage:/m);

  const flagZh = await runCli(serveProfileCli, ['--lang', 'zh-CN', '--help']);
  assert.equal(flagZh.code, 0);
  assert.match(flagZh.stdout, /^用法:/m);

  const flagEn = await runCli(serveProfileCli, ['--lang', 'en', '--help'], { lang: 'zh-CN' });
  assert.equal(flagEn.code, 0);
  assert.match(flagEn.stdout, /^Usage:/m);
  assertNoCjk(flagEn.stdout, '--lang en overrides env');

  const aliasZh = await runCli(serveProfileCli, ['--lang=zh', '--help']);
  assert.match(aliasZh.stdout, /^用法:/m);
});

test('serve-profile --check succeeds in English and keeps Chinese in zh-CN mode', async () => {
  const result = await runCli(serveProfileCli, ['--check', '--profile', exampleProfile]);
  assert.equal(result.code, 0, result.stderr);
  assertNoCjk(result.stdout + result.stderr, '--check success');
  assert.match(result.stdout, /^OK custom\.sensor-demo — Custom Sensor \(JSON Example\) \(1 service \/ 3 characteristics\)$/m);
  assert.match(result.stdout, /Profile \/ Pack validation passed \(1\)\./);

  const zh = await runCli(serveProfileCli, ['--lang', 'zh-CN', '--check', '--profile', exampleProfile]);
  assert.equal(zh.code, 0, zh.stderr);
  assert.match(zh.stdout, /Profile \/ Pack 校验通过（1 个）。/);
  assert.match(zh.stdout, /1 个服务 \/ 3 个特征/);
});

test('serve-profile validation, compile and JSON failures are fully English by default', async (t) => {
  const dir = await tempDir(t);
  const invalid = join(dir, 'invalid.json');
  await writeFile(invalid, JSON.stringify({ schemaVersion: 3, id: 'bad', name: 'Bad' }));
  const bad = await runCli(serveProfileCli, ['--check', '--profile', invalid]);
  assert.equal(bad.code, 1);
  assertNoCjk(bad.stderr, 'invalid profile stderr');
  assert.match(bad.stderr, /validation failed: peripheral is required and must be an object/);

  const badBehavior = JSON.parse(await readFile(exampleProfile, 'utf8'));
  badBehavior.behavior.rules[0].on = 'nope';
  const compilePath = join(dir, 'bad-behavior.json');
  await writeFile(compilePath, JSON.stringify(badBehavior));
  const compileError = await runCli(serveProfileCli, ['--check', '--profile', compilePath]);
  assert.equal(compileError.code, 1);
  assertNoCjk(compileError.stderr, 'compile error stderr');
  assert.match(compileError.stderr, /behavior\.rules\[0\]\.on must be write, read, subscribe, connect or disconnect/);

  const malformed = join(dir, 'malformed.json');
  await writeFile(malformed, '{not-json');
  const broken = await runCli(serveProfileCli, ['--check', '--profile', malformed]);
  assert.equal(broken.code, 1);
  assertNoCjk(broken.stderr, 'malformed JSON stderr');
  assert.match(broken.stderr, /is not valid JSON/);

  const missing = await runCli(serveProfileCli, ['--check', '--profile', join(dir, 'does-not-exist.json')]);
  assert.equal(missing.code, 1);
  assertNoCjk(missing.stderr, 'missing profile stderr');
  assert.match(missing.stderr, /Unable to read Profile .*does-not-exist\.json/);

  const badPack = join(dir, 'bad-pack.mjs');
  await writeFile(badPack, "export default { profile: { schemaVersion: 3, id: 'bad', name: 'Bad' } };");
  const packError = await runCli(serveProfileCli, ['--check', '--pack', badPack]);
  assert.equal(packError.code, 1);
  assertNoCjk(packError.stderr, 'invalid pack stderr');
  assert.match(packError.stderr, /Pack .*bad-pack\.mjs.*validation failed/);
});

test('serve-profile argument, language and port errors are fully English by default', async () => {
  const missing = await runCli(serveProfileCli, []);
  assert.equal(missing.code, 2);
  assert.match(missing.stderr, /Provide at least one --profile <file\.json> or --pack <file\.mjs>/);
  assertNoCjk(missing.stderr, 'missing args stderr');

  const unknown = await runCli(serveProfileCli, ['--bogus']);
  assert.equal(unknown.code, 2);
  assert.match(unknown.stderr, /Unknown option: --bogus/);
  assertNoCjk(unknown.stderr, 'unknown option stderr');

  const missingValue = await runCli(serveProfileCli, ['--profile']);
  assert.equal(missingValue.code, 2);
  assert.match(missingValue.stderr, /--profile requires a value/);
  assertNoCjk(missingValue.stderr, 'missing value stderr');

  const badPort = await runCli(serveProfileCli, ['--profile', exampleProfile, '--port', 'abc']);
  assert.equal(badPort.code, 2);
  assert.match(badPort.stderr, /--port must be an integer from 0 to 65535/);

  const invalidLang = await runCli(serveProfileCli, ['--lang', 'fr', '--help']);
  assert.equal(invalidLang.code, 2);
  assert.match(invalidLang.stderr, /Unsupported language: fr \(expected en or zh-CN\)/);
  assertNoCjk(invalidLang.stderr, 'invalid --lang stderr');

  const invalidEnv = await runCli(serveProfileCli, ['--help'], { lang: 'fr' });
  assert.equal(invalidEnv.code, 2);
  assert.match(invalidEnv.stderr, /Invalid BLE2WIFI_LANG value: fr/);
  assertNoCjk(invalidEnv.stderr, 'invalid env stderr');

  const blocker = net.createServer();
  await new Promise((resolveListen) => blocker.listen(0, '127.0.0.1', resolveListen));
  try {
    const port = blocker.address().port;
    const busy = await runCli(serveProfileCli, ['--profile', exampleProfile, '--port', String(port)]);
    assert.equal(busy.code, 1);
    assert.match(busy.stderr, new RegExp('Port ' + port + ' is already in use'));
    assertNoCjk(busy.stderr, 'port in use stderr');
  } finally {
    await new Promise((resolveClose) => blocker.close(resolveClose));
  }
});

// ---------------------------------------------------------------------------
// capture CLI
// ---------------------------------------------------------------------------

test('capture-cli help, import and replay speak English by default and Chinese with --lang', async (t) => {
  const help = await runCli(captureCli, ['--help']);
  assert.equal(help.code, 0, help.stderr);
  assert.match(help.stdout, /^Usage:/m);
  assert.match(help.stdout, /^Commands:/m);
  assertNoCjk(help.stdout, 'default capture-cli --help');

  const zhHelp = await runCli(captureCli, ['--lang', 'zh-CN', '--help']);
  assert.equal(zhHelp.code, 0);
  assert.match(zhHelp.stdout, /^用法:/m);
  assert.match(zhHelp.stdout, /^命令:/m);

  const dir = await tempDir(t);
  const out = join(dir, 'draft.json');
  const imported = await runCli(captureCli, ['import', '--capture', exampleCapture, '--out', out]);
  assert.equal(imported.code, 0, imported.stderr);
  assertNoCjk(imported.stdout + imported.stderr, 'capture import output');
  assert.match(imported.stdout, /OK: wrote /);
  assert.match(imported.stdout, /capture: Custom Sensor \(8 steps\)/);
  assert.match(imported.stdout, /GATT: 1 service \/ 3 characteristics \/ 1 descriptor/);
  assert.equal(JSON.parse(await readFile(out, 'utf8')).name, 'Custom Sensor');

  const replay = await runCli(captureCli, ['replay', '--capture', exampleCapture, '--profile', exampleProfile, '--verbose']);
  assert.equal(replay.code, 0, replay.stderr);
  assertNoCjk(replay.stdout + replay.stderr, 'capture replay output');
  assert.match(replay.stdout, /result checked/);
  assert.match(replay.stdout, /PASS: replay passed — Custom Sensor \(8 steps, 8 result checks, 1 event, /);

  const badImport = await runCli(captureCli, ['import', '--capture', join(dir, 'missing.json'), '--out', out]);
  assert.equal(badImport.code, 1);
  assertNoCjk(badImport.stderr, 'capture import failure stderr');
  assert.match(badImport.stderr, /^FAIL: /m);

  const noCapture = await runCli(captureCli, ['import', '--out', out]);
  assert.equal(noCapture.code, 2);
  assert.match(noCapture.stderr, /Missing --capture <file\.json>/);
  assertNoCjk(noCapture.stderr, 'capture arg error stderr');

  const invalidLang = await runCli(captureCli, ['--lang', 'fr', '--help']);
  assert.equal(invalidLang.code, 2);
  assert.match(invalidLang.stderr, /Unsupported language: fr/);
  assertNoCjk(invalidLang.stderr, 'capture invalid --lang stderr');
});

// ---------------------------------------------------------------------------
// WebSocket server boundary
// ---------------------------------------------------------------------------

function openSocket(port) {
  return new Promise((resolveOpen, rejectOpen) => {
    const socket = new WebSocket('ws://127.0.0.1:' + port + '/ble');
    socket.once('open', () => resolveOpen(socket));
    socket.once('error', rejectOpen);
  });
}

function makeClient(socket) {
  let id = 0;
  const pending = new Map();
  const events = [];
  const waiters = [];
  socket.on('message', (data) => {
    const frame = JSON.parse(String(data));
    if (frame.kind === 'result' && pending.has(frame.id)) {
      const resolveResult = pending.get(frame.id);
      pending.delete(frame.id);
      resolveResult(frame);
      return;
    }
    if (frame.kind === 'event') {
      events.push(frame);
      for (const waiter of [...waiters]) {
        const index = events.findIndex(waiter.predicate);
        if (index === -1) continue;
        const [event] = events.splice(index, 1);
        waiters.splice(waiters.indexOf(waiter), 1);
        clearTimeout(waiter.timer);
        waiter.resolve(event);
      }
    }
  });
  const request = (op, fields = {}) => new Promise((resolveResult, rejectResult) => {
    const requestId = 'i18n-' + (++id);
    const timer = setTimeout(() => { pending.delete(requestId); rejectResult(new Error('timeout: ' + op)); }, 5000);
    pending.set(requestId, (frame) => { clearTimeout(timer); resolveResult(frame); });
    socket.send(JSON.stringify({ v: 1, kind: 'request', id: requestId, op, ...fields }));
  });
  const waitEvent = (predicate, timeoutMs = 3000) => {
    const found = events.findIndex(predicate);
    if (found !== -1) return Promise.resolve(events.splice(found, 1)[0]);
    return new Promise((resolveEvent, rejectEvent) => {
      const waiter = { predicate, resolve: resolveEvent, timer: null };
      waiter.timer = setTimeout(() => {
        waiters.splice(waiters.indexOf(waiter), 1);
        rejectEvent(new Error('timeout waiting for event'));
      }, timeoutMs);
      waiters.push(waiter);
    });
  };
  return { request, waitEvent };
}

function listenServer(options) {
  const server = startSimulator({ host: '127.0.0.1', port: 0, ...options });
  return new Promise((resolveListen, rejectListen) => {
    server.once('listening', () => resolveListen(server));
    server.once('error', rejectListen);
  });
}

test('server translates result.error and diagnostics by language without translating data', async () => {
  const profile = JSON.parse(await readFile(exampleProfile, 'utf8'));
  profile.name = '我的设备';
  profile.peripheral.name = '我的设备（测试）';
  profile.state = {};
  const activities = [];
  const server = await listenServer({ device: compileDevice(profile), onActivity: (event) => activities.push(event) });
  const port = server.address().port;
  const socket = await openSocket(port);
  const client = makeClient(socket);
  assert.equal(getLanguage(), 'zh-CN', 'test-locale should make this process Chinese');
  try {
    setLanguage('en');
    const scan = await client.request('scan.start', { scanId: 'i18n-scan', serviceUuids: ['FFE0'] });
    assert.equal(scan.ok, true);
    const scanResult = await client.waitEvent((event) => event.event === 'scan.result');
    assert.equal(scanResult.name, '我的设备（测试）', 'user data must not be translated in English mode');
    const connect = await client.request('connect', { connectionId: 'c1', deviceId: profile.peripheral.deviceId });
    assert.equal(connect.ok, true);

    const mtu = await client.request('mtu.request', { connectionId: 'c1', mtu: 22 });
    assert.equal(mtu.ok, false);
    assert.equal(mtu.error, 'requested mtu must be an integer from 23 to 517');
    assert.equal(mtu.gattStatus, 13);
    assertNoCjk(mtu.error, 'English mtu error');

    const read = await client.request('read', { connectionId: 'c1', serviceUuid: 'FFE0', characteristicUuid: 'FFE3' });
    assert.equal(read.ok, false);
    assert.match(read.error, /state is missing field temperature/);
    assertNoCjk(read.error, 'English missing-state error');

    const subscribe = await client.request('subscribe', { connectionId: 'c1', serviceUuid: 'FFE0', characteristicUuid: 'FFE1', enabled: true });
    assert.equal(subscribe.ok, true);
    await new Promise((resolveWait) => setTimeout(resolveWait, 150));
    const diagnostic = activities.find((event) => event.action === 'behavior.error' && event.frame?.stream === 'telemetry');
    assert.ok(diagnostic, 'expected a behavior.error diagnostic activity');
    assert.match(diagnostic.frame.reason, /Stream "telemetry": state is missing field sequence/);
    assertNoCjk(diagnostic.frame.reason, 'English behavior.error diagnostic');

    setLanguage('zh-CN');
    const zhMtu = await client.request('mtu.request', { connectionId: 'c1', mtu: 22 });
    assert.equal(zhMtu.ok, false);
    assert.equal(zhMtu.error, 'requested mtu 必须为 23–517 的整数');
    assert.equal(zhMtu.gattStatus, 13);
    const unsubscribe = await client.request('subscribe', { connectionId: 'c1', serviceUuid: 'FFE0', characteristicUuid: 'FFE1', enabled: false });
    assert.equal(unsubscribe.ok, true);
    const zhSubscribe = await client.request('subscribe', { connectionId: 'c1', serviceUuid: 'FFE0', characteristicUuid: 'FFE1', enabled: true });
    assert.equal(zhSubscribe.ok, true);
    await new Promise((resolveWait) => setTimeout(resolveWait, 150));
    const zhDiagnostics = activities.filter((event) => event.action === 'behavior.error' && event.frame?.stream === 'telemetry');
    assert.ok(zhDiagnostics.some((event) => /流「telemetry」/.test(event.frame.reason)));
  } finally {
    setLanguage('zh-CN');
    socket.close();
    await new Promise((resolveClose) => server.close(resolveClose));
  }
});
