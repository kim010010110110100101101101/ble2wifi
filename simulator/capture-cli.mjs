#!/usr/bin/env node
// CLI for ble2wifi-capture/v1: import a capture as a DeviceProfile draft, or replay it.
// Usage: node simulator/capture-cli.mjs import|replay --capture <file.json> ...
import { realpathSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { captureToProfile, replayCapture, validateCapture } from './capture.mjs';
import { compileDevice } from './device.mjs';
import { startSimulator } from './server.mjs';
import { shortUuid } from './uuid.mjs';
import { formatMessage, getLanguage, languageFromArgs, plural, resolveLanguage, translate } from './i18n.mjs';

export const EXIT_OK = 0;
export const EXIT_FAILURE = 1;
export const EXIT_USAGE = 2;

export const USAGE = [
  '用法:',
  '  node simulator/capture-cli.mjs import --capture <file.json> --out <file.json> [--id <id>] [--name <name>]',
  '  node simulator/capture-cli.mjs replay --capture <file.json> --profile <profile.json> [--verbose]',
  '  node simulator/capture-cli.mjs replay --capture <file.json> --url <ws://host:port/ble> [--token <token>] [--verbose]',
  '',
  '命令:',
  '  import  将 ble2wifi-capture/v1 抓包转为 DeviceProfile v3 草稿（JSON）',
  '  replay  回放抓包：--profile 在进程内启动随机端口模拟器；--url 连接已在运行的模拟器',
  '',
  '选项:',
  '  --capture <file>   抓包 JSON 文件（必填）',
  '  --out <file>       import：输出的 DeviceProfile JSON 文件（必填）',
  '  --id <id>          import：覆盖生成的 profile id',
  '  --name <name>      import：覆盖生成的 profile name',
  '  --profile <file>   replay：DeviceProfile v3 JSON，进程内启动模拟器',
  '  --url <url>        replay：已在运行的 WS endpoint（与 --profile 二选一）',
  '  --token <token>    replay：--url 模式下的 Bearer token',
  '  --timeout <ms>     replay：每次等 result/事件的超时，默认 5000',
  '  --verbose          replay：逐步骤打印回放明细',
  '  --help, -h         显示本帮助',
  '  --lang <lang>     输出语言：en 或 zh-CN（默认 en；也可用 BLE2WIFI_LANG）',
  '',
  '退出码: 0 成功；1 导入/回放失败；2 参数错误',
  '',
].join('\n');

const VALUE_FLAGS = {
  '--capture': 'capture', '--out': 'out', '--id': 'id', '--name': 'name',
  '--profile': 'profile', '--url': 'url', '--token': 'token', '--timeout': 'timeoutRaw',
};

export function parseArgs(argv) {
  languageFromArgs(argv);
  const options = {
    command: undefined, capture: undefined, out: undefined, id: undefined, name: undefined,
    profile: undefined, url: undefined, token: undefined, timeoutMs: 5000, timeoutRaw: undefined,
    verbose: false, help: false,
  };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--help' || arg === '-h') { options.help = true; continue; }
    if (arg === '--verbose') { options.verbose = true; continue; }
    if (arg === '--lang') { index += 1; continue; }
    if (arg.startsWith('--lang=')) continue;
    if (arg.startsWith('--')) {
      const equals = arg.indexOf('=');
      const flag = equals === -1 ? arg : arg.slice(0, equals);
      if (!Object.hasOwn(VALUE_FLAGS, flag)) throw new Error('未知选项：' + flag);
      let value = equals === -1 ? undefined : arg.slice(equals + 1);
      if (value === undefined) {
        index += 1;
        if (index >= argv.length) throw new Error(flag + ' 缺少参数值');
        value = argv[index];
      }
      options[VALUE_FLAGS[flag]] = value;
      continue;
    }
    if (arg.startsWith('-') && arg !== '-') throw new Error('未知选项：' + arg);
    if (options.command === undefined) { options.command = arg; continue; }
    throw new Error('多余的参数：' + arg);
  }
  if (options.help) return options;
  if (options.command === undefined) throw new Error('缺少子命令：import 或 replay');
  if (options.command !== 'import' && options.command !== 'replay') throw new Error('未知子命令：' + options.command + '（支持：import、replay）');
  for (const key of ['capture', 'out', 'profile', 'url', 'token', 'id', 'name']) {
    if (options[key] !== undefined && !options[key].trim()) throw new Error('--' + key + ' 不能为空');
  }
  if (options.capture === undefined) throw new Error('缺少 --capture <file.json>');
  if (options.timeoutRaw !== undefined) {
    if (!/^[0-9]+$/.test(options.timeoutRaw)) throw new Error('--timeout 必须为正整数（毫秒）');
    options.timeoutMs = Number(options.timeoutRaw);
  }
  if (!Number.isInteger(options.timeoutMs) || options.timeoutMs < 1 || options.timeoutMs > 600000) {
    throw new Error('--timeout 必须为 1–600000 的整数（毫秒）');
  }
  if (options.command === 'import') {
    if (options.out === undefined) throw new Error('import 缺少 --out <file.json>');
    if (options.profile !== undefined || options.url !== undefined || options.token !== undefined) {
      throw new Error('import 不支持 --profile、--url、--token');
    }
  } else {
    if (options.out !== undefined) throw new Error('replay 不支持 --out');
    if (options.id !== undefined || options.name !== undefined) throw new Error('replay 不支持 --id、--name');
    if (options.profile !== undefined && options.url !== undefined) throw new Error('replay 的 --profile 与 --url 只能二选一');
    if (options.profile === undefined && options.url === undefined) throw new Error('replay 需要 --profile <file.json> 或 --url <ws://...>');
    if (options.token !== undefined && options.profile !== undefined) throw new Error('--token 只能与 --url 一起使用');
    if (options.url !== undefined) {
      let text = options.url.trim();
      if (!/^[a-z][a-z0-9+.-]*:/i.test(text)) text = 'ws://' + text;
      let parsed;
      try { parsed = new URL(text); } catch { throw new Error('--url 不是合法 URL：' + options.url); }
      if (parsed.protocol !== 'ws:' && parsed.protocol !== 'wss:') throw new Error('--url 必须以 ws:// 或 wss:// 开头：' + options.url);
      options.url = parsed.toString();
    }
  }
  delete options.timeoutRaw;
  return options;
}

