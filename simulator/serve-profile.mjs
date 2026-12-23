#!/usr/bin/env node
// Headless runner for JSON DeviceProfile files and trusted Pack modules (Path A onboarding).
// Usage: node simulator/serve-profile.mjs --profile examples/custom-device/device-profile.json
//        node simulator/serve-profile.mjs --pack my-pack.mjs
import { readFile } from 'node:fs/promises';
import { realpathSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { isLoopbackHost, startSimulator } from './server.mjs';
import { compileDevice } from './device.mjs';
import { loadPackFile } from './pack-loader.mjs';
import { formatMessage, getLanguage, languageFromArgs, plural, resolveLanguage, translate } from './i18n.mjs';

const USAGE = [
  '用法:',
  '  node simulator/serve-profile.mjs --profile <file.json> [--profile <file.json> ...]',
  '  node simulator/serve-profile.mjs --pack <file.mjs> [--pack <file.mjs> ...]',
  '  node simulator/serve-profile.mjs --profile <file.json> --pack <file.mjs> [...]',
  '  node simulator/serve-profile.mjs <file.json> [<file.json> ...]',
  '',
  '选项:',
  '  --profile <file>    JSON DeviceProfile 文件；可重复以同时模拟多台设备',
  '  --pack <file>       受信任 Pack 模块（ESM 默认导出 { profile, hooks }）；可重复，可与 --profile 混用',
  '  --host <address>    监听地址（默认 127.0.0.1）',
  '  --port <number>     监听端口（默认 8765；0 表示随机端口）',
  '  --token <token>     Bearer token；监听非回环地址且未提供时自动生成并打印',
  '  --check             只校验 Profile / Pack（不会启动服务）',
  '  --help, -h          显示本帮助',
  '  --lang <lang>       输出语言：en 或 zh-CN（默认 en；也可用 BLE2WIFI_LANG）',
  '',
  '示例:',
  '  node simulator/serve-profile.mjs --profile examples/custom-device/device-profile.json',
  '  node simulator/serve-profile.mjs --check --profile examples/custom-device/device-profile.json',
  '  node simulator/serve-profile.mjs --pack my-pack.mjs --profile a.json --port 8765',
  '  node simulator/serve-profile.mjs --profile a.json --profile b.json --host 0.0.0.0 --port 8765',
  ''
].join('\n');

export function parseArgs(argv) {
  languageFromArgs(argv);
  const options = { profiles: [], packs: [], host: '127.0.0.1', port: 8765, token: undefined, check: false, help: false };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--help' || arg === '-h') { options.help = true; continue; }
    if (arg === '--check') { options.check = true; continue; }
    if (arg === '--lang') { index += 1; continue; }
    if (arg.startsWith('--lang=')) continue;
    const eq = arg.indexOf('=');
    const name = eq === -1 ? arg : arg.slice(0, eq);
    const inline = eq === -1 ? undefined : arg.slice(eq + 1);
    const value = () => {
      if (inline !== undefined) return inline;
      index += 1;
      if (index >= argv.length) throw new Error(`${name} 缺少参数值`);
      return argv[index];
    };
    if (name === '--profile') { options.profiles.push(value()); continue; }
    if (name === '--pack') { options.packs.push(value()); continue; }
    if (name === '--host') { options.host = value(); continue; }
    if (name === '--port') { options.port = value(); continue; }
    if (name === '--token') { options.token = value(); continue; }
    if (arg.startsWith('-')) throw new Error(`未知选项：${arg}`);
    options.profiles.push(arg);
  }
  if (!options.help) {
    if (!options.profiles.length && !options.packs.length) throw new Error('至少提供一个 --profile <file.json> 或 --pack <file.mjs>');
    if (typeof options.port === 'string') {
      if (!/^\d+$/.test(options.port)) throw new Error('--port 必须为 0–65535 的整数');
      options.port = Number(options.port);
    }
    if (!Number.isInteger(options.port) || options.port < 0 || options.port > 65535) throw new Error('--port 必须为 0–65535 的整数');
    if (typeof options.host !== 'string' || !options.host.trim()) throw new Error('--host 不能为空');
    if (options.token !== undefined && (typeof options.token !== 'string' || !options.token)) throw new Error('--token 不能为空');
  }
  return options;
}

async function loadProfile(file) {
  const absolute = resolve(file);
  let text;
  try { text = await readFile(absolute, 'utf8'); }
  catch (error) { throw new Error(`无法读取 Profile ${file}: ${error.message}`); }
  let profile;
  try { profile = JSON.parse(text); }
  catch (error) { throw new Error(`Profile ${file} 不是有效 JSON: ${error.message}`); }
  let compiled;
  try { compiled = compileDevice(profile); }
  catch (error) { throw new Error(`Profile ${file} 校验失败: ${error.message}`); }
  const normalized = compiled.profile ?? profile;
  return { file, profile, hooks: null, compiled, id: normalized.id, name: normalized.name,
    services: compiled.services?.length ?? 0, characteristics: compiled.characteristics?.size ?? 0,
    hookCount: 0 };
}

async function loadPack(file) {
  const pack = await loadPackFile(file);
  let compiled;
  try { compiled = compileDevice({ profile: pack.profile, hooks: pack.hooks }); }
  catch (error) { throw new Error(`Pack ${file} 校验失败: ${error.message}`); }
  return { ...pack, file, compiled, services: compiled.services?.length ?? 0,
    characteristics: compiled.characteristics?.size ?? 0,
    hookCount: pack.hooks ? Object.keys(pack.hooks).length : 0 };
}

function hookSuffix(item) {
  const count = item.hookCount ?? (item.hooks ? Object.keys(item.hooks).length : 0);
  return count > 0 ? `[hooks: ${count}]` : '';
}

function assertUniqueDevices(loaded) {
  const ids = new Set();
  const addresses = new Set();
  for (const item of loaded) {
    const { deviceId, address } = item.compiled.peripheral;
    if (ids.has(deviceId) || addresses.has(address)) {
      throw new Error('Duplicate deviceId or address: ' + deviceId + ' (' + address + ')');
    }
    ids.add(deviceId);
    addresses.add(address);
  }
}

function describe(loaded) {
  if (getLanguage() === 'zh-CN') {
    return formatMessage('{id} — {name}（{services} 个服务 / {characteristics} 个特征）', {
      id: loaded.id, name: loaded.name, services: loaded.services, characteristics: loaded.characteristics,
    });
  }
  const services = plural(loaded.services, 'service');
  const characteristics = plural(loaded.characteristics, 'characteristic');
  return `${loaded.id} — ${loaded.name} (${services} / ${characteristics})`;
}

export async function main(argv = process.argv.slice(2)) {
  try { resolveLanguage(argv); }
  catch (error) { console.error(error.message); console.error(''); console.error(translate(USAGE)); process.exitCode = 2; return; }
  let options;
  try { options = parseArgs(argv); }
  catch (error) { console.error(translate(error.message)); console.error(''); console.error(translate(USAGE)); process.exitCode = 2; return; }
  if (options.help) { console.log(translate(USAGE)); return; }
  let loaded;
  try {
    loaded = [];
    for (const file of options.profiles) loaded.push(await loadProfile(file));
    for (const file of options.packs) loaded.push(await loadPack(file));
  }
  catch (error) { console.error(translate(error.message)); process.exitCode = 1; return; }
  try { assertUniqueDevices(loaded); }
  catch (error) { console.error(translate(error.message)); process.exitCode = 1; return; }
  const entries = loaded.map((item) => ({ profile: item.profile, hooks: item.hooks ?? null }));
  if (options.check) {
    for (const item of loaded) console.log(`OK ${describe(item)}${hookSuffix(item)}`);
    console.log(translate(`Profile / Pack 校验通过（${loaded.length} 个）。`));
    return;
  }
  const localHost = isLoopbackHost(options.host);
  let token = options.token;
  let generatedToken = false;
  if (!localHost && !token) { token = randomBytes(18).toString('base64url'); generatedToken = true; }
  let server;
  try {
    // ws://[::1]:port is a valid URL while ws://::1:port is not; strip brackets for
    // server.listen and add them back only when printing the endpoint.
    const listenHost = options.host.startsWith('[') && options.host.endsWith(']')
      ? options.host.slice(1, -1) : options.host;
    const common = { host: listenHost, port: options.port, ...(token ? { bearerToken: token } : {}) };
    server = entries.length === 1
      ? startSimulator({ ...common, device: entries[0] })
      : startSimulator({ ...common, devices: entries });
  } catch (error) { console.error(translate(`启动失败: ${error.message}`)); process.exitCode = 1; return; }
  await new Promise((resolveReady, rejectReady) => {
    const onError = (error) => {
      server.off('listening', onListening);
      rejectReady(error);
    };
    const onListening = () => {
      server.off('error', onError);
      resolveReady();
    };
    server.once('error', onError);
    server.once('listening', onListening);
  }).catch((error) => {
    console.error(translate(error.code === 'EADDRINUSE' ? `端口 ${options.port} 已被占用` : `启动失败: ${error.message}`));
    process.exitCode = 1;
  });
  if (process.exitCode) return;
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : options.port;
  const urlHost = options.host.includes(':') && !options.host.startsWith('[') ? '[' + options.host + ']' : options.host;
  console.log('BLE2WiFi JSON DeviceProfile server');
  console.log(`Endpoint: ws://${urlHost}:${port}/ble`);
  for (const item of loaded) console.log(`Device: ${describe(item)}  deviceId=${item.compiled.peripheral.deviceId} address=${item.compiled.peripheral.address}${hookSuffix(item) ? ' ' + hookSuffix(item) : ''}`);
  if (token) console.log(translate(`Bearer token: ${token}${generatedToken ? ' (自动生成，请复制给客户端)' : ''}`));
  console.log(translate('按 Ctrl+C 停止。'));
  const shutdown = () => {
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 1500).unref();
  };
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
}

// npm installs the `bin` entry as a symlink on POSIX; compare real paths so the CLI still runs.
let invoked = null;
try { invoked = process.argv[1] ? realpathSync(process.argv[1]) : null; } catch { invoked = null; }
if (invoked && pathToFileURL(invoked).href === import.meta.url) {
  main().catch((error) => { console.error(translate(error?.stack ?? String(error))); process.exitCode = 1; });
}