async function readJsonFile(file, label) {
  const absolute = resolve(file);
  let text;
  try { text = await readFile(absolute, 'utf8'); }
  catch (error) { throw new Error('无法读取' + label + ' ' + file + '：' + error.message); }
  const clean = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  try { return JSON.parse(clean); }
  catch (error) { throw new Error(label + ' ' + file + ' 不是有效 JSON：' + error.message); }
}

function profileStats(profile) {
  let services = 0;
  let characteristics = 0;
  let descriptors = 0;
  const values = [];
  for (const service of profile.gatt.services) {
    services += 1;
    for (const characteristic of service.characteristics) {
      characteristics += 1;
      descriptors += (characteristic.descriptors ?? []).length;
      if (characteristic.value) {
        values.push(shortUuid(service.uuid) + '/' + shortUuid(characteristic.uuid) + '=' + characteristic.value);
      }
    }
  }
  return { services, characteristics, descriptors, values };
}

async function runImport(options) {
  const capture = await readJsonFile(options.capture, '抓包文件');
  const normalized = validateCapture(capture);
  const profile = captureToProfile(normalized, {
    ...(options.id !== undefined ? { id: options.id } : {}),
    ...(options.name !== undefined ? { name: options.name } : {}),
  });
  const absoluteOut = resolve(options.out);
  try { await writeFile(absoluteOut, JSON.stringify(profile, null, 2) + '\n', 'utf8'); }
  catch (error) { throw new Error('无法写入 DeviceProfile ' + options.out + '：' + error.message); }
  const stats = profileStats(profile);
  console.log(formatMessage('OK: 已写入 {path}', { path: absoluteOut }));
  console.log(getLanguage() === 'zh-CN'
    ? formatMessage('  抓包: {name}（{steps} 步）', { name: normalized.name, steps: normalized.steps.length })
    : '  capture: ' + normalized.name + ' (' + plural(normalized.steps.length, 'step') + ')');
  console.log('  profile: ' + profile.id + ' — ' + profile.name);
  console.log(getLanguage() === 'zh-CN'
    ? formatMessage('  GATT: {services} 个服务 / {characteristics} 个特征 / {descriptors} 个 descriptor', stats)
    : '  GATT: ' + plural(stats.services, 'service') + ' / ' + plural(stats.characteristics, 'characteristic') + ' / ' + plural(stats.descriptors, 'descriptor'));
  const preview = stats.values.slice(0, 6).join('; ');
  console.log(formatMessage('  值: {values}', { values: stats.values.length ? preview + (stats.values.length > 6 ? ' …' : '') : translate('（无）') }));
  if (profile.options !== undefined) {
    console.log('  options: ' + Object.entries(profile.options).map(([key, value]) => key + '=' + value).join(' '));
  }
}

function printSteps(summary) {
  for (const step of summary.steps) {
    const resultText = translate(step.resultChecked ? 'result 已比对' : 'result 未比对');
    console.log('  [' + (step.index + 1) + '/' + summary.stepCount + '] ' + step.op + '  ' + resultText + '  events=' + step.eventsMatched + '  ' + step.elapsedMs + 'ms');
  }
  if (summary.unmatchedEvents) console.log(translate('  （未声明/未匹配的事件：' + summary.unmatchedEvents + ' 个，不视为失败）'));
}

function waitForListening(server) {
  if (server.listening) return Promise.resolve();
  return new Promise((resolveReady, rejectReady) => {
    const onError = (error) => { server.off('listening', onListening); rejectReady(error); };
    const onListening = () => { server.off('error', onError); resolveReady(); };
    server.once('error', onError);
    server.once('listening', onListening);
  });
}

function closeServer(server) {
  return new Promise((resolveClose) => {
    let settled = false;
    const done = () => { if (!settled) { settled = true; resolveClose(); } };
    const timer = setTimeout(done, 2000);
    try { server.close(() => { clearTimeout(timer); done(); }); }
    catch { clearTimeout(timer); done(); }
  });
}

async function runReplay(options) {
  const capture = await readJsonFile(options.capture, '抓包文件');
  validateCapture(capture);
  let summary;
  if (options.profile !== undefined) {
    const profile = await readJsonFile(options.profile, 'DeviceProfile');
    let device;
    try { device = compileDevice(profile); }
    catch (error) { throw new Error('DeviceProfile ' + options.profile + ' 校验失败：' + error.message); }
    const server = startSimulator({ host: '127.0.0.1', port: 0, device });
    try {
      try { await waitForListening(server); }
      catch (error) { throw new Error('启动进程内模拟器失败：' + error.message); }
      const address = server.address();
      const url = 'ws://127.0.0.1:' + address.port + '/ble';
      summary = await replayCapture({ capture, url, timeoutMs: options.timeoutMs });
    } finally {
      await closeServer(server);
    }
  } else {
    summary = await replayCapture({
      capture, url: options.url, timeoutMs: options.timeoutMs,
      ...(options.token !== undefined ? { token: options.token } : {}),
    });
  }
  if (options.verbose) printSteps(summary);
  console.log(getLanguage() === 'zh-CN'
    ? formatMessage('PASS: 回放通过 — {name}（{steps} 步，{resultChecks} 个 result 检查，{events} 个事件，{elapsedMs}ms）', {
      name: summary.name, steps: summary.stepCount, resultChecks: summary.resultChecks,
      events: summary.eventChecks, elapsedMs: summary.elapsedMs,
    })
    : 'PASS: replay passed — ' + summary.name + ' (' + plural(summary.stepCount, 'step') + ', ' +
      plural(summary.resultChecks, 'result check') + ', ' + plural(summary.eventChecks, 'event') + ', ' + summary.elapsedMs + 'ms)');
  return summary;
}

export async function main(argv = process.argv.slice(2)) {
  try { resolveLanguage(argv); }
  catch (error) {
    console.error(error.message);
    console.error('');
    console.error(translate(USAGE));
    process.exitCode = EXIT_USAGE;
    return EXIT_USAGE;
  }
  let options;
  try { options = parseArgs(argv); }
  catch (error) {
    console.error(translate(error.message));
    console.error('');
    console.error(translate(USAGE));
    process.exitCode = EXIT_USAGE;
    return EXIT_USAGE;
  }
  if (options.help) { console.log(translate(USAGE)); return EXIT_OK; }
  try {
    if (options.command === 'import') await runImport(options);
    else await runReplay(options);
    return EXIT_OK;
  } catch (error) {
    console.error(translate('FAIL: ' + (error?.message ?? String(error))));
    process.exitCode = EXIT_FAILURE;
    return EXIT_FAILURE;
  }
}

// Resolve symlinks (npm's node_modules/.bin/ble2wifi-capture) before comparing the entry URL.
if (process.argv[1]) {
  let entryUrl = null;
  try { entryUrl = pathToFileURL(realpathSync(process.argv[1])).href; } catch { /* ignore missing entry */ }
  if (entryUrl === import.meta.url) {
    main().catch((error) => { console.error(translate(error?.stack ?? String(error))); process.exitCode = EXIT_FAILURE; });
  }
}
