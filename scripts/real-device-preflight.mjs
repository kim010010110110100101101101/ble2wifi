#!/usr/bin/env node
// BLE2WiFi real-device / target-App acceptance preflight (read-only probe).
// Uses only Node built-in modules; missing tools/devices are recorded as degraded checks without crashing or modifying phones, simulators, system settings, or repository files.
// Prints a human-readable report; --json emits machine-readable JSON; --strict exits with code 1 when blockers remain.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import { connect } from 'node:net';
import { arch, homedir, platform, release, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { getLanguage, languageFromArgs, localizeValue, translate } from './i18n.mjs';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const DEMO_BUNDLE_ID = 'dev.ble2wifi.iosdemo';
const MIN_NODE = [22, 12, 0];
const TARGETS = ['all', 'ios', 'android'];

const USAGE = [
  '用法: node scripts/real-device-preflight.mjs [选项]',
  '',
  '只读预检：探测工具链、Android/iOS 设备、签名、描述文件、模拟器、仓库产物与端口占用。',
  '不会安装/删除 App、不会修改手机或模拟器设置、不会写入仓库文件。',
  '',
  '选项:',
  '  --json                     只输出一份 JSON（便于 CI/记录归档）',
  '  --strict                   存在阻断项（status=fail）时退出码为 1；默认诊断模式恒为 0',
  '  --target <all|ios|android> 选择验收平台（默认 all）。未选平台的检查不计入阻断判定',
  '  --port <number>            探测的联调端口（默认 8765）',
  '  --bundle-id <id>           iOS 描述文件匹配的 Bundle ID（默认 ' + DEMO_BUNDLE_ID + '，即仓库 Swift Demo）',
  '  --lang <en|zh-CN>          输出语言（默认 en；也可用环境变量 BLE2WIFI_LANG）',
  '  --target-app               声明验收对象是外部真实目标 App；必须同时用 --bundle-id 指定非 Demo 的宿主 Bundle ID',
  '  -h, --help                 显示本帮助',
  '',
  '退出码:',
  '  0  诊断模式（未加 --strict）；或 --strict 且所选平台无阻断项',
  '  1  --strict 且存在阻断项',
  '  2  参数错误',
  '',
  '阻断项（fail，仅 --strict 影响退出码）:',
  '  - Node < 22.12.0，或缺少 npm',
  '  - 端口被占用',
  '  - target 含 android: adb 不可用；无在线 Android 实体设备；Android SDK 缺失；java 缺失',
  '  - target 含 ios: 非 macOS 主机；xcodebuild/xcrun 缺失；无有效 Apple Development 签名身份；无 connected 的 iOS 真机',
  '  - 验收支撑文件（fixture、示例配置、Demo 工程等）缺失',
  '警告项（warn，不阻断 strict）:',
  '  - 未声明外部真实目标 App；iOS 描述文件不匹配或不含已连接真机 UDID；缺少 CocoaPods',
  '  - 无可用 iOS 模拟器；缺少 Demo 模拟器 .app 或 Android Debug APK 构建产物；node_modules 未安装',
  '',
  '说明: 本工具不能识别外部真实目标 App，也不执行验收用例；预检通过只表示环境具备执行条件，不代表真机验收通过。',
  '      更完整的人工准入门槛见 docs/real-device-acceptance.md。',
].join('\n');

function parseArgs(argv) {
  const options = {
    json: false,
    strict: false,
    target: 'all',
    port: 8765,
    bundleId: DEMO_BUNDLE_ID,
    targetApp: false,
    help: false,
  };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--json') { options.json = true; continue; }
    if (arg === '--strict') { options.strict = true; continue; }
    if (arg === '--target-app') { options.targetApp = true; continue; }
    if (arg === '--help' || arg === '-h') { options.help = true; continue; }
    if (arg === '--lang') { index += 1; continue; }
    if (arg.startsWith('--lang=')) continue;
    const eq = arg.indexOf('=');
    const name = eq === -1 ? arg : arg.slice(0, eq);
    const inline = eq === -1 ? undefined : arg.slice(eq + 1);
    const takeValue = () => {
      if (inline !== undefined) return inline;
      index += 1;
      if (index >= argv.length) throw new Error(name + ' 缺少参数值');
      return argv[index];
    };
    if (name === '--target') {
      const value = takeValue();
      if (!TARGETS.includes(value)) throw new Error('--target 只能是 ' + TARGETS.join(' / ') + '，收到: ' + value);
      options.target = value;
      continue;
    }
    if (name === '--port') {
      const raw = takeValue();
      if (!/^[0-9]+$/.test(raw) || Number(raw) < 1 || Number(raw) > 65535) throw new Error('--port 必须为 1-65535 的整数，收到: ' + raw);
      options.port = Number(raw);
      continue;
    }
    if (name === '--bundle-id') {
      const value = takeValue().trim();
      if (!/^[A-Za-z0-9][A-Za-z0-9.-]*$/.test(value)) throw new Error('--bundle-id 不是合法 Bundle ID: ' + value);
      options.bundleId = value;
      continue;
    }
    throw new Error((arg.startsWith('-') ? '未知选项: ' : '未知参数: ') + arg);
  }
  if (options.targetApp && options.bundleId === DEMO_BUNDLE_ID) {
    throw new Error('--target-app 需同时用 --bundle-id 指定外部真实目标 App 的 Bundle ID（不能是 Demo 默认值 ' + DEMO_BUNDLE_ID + '）');
  }
  return options;
}

// ---- Process and text utilities ------------------------------------

function clean(text) {
  return String(text ?? '').replace(/\u001b\[[0-9;]*m/g, '').trim();
}

function firstLine(text) {
  const line = clean(text).split(/\r?\n/).find((item) => item.trim());
  return line ? line.trim() : '';
}

function formatBytes(bytes) {
  if (typeof bytes !== 'number' || !Number.isFinite(bytes)) return '';
  if (bytes < 1024) return bytes + ' B';
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB';
  return (bytes / (1024 * 1024)).toFixed(2) + ' MB';
}

const isWindows = process.platform === 'win32';

function run(command, args, { timeoutMs = 15000, cwd = REPO_ROOT } = {}) {
  try {
    const useShell = isWindows && /\.(cmd|bat)$/i.test(command);
    const result = spawnSync(command, args, {
      cwd,
      env: process.env,
      encoding: 'utf8',
      timeout: timeoutMs,
      maxBuffer: 24 * 1024 * 1024,
      windowsHide: true,
      shell: useShell,
    });
    if (result.error) {
      const code = result.error.code;
      const timedOut = code === 'ETIMEDOUT' || code === 'ABORT_ERR';
      return {
        ok: false,
        missing: code === 'ENOENT',
        timedOut,
        status: result.status ?? null,
        signal: result.signal ?? null,
        stdout: result.stdout ?? '',
        stderr: result.stderr ?? '',
        error: timedOut ? '执行超时' : String(result.error.message ?? code),
        command,
      };
    }
    const stdout = result.stdout ?? '';
    const stderr = result.stderr ?? '';
    const ok = result.status === 0;
    return {
      ok,
      missing: false,
      timedOut: false,
      status: result.status ?? null,
      signal: result.signal ?? null,
      stdout,
      stderr,
      error: ok ? null : (firstLine(stderr) || firstLine(stdout) || ('exit ' + result.status)),
      command,
    };
  } catch (error) {
    return { ok: false, missing: false, timedOut: false, status: null, signal: null, stdout: '', stderr: '', error: String(error?.message ?? error), command };
  }
}

// On Windows, try the .exe/.cmd/.bat suffixes; on other platforms, try only the original command.
function runTool(command, args, options = {}) {
  const candidates = isWindows && !/\.(exe|cmd|bat)$/i.test(command)
    ? [command, command + '.exe', command + '.cmd', command + '.bat']
    : [command];
  let last = null;
  for (const candidate of candidates) {
    last = run(candidate, args, options);
    if (!last.missing) return last;
  }
  return last;
}

function nodeVersionAtLeast(version, minimum) {
  const parts = String(version).replace(/^v/, '').split('.').map((item) => Number.parseInt(item, 10) || 0);
  for (let index = 0; index < minimum.length; index += 1) {
    if ((parts[index] ?? 0) > minimum[index]) return true;
    if ((parts[index] ?? 0) < minimum[index]) return false;
  }
  return true;
}

function javaMajor(version) {
  const text = clean(version);
  if (!text) return null;
  if (text.startsWith('1.')) return Number.parseInt(text.split('.')[1], 10) || null;
  return Number.parseInt(text.split(/[._+-]/)[0], 10) || null;
}

// ---- Repository paths and artifact inventory --------------------

const ARTIFACTS = [
  { id: 'sim-deps', label: 'Simulator 依赖', path: 'simulator/node_modules', group: 'deps', hint: 'npm --prefix simulator ci' },
  { id: 'electron-deps', label: 'Electron 依赖', path: 'electron/node_modules', group: 'deps', hint: 'npm --prefix electron ci' },
  { id: 'sim-fixture-server', label: '通用 SDK fixture 服务', path: 'simulator/fixtures/serve-generic-sdk.mjs', group: 'support' },
  { id: 'sim-fixture-profile', label: '通用 SDK fixture Profile', path: 'simulator/fixtures/generic-sdk-profile.mjs', group: 'support' },
  { id: 'sim-verify-ios', label: 'Swift SDK 集成测试入口', path: 'simulator/verify-ios.mjs', group: 'support' },
  { id: 'example-profile', label: 'JSON DeviceProfile 示例', path: 'examples/custom-device/device-profile.json', group: 'support' },
  { id: 'electron-project-vci', label: 'VCI 指令体示例项目', path: 'electron/project-vci-example.json', group: 'support' },
  { id: 'electron-project-elm327', label: 'ELM327 示例项目', path: 'electron/project-elm327-example.json', group: 'support' },
  { id: 'electron-project-ecu-vci', label: 'VCI ECU 示例项目', path: 'electron/project-ecu-vci-example.json', group: 'support' },
  { id: 'android-gatt-fixture', label: 'Android GATT 状态 fixture', path: 'android/demo/p0-gatt-status-fixture.mjs', group: 'support' },
  { id: 'android-gradle', label: 'Android Demo Gradle 工程', path: 'android/demo/build.gradle', group: 'support' },
  { id: 'ios-podfile', label: 'iOS Demo Podfile', path: 'ios/demo/Podfile', group: 'support' },
  { id: 'ios-workspace', label: 'iOS Demo Xcode workspace', path: 'ios/demo/BLE2WiFiDemo.xcworkspace/contents.xcworkspacedata', group: 'support' },
  { id: 'ios-pods', label: 'iOS Demo Pods 安装状态', path: 'ios/demo/Pods/Manifest.lock', group: 'support' },
  { id: 'android-maven', label: 'Android 本地 Maven 发布产物', path: 'android/sdk/build/demo-maven', group: 'artifact', hint: 'cd android && ./gradlew -p sdk publish' },
  { id: 'android-apk', label: 'Android Debug Demo APK', path: 'android/demo/build/outputs/apk/debug/ble2wifi-android-demo-debug.apk', group: 'artifact', hint: 'cd android && ./gradlew -p sdk publish && ./gradlew -p demo assembleDebug' },
  { id: 'ios-demo-sim-app', label: 'iOS Swift Demo 模拟器 .app', path: 'ios/demo/DerivedData/Build/Products/Debug-iphonesimulator/BLE2WiFiDemo.app', group: 'artifact', hint: 'xcodebuild -workspace ios/demo/BLE2WiFiDemo.xcworkspace -scheme BLE2WiFiDemo -configuration Debug -destination "generic/platform=iOS Simulator" build' },
  { id: 'ios-objc-sim-app', label: 'iOS ObjC Demo 模拟器 .app', path: 'ios/demo/DerivedData/Build/Products/Debug-iphonesimulator/BLE2WiFiObjCDemo.app', group: 'artifact', hint: 'xcodebuild -workspace ios/demo/BLE2WiFiDemo.xcworkspace -scheme BLE2WiFiObjCDemo -configuration Debug -destination "generic/platform=iOS Simulator" build' },
  { id: 'swift-sdk-build', label: 'Swift SDK 构建缓存', path: 'ios/sdk/.build', group: 'artifact' },
  { id: 'electron-out', label: 'Electron 打包产物（可选）', path: 'electron/out', group: 'optional' },
];

function probeArtifacts(root) {
  return ARTIFACTS.map((item) => {
    const absolute = join(root, item.path);
    let stats = null;
    try { stats = statSync(absolute); } catch { stats = null; }
    return {
      id: item.id,
      label: item.label,
      group: item.group,
      path: item.path,
      exists: Boolean(stats),
      kind: stats ? (stats.isDirectory() ? 'dir' : 'file') : null,
      sizeBytes: stats && stats.isFile() ? stats.size : null,
      modifiedAt: stats ? new Date(stats.mtimeMs).toISOString() : null,
      hint: item.hint ?? null,
    };
  });
}

// ---- Android ---------------------------------------------------------------

function findAndroidSdk() {
  const home = homedir();
  const defaults = process.platform === 'darwin'
    ? [join(home, 'Library', 'Android', 'sdk')]
    : process.platform === 'win32'
      ? [join(process.env.LOCALAPPDATA || join(home, 'AppData', 'Local'), 'Android', 'Sdk')]
      : [join(home, 'Android', 'Sdk')];
  const candidates = [];
  if (process.env.ANDROID_HOME) candidates.push({ path: process.env.ANDROID_HOME, source: 'ANDROID_HOME' });
  if (process.env.ANDROID_SDK_ROOT) candidates.push({ path: process.env.ANDROID_SDK_ROOT, source: 'ANDROID_SDK_ROOT' });
  for (const path of defaults) candidates.push({ path, source: 'default' });
  for (const candidate of candidates) {
    if (candidate.path && existsSync(candidate.path)) {
      const absolute = resolve(candidate.path);
      const platforms = safeReaddir(join(absolute, 'platforms'));
      const buildTools = safeReaddir(join(absolute, 'build-tools'));
      return {
        exists: true,
        path: absolute,
        source: candidate.source,
        platforms,
        buildTools,
        hasPlatform35: platforms.includes('android-35'),
        platformTools: existsSync(join(absolute, 'platform-tools')),
      };
    }
  }
  return { exists: false, path: null, source: null, platforms: [], buildTools: [], hasPlatform35: false, platformTools: false, checked: candidates.map((item) => item.path).filter(Boolean) };
}

function safeReaddir(dir) {
  try { return readdirSync(dir).sort(); } catch { return []; }
}

function probeAdb(sdk) {
  const envSdk = process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT;
  const sdkPath = sdk.exists ? sdk.path : (envSdk && existsSync(envSdk) ? envSdk : null);
  let version = runTool('adb', ['version'], { timeoutMs: 10000 });
  let source = 'PATH';
  if (version.missing && sdkPath) {
    const candidate = join(sdkPath, 'platform-tools', isWindows ? 'adb.exe' : 'adb');
    if (existsSync(candidate)) {
      version = run(candidate, ['version'], { timeoutMs: 10000 });
      source = 'ANDROID_SDK';
    }
  }
  if (version.missing) {
    return { available: false, version: null, path: null, source: null, error: '未找到 adb（PATH 与 Android SDK platform-tools 均不可用）', devices: [], errorDevices: null };
  }
  if (!version.ok) {
    return { available: false, version: null, path: version.command ?? null, source, error: version.error ?? 'adb version 失败', devices: [], errorDevices: null };
  }
  const text = clean(version.stdout + '\n' + version.stderr);
  const versionText = /Android Debug Bridge version ([^\r\n]+)/.exec(text)?.[1]?.trim() ?? firstLine(text);
  const installedPath = /Installed as ([^\r\n]+)/.exec(text)?.[1]?.trim() ?? version.command ?? null;
  const adbCommand = installedPath && existsSync(installedPath) ? installedPath : (version.command ?? 'adb');
  const list = run(adbCommand, ['devices', '-l'], { timeoutMs: 15000 });
  if (!list.ok) {
    return { available: true, version: versionText, path: installedPath, source, error: null, devices: [], errorDevices: list.timedOut ? 'adb devices -l 超时' : (list.error ?? 'adb devices -l 失败') };
  }
  const devices = parseAdbDevices(list.stdout);
  return { available: true, version: versionText, path: installedPath, source, error: null, devices, errorDevices: null };
}

function parseAdbDevices(stdout) {
  const devices = [];
  for (const raw of String(stdout).split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('List of devices') || line.startsWith('*')) continue;
    const parts = line.split(/\s+/);
    if (parts.length < 2) continue;
    const serial = parts[0];
    const state = parts[1];
    const props = {};
    for (const token of parts.slice(2)) {
      const index = token.indexOf(':');
      if (index > 0) props[token.slice(0, index)] = token.slice(index + 1);
    }
    devices.push({
      serial,
      state,
      online: state === 'device',
      kind: serial.startsWith('emulator-') ? 'emulator' : 'physical',
      model: props.model ? props.model.replace(/_/g, ' ') : null,
      product: props.product ?? null,
      device: props.device ?? null,
      transportId: props.transport_id ? Number(props.transport_id) : null,
    });
  }
  return devices;
}

// ---- iOS -------------------------------------------------------------------

function probeDevicectl() {
  if (process.platform !== 'darwin') return { available: false, ok: false, error: '仅 macOS 支持', devices: [] };
  const dir = mkdtempSync(join(tmpdir(), 'ble2wifi-preflight-'));
  try {
    const outFile = join(dir, 'devices.json');
    const result = runTool('xcrun', ['devicectl', 'list', 'devices', '--json-output', outFile, '--timeout', '20'], { timeoutMs: 30000 });
    if (result.missing) return { available: false, ok: false, error: '未找到 xcrun', devices: [] };
    if (!result.ok) return { available: true, ok: false, error: result.timedOut ? 'devicectl list devices 超时' : ('devicectl list devices 失败: ' + (result.error ?? '未知错误')), devices: [] };
    if (!existsSync(outFile)) return { available: true, ok: false, error: 'devicectl 未生成 JSON 输出文件', devices: [] };
    let json;
    try { json = JSON.parse(readFileSync(outFile, 'utf8')); } catch (error) { return { available: true, ok: false, error: '解析 devicectl JSON 失败: ' + error.message, devices: [] }; }
    const rawDevices = Array.isArray(json?.result?.devices) ? json.result.devices : [];
    const devices = rawDevices.map((item) => ({
      name: item?.deviceProperties?.name ?? item?.hardwareProperties?.marketingName ?? '未知设备',
      model: item?.hardwareProperties?.marketingName ?? item?.hardwareProperties?.productType ?? '未知型号',
      osVersion: item?.deviceProperties?.osVersionNumber ?? null,
      osBuild: item?.deviceProperties?.osBuildUpdate ?? null,
      identifier: item?.identifier ?? null,
      udid: item?.hardwareProperties?.udid ?? null,
      state: item?.connectionProperties?.tunnelState ?? 'unknown',
      paired: item?.connectionProperties?.pairingState ?? null,
      transport: item?.connectionProperties?.transportType ?? null,
      developerMode: item?.deviceProperties?.developerModeStatus ?? null,
      bootState: item?.deviceProperties?.bootState ?? null,
      reality: item?.hardwareProperties?.reality ?? 'physical',
      source: 'devicectl',
    }));
    return { available: true, ok: true, error: null, devices };
  } catch (error) {
    return { available: true, ok: false, error: 'devicectl 探测异常: ' + String(error?.message ?? error), devices: [] };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function parseXctraceDevices(stdout) {
  const devices = [];
  let section = null;
  for (const raw of String(stdout).split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    if (line.startsWith('== Devices ==')) { section = 'devices'; continue; }
    if (line.startsWith('== Simulators ==')) { section = 'simulators'; continue; }
    if (section !== 'devices') continue;
    const match = /^(.*?)\s+\(([^()]*)\)\s+\(([0-9A-Fa-f-]{25,}|[0-9a-fA-F]{40})\)\s*$/.exec(line);
    if (!match) continue;
    const name = match[1].trim();
    if (/macbook|imac|mac mini|mac studio|mac pro/i.test(name)) continue;
    const osVersion = match[2].trim();
    const udid = match[3];
    const offline = /offline/i.test(line);
    devices.push({
      name,
      model: name,
      osVersion,
      osBuild: null,
      identifier: udid,
      udid,
      state: offline ? 'unavailable' : 'connected',
      paired: null,
      transport: null,
      developerMode: null,
      bootState: null,
      reality: 'physical',
      source: 'xctrace',
    });
  }
  return devices;
}

function probeXctrace() {
  if (process.platform !== 'darwin') return { available: false, ok: false, error: '仅 macOS 支持', devices: [] };
  const result = runTool('xcrun', ['xctrace', 'list', 'devices'], { timeoutMs: 30000 });
  if (result.missing) return { available: false, ok: false, error: '未找到 xcrun', devices: [] };
  if (!result.ok) return { available: true, ok: false, error: result.timedOut ? 'xctrace list devices 超时' : ('xctrace list devices 失败: ' + (result.error ?? '未知错误')), devices: [] };
  return { available: true, ok: true, error: null, devices: parseXctraceDevices(result.stdout) };
}

function probeSigning() {
  if (process.platform !== 'darwin') return { available: false, skipped: true, identities: [], validCount: 0, error: '仅 macOS 支持' };
  const result = runTool('security', ['find-identity', '-v', '-p', 'codesigning'], { timeoutMs: 15000 });
  if (result.missing) return { available: false, skipped: false, identities: [], validCount: 0, error: '未找到 security 命令' };
  if (!result.ok) return { available: true, skipped: false, identities: [], validCount: 0, error: result.error ?? 'security find-identity 失败' };
  const identities = [];
  for (const line of String(result.stdout).split(/\r?\n/)) {
    const match = /^\s*\d+\)\s+([0-9A-Fa-f]{40})\s+"([^"]+)"\s*$/.exec(line);
    if (match) identities.push({ hash: match[1], name: match[2] });
  }
  const countMatch = /^\s*(\d+)\s+valid identities found/m.exec(result.stdout);
  return { available: true, skipped: false, identities, validCount: countMatch ? Number(countMatch[1]) : identities.length, error: null };
}

function runtimeDisplayName(id) {
  const tail = String(id).split('SimRuntime.').pop() ?? id;
  return tail
    .replace(/^iOS-/, 'iOS ')
    .replace(/^watchOS-/, 'watchOS ')
    .replace(/^tvOS-/, 'tvOS ')
    .replace(/^visionOS-/, 'visionOS ')
    .replace(/-/g, '.');
}

function probeSimulators() {
  if (process.platform !== 'darwin') return { available: false, skipped: true, runtimes: [], devices: [], total: 0, booted: 0, error: '仅 macOS 支持' };
  const result = runTool('xcrun', ['simctl', 'list', 'devices', 'available', '--json'], { timeoutMs: 20000 });
  if (result.missing) return { available: false, skipped: false, runtimes: [], devices: [], total: 0, booted: 0, error: '未找到 xcrun' };
  if (!result.ok) return { available: true, skipped: false, runtimes: [], devices: [], total: 0, booted: 0, error: result.timedOut ? 'simctl list devices 超时' : (result.error ?? 'simctl list devices 失败') };
  try {
    const json = JSON.parse(result.stdout);
    const devices = [];
    const runtimes = [];
    for (const [runtimeId, rawList] of Object.entries(json?.devices ?? {})) {
      const list = Array.isArray(rawList) ? rawList : [];
      if (list.length === 0) continue;
      const mapped = list.map((item) => ({
        name: item.name,
        udid: item.udid,
        state: item.state,
        runtime: runtimeId,
        runtimeName: runtimeDisplayName(runtimeId),
        isAvailable: item.isAvailable !== false,
      }));
      devices.push(...mapped);
      runtimes.push({ id: runtimeId, name: runtimeDisplayName(runtimeId), deviceCount: mapped.length, bootedCount: mapped.filter((item) => item.state === 'Booted').length });
    }
    return { available: true, skipped: false, runtimes, devices, total: devices.length, booted: devices.filter((item) => item.state === 'Booted').length, error: null };
  } catch (error) {
    return { available: true, skipped: false, runtimes: [], devices: [], total: 0, booted: 0, error: '解析 simctl 输出失败: ' + String(error?.message ?? error) };
  }
}

function profileDirectories() {
  const home = homedir();
  return [
    join(home, 'Library', 'Developer', 'Xcode', 'UserData', 'Provisioning Profiles'),
    join(home, 'Library', 'MobileDevice', 'Provisioning Profiles'),
  ];
}

function parseProfileXml(xml) {
  const pickString = (key) => {
    const match = new RegExp('<key>' + key + '</key>\\s*<string>([^<]*)</string>').exec(xml);
    return match ? match[1] : null;
  };
  const pickDate = (key) => {
    const match = new RegExp('<key>' + key + '</key>\\s*<date>([^<]*)</date>').exec(xml);
    return match ? match[1] : null;
  };
  const teamMatch = /<key>TeamIdentifier<\/key>\s*<array>\s*<string>([^<]*)<\/string>/.exec(xml);
  const appIdMatch = /<key>application-identifier<\/key>\s*<string>([^<]*)<\/string>/.exec(xml);
  const devicesBlock = /<key>ProvisionedDevices<\/key>\s*<array>([\s\S]*?)<\/array>/.exec(xml)?.[1] ?? '';
  const devices = Array.from(devicesBlock.matchAll(/<string>([^<]*)<\/string>/g), (match) => match[1]);
  return {
    name: pickString('Name'),
    team: teamMatch ? teamMatch[1] : null,
    applicationIdentifier: appIdMatch ? appIdMatch[1] : null,
    expirationDate: pickDate('ExpirationDate'),
    uuid: pickString('UUID'),
    devices,
  };
}

function readProfile(file) {
  const result = run('security', ['cms', '-D', '-i', file], { timeoutMs: 5000 });
  if (!result.ok) return null;
  return parseProfileXml(result.stdout);
}

function matchProfileBundle(applicationIdentifier, team, bundleId) {
  if (!applicationIdentifier) return null;
  if (applicationIdentifier === bundleId) return 'explicit';
  if (team && applicationIdentifier === team + '.' + bundleId) return 'explicit';
  if (applicationIdentifier.endsWith('.*')) {
    const prefix = applicationIdentifier.slice(0, -1);
    if (team && prefix === team + '.') return 'wildcard';
    if (bundleId.startsWith(prefix)) return 'wildcard';
  }
  return null;
}

function probeProfiles(bundleId, connectedDevices) {
  if (process.platform !== 'darwin') return { available: false, skipped: true, scanned: 0, readable: 0, unexpired: 0, bundleId, matching: [], error: '仅 macOS 支持' };
  const seen = new Map();
  for (const dir of profileDirectories()) {
    let entries = [];
    try { entries = readdirSync(dir).filter((name) => name.endsWith('.mobileprovision')); } catch { continue; }
    for (const name of entries) {
      if (!seen.has(name)) seen.set(name, join(dir, name));
    }
  }
  const connectedByUdid = new Map();
  for (const device of connectedDevices) {
    if (device.udid) connectedByUdid.set(String(device.udid).toLowerCase(), device.name);
  }
  const matching = [];
  let readable = 0;
  let unexpired = 0;
  let error = null;
  for (const file of seen.values()) {
    const profile = readProfile(file);
    if (!profile) { error = error ?? '部分描述文件无法被 security cms 解码'; continue; }
    readable += 1;
    const expiryMs = Date.parse(profile.expirationDate ?? '');
    const expired = !(expiryMs > Date.now());
    if (expired) continue;
    unexpired += 1;
    const matchType = matchProfileBundle(profile.applicationIdentifier, profile.team, bundleId);
    if (!matchType) continue;
    const matchedDevices = Array.from(new Set(profile.devices
      .map((udid) => connectedByUdid.get(String(udid).toLowerCase()))
      .filter(Boolean)));
    matching.push({
      name: profile.name,
      team: profile.team,
      applicationIdentifier: profile.applicationIdentifier,
      matchType,
      expiresAt: profile.expirationDate,
      uuid: profile.uuid,
      file: file.split(/[\\/]/).pop(),
      includesConnectedDevice: matchedDevices.length > 0,
      matchedDevices,
    });
  }
  matching.sort((left, right) => Number(right.includesConnectedDevice) - Number(left.includesConnectedDevice));
  if (readable === 0 && seen.size > 0) error = 'security cms 无法解码任何描述文件（security 不可用或文件不可读）';
  return { available: true, skipped: false, scanned: seen.size, readable, unexpired, bundleId, matching, error: readable < seen.size ? error : null };
}

// ---- Toolchain version detection ------------------------------------

function probeToolchain() {
  const node = { available: true, version: process.version, path: process.execPath };
  const npmResult = runTool('npm', ['--version'], { timeoutMs: 10000 });
  const npm = { available: !npmResult.missing && npmResult.ok, version: npmResult.ok ? firstLine(npmResult.stdout) : '', path: npmResult.command ?? 'npm', error: npmResult.missing ? '未找到 npm' : npmResult.error };
  const gitResult = runTool('git', ['--version'], { timeoutMs: 5000 });
  const git = { available: !gitResult.missing && gitResult.ok, version: gitResult.ok ? firstLine(gitResult.stdout) : '', path: gitResult.command ?? 'git', error: gitResult.missing ? '未找到 git' : gitResult.error };
  const javaResult = runTool('java', ['-version'], { timeoutMs: 15000 });
  const javaText = clean((javaResult.stdout ?? '') + '\n' + (javaResult.stderr ?? ''));
  const javaVersionMatch = /version "([^"]+)"/.exec(javaText) ?? /openjdk\s+([^\s]+)/i.exec(javaText);
  let jdk17 = null;
  if (process.platform === 'darwin' && existsSync('/usr/libexec/java_home')) {
    const homeResult = run('/usr/libexec/java_home', ['-v', '17'], { timeoutMs: 5000 });
    if (homeResult.ok && homeResult.stdout.trim()) jdk17 = homeResult.stdout.trim();
  }
  const java = {
    available: !javaResult.missing && javaResult.ok,
    version: javaVersionMatch ? javaVersionMatch[1] : firstLine(javaText),
    path: javaResult.command ?? 'java',
    jdk17,
    error: javaResult.missing ? '未找到 java' : javaResult.error,
  };
  const xcodeResult = runTool('xcodebuild', ['-version'], { timeoutMs: 20000 });
  const xcodeLines = clean(xcodeResult.stdout).split(/\r?\n/).filter(Boolean);
  const xcodebuild = {
    available: !xcodeResult.missing && xcodeResult.ok,
    version: xcodeLines.length ? xcodeLines.slice(0, 2).join(' ').replace(/\s+/g, ' ') : '',
    path: xcodeResult.command ?? 'xcodebuild',
    error: xcodeResult.missing ? '未找到 xcodebuild（仅 macOS + Xcode 可用）' : xcodeResult.error,
  };
  const xcrunResult = runTool('xcrun', ['--find', 'simctl'], { timeoutMs: 15000 });
  const xcrun = {
    available: !xcrunResult.missing,
    version: xcrunResult.ok ? firstLine(xcrunResult.stdout) : '',
    path: xcrunResult.command ?? 'xcrun',
    error: xcrunResult.missing ? '未找到 xcrun（仅 macOS + Xcode 可用）' : xcrunResult.error,
  };
  const swiftResult = runTool('swift', ['--version'], { timeoutMs: 15000 });
  const swift = {
    available: !swiftResult.missing && swiftResult.ok,
    version: swiftResult.ok ? firstLine(swiftResult.stdout + '\n' + swiftResult.stderr) : '',
    path: swiftResult.command ?? 'swift',
    error: swiftResult.missing ? '未找到 swift（仅 Xcode 工具链环境可用）' : swiftResult.error,
  };
  const podResult = runTool('pod', ['--version'], { timeoutMs: 20000 });
  const podLines = clean(podResult.stdout).split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  const pod = {
    available: !podResult.missing && podResult.ok,
    version: podResult.ok ? podLines[podLines.length - 1] ?? '' : '',
    path: podResult.command ?? 'pod',
    error: podResult.missing ? '未找到 pod' : podResult.error,
  };
  return { node, npm, git, java, xcodebuild, xcrun, swift, pod };
}

// ---- Port probing ------------------------------------------------------

function canConnect(host, port, timeoutMs = 800) {
  return new Promise((resolvePromise) => {
    let settled = false;
    const socket = connect({ host, port });
    const finish = (value) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolvePromise(value);
    };
    socket.setTimeout(timeoutMs, () => finish(false));
    socket.once('connect', () => finish(true));
    socket.once('error', () => finish(false));
  });
}

async function probePort(port) {
  const [ipv4, ipv6] = await Promise.all([canConnect('127.0.0.1', port), canConnect('::1', port)]);
  let listeners = [];
  let error = null;
  if (process.platform !== 'win32') {
    const result = runTool('lsof', ['-nP', '-iTCP:' + port, '-sTCP:LISTEN'], { timeoutMs: 5000 });
    if (result.missing) {
      error = 'lsof 不可用，仅通过回环连通性判断';
    } else if (result.ok) {
      listeners = clean(result.stdout).split(/\r?\n/).slice(1).map((line) => line.trim()).filter(Boolean);
    }
  }
  return { port, inUse: ipv4 || ipv6, ipv4, ipv6, listeners, error };
}

// ---- Report generation -------------------------------------------------

function buildNextSteps(report) {
  const steps = [];
  const failed = (id) => report.checks.some((check) => check.id === id && check.status === 'fail');
  const warned = (id) => report.checks.some((check) => check.id === id && check.status === 'warn');
  if (failed('port')) steps.push('端口 ' + report.port.port + ' 已被占用：先停止正在运行的 Electron/Node 联调监听或换端口，再重新预检；联调台默认使用 8765。');
  if (warned('target-app')) steps.push('完成真实目标 App 准入登记（docs/real-device-acceptance.md §2）：记录宿主 Bundle ID、版本/构建号、接入方式与负责人；若本次只验证仓库 Demo/Smoke，请在记录中明确标注「非真实目标 App」，不能计作真实目标 App 通过。');
  if (failed('repo-support')) steps.push('验收支撑文件缺失：确认在完整仓库根目录运行（scripts/real-device-preflight.mjs 的上级目录），必要时 git 恢复缺失文件。');
  if (warned('repo-deps')) steps.push('依赖未安装：在 simulator/ 与 electron/ 分别执行 npm ci（见 README）。');
  if (report.options.target !== 'ios') {
    if (failed('android-adb')) steps.push('Android：安装 Android platform-tools 并把 adb 加入 PATH，或设置 ANDROID_HOME 指向 SDK。');
    if (failed('android-device')) steps.push('Android 真机：用 USB 连接手机，开启开发者选项与 USB 调试，并在手机上允许此电脑调试；直到 adb devices -l 出现 state=device 的实体设备。模拟器只作为非真机证据。');
    if (failed('android-sdk')) steps.push('Android：设置 ANDROID_HOME 指向 Android SDK（需 platforms/android-35 与 build-tools），或执行 npm run serve 等无需 Android 构建的验证。');
    if (failed('android-java')) steps.push('Android：安装 JDK 17 并设置 JAVA_HOME（README 要求 JDK 17）。');
    if (warned('android-java')) steps.push('Android 构建前把 JAVA_HOME 指向检测到的 JDK 17 路径（见工具链输出）；不要用默认 java 直接构建。');
    if (warned('android-apk')) steps.push('Android：执行 cd android && ./gradlew -p sdk publish && ./gradlew -p demo assembleDebug 生成 Debug APK。');
  }
  if (report.options.target !== 'android') {
    if (failed('ios-platform')) steps.push('iOS 真机验收只能在 macOS + Xcode 主机上进行；当前主机请仅执行 Android 或 WS 协议层测试。');
    if (failed('ios-xcodebuild') || failed('ios-xcrun')) steps.push('iOS：安装/选择完整 Xcode（xcodebuild -version、xcrun simctl list 应可用）。');
    if (failed('ios-signing')) steps.push('iOS：在 Xcode 登录 Apple ID 或导入 Apple Development 证书，确保 security find-identity -v -p codesigning 至少有一个有效身份。');
    if (failed('ios-device')) steps.push('iOS 真机：用 USB 连接并解锁 iPhone，按提示信任此电脑；xcrun devicectl list devices 中应显示 connected。');
    if (warned('ios-profiles')) steps.push('iOS 签名：为 Bundle ID ' + report.options.bundleId + ' 准备包含已连接真机 UDID 的未过期描述文件，或在 Xcode 开启自动签名；真实目标 App 请用 --target-app --bundle-id <宿主 Bundle ID> 复跑预检。');
    if (warned('ios-pod')) steps.push('iOS：安装 CocoaPods（pod install / pod --version）；已有 Pods 产物时可先尝试直接构建。');
    if (warned('ios-simulator')) steps.push('iOS 模拟器：在 Xcode 安装 iOS Simulator runtime（仅非真机演示需要）。');
    if (warned('ios-artifact-sim-app')) steps.push('iOS Demo：在 ios/demo 执行 pod install 后按手册 §3 构建模拟器或真机 Demo。');
    if (failed('ios-device') || failed('ios-xcodebuild') || failed('ios-signing') || failed('ios-xcrun') || failed('ios-platform')) {
      // Blockers are not cleared yet, so do not append real-device execution steps.
    } else if (report.options.target !== 'android') {
      steps.push('iOS 真机：工具链/设备/签名预检无阻断后，按 docs/real-device-acceptance.md §3 针对已连接设备构建 Debug Demo 或真实目标 App；解锁、信任开发者、本地网络权限需人工在手机上确认，并采集构建/安装/启动/日志证据。');
    }
  }
  if (steps.length === 0) steps.push('预检无阻断项：按 docs/real-device-acceptance.md §4–§6 逐项执行验收矩阵并采集证据；真实目标 App 仍需人工确认 §2 准入项。');
  return steps;
}

function renderHuman(report) {
  const lines = [];
  lines.push('BLE2WiFi 真机 / 真实目标 App 验收预检');
  lines.push('========================================');
  lines.push('时间: ' + report.generatedAt + '（耗时 ' + report.durationMs + ' ms）');
  lines.push('主机: ' + report.host.platform + ' ' + report.host.release + ' ' + report.host.arch + ' · Node ' + report.host.node);
  lines.push('仓库: ' + report.repo.root);
  lines.push('选项: target=' + report.options.target + ' · strict=' + (report.options.strict ? 'yes' : 'no') + ' · port=' + report.options.port + ' · bundleId=' + report.options.bundleId + ' · targetApp=' + (report.options.targetApp ? 'yes' : 'no'));
  lines.push('');

  lines.push('[工具链]');
  const toolRows = report.tools.map((tool) => {
    let status = 'OK';
    if (!tool.available) status = (tool.requiredFor === 'ios' && report.host.platform !== 'darwin') ? 'SKIP' : 'MISSING';
    const value = tool.version || tool.note || (tool.available ? '可用' : '不可用');
    return '  [' + status + '] ' + tool.name.padEnd(11) + ' ' + value + (tool.note && tool.version ? '（' + tool.note + '）' : '');
  });
  lines.push(...toolRows);
  lines.push('');

  lines.push('[Android]');
  const adb = report.android.adb;
  if (adb.available) {
    lines.push('  adb: ' + (adb.version || '未知版本') + ' · ' + (adb.path || '未知路径') + (adb.source ? '（来源 ' + adb.source + '）' : ''));
    if (adb.errorDevices) lines.push('  [WARN] adb devices -l 失败: ' + adb.errorDevices);
    if (!adb.devices.length) lines.push('  [--] 设备: 无（adb devices -l 未列出任何设备）');
    for (const device of adb.devices) {
      const flag = device.online ? (device.kind === 'physical' ? 'OK' : 'EMU') : 'WARN';
      lines.push('  [' + flag + '] ' + device.serial + ' — state=' + device.state + ' · ' + device.kind + (device.model ? ' · ' + device.model : ''));
    }
  } else {
    lines.push('  [MISSING] adb: ' + adb.error);
  }
  const sdk = report.android.sdk;
  if (sdk.exists) lines.push('  SDK: ' + sdk.path + '（' + sdk.source + '）· platforms: ' + (sdk.platforms.join(', ') || '无') + ' · build-tools: ' + (sdk.buildTools.join(', ') || '无'));
  else lines.push('  [WARN] Android SDK: 未找到（已检查: ' + (sdk.checked.join('; ') || '无候选路径') + '）');
  lines.push('');

  lines.push('[iOS 真机]');
  if (report.host.platform !== 'darwin') {
    lines.push('  非 macOS 主机：跳过 iOS 真机 / 签名 / 模拟器探测。');
  } else {
    lines.push('  设备来源: ' + (report.ios.deviceSource || '无') + (report.ios.devicectl.available ? '（devicectl: ' + (report.ios.devicectl.ok ? 'ok' : (report.ios.devicectl.error || '失败')) + '）' : '') + (report.ios.xctrace.used ? '（xctrace 回退）' : ''));
    if (!report.ios.devices.length) {
      lines.push('  [--] 未枚举到 iOS 真机' + (report.ios.devicectl.error ? '：' + report.ios.devicectl.error : report.ios.xctrace.error ? '：' + report.ios.xctrace.error : ''));
    }
    for (const device of report.ios.devices) {
      const connected = device.state === 'connected';
      lines.push('  [' + (connected ? 'OK' : '--') + '] ' + device.name + ' — ' + device.model + ' · iOS ' + (device.osVersion || '?') + ' · ' + device.state + (device.transport ? ' · ' + device.transport : '') + (device.udid ? ' · UDID ' + device.udid : ''));
    }
    const signing = report.ios.signing;
    if (signing.available) {
      lines.push('  签名身份: ' + signing.validCount + ' 个有效 Apple Development 身份' + (signing.identities.length ? '：' + signing.identities.map((item) => item.name).join('；') : ''));
    } else {
      lines.push('  [WARN] 签名身份: ' + (signing.error || '不可用'));
    }
    const profiles = report.ios.provisionedProfiles;
    if (profiles.available) {
      lines.push('  描述文件: 扫描 ' + profiles.scanned + ' 个（可读 ' + profiles.readable + '，未过期 ' + profiles.unexpired + '）；Bundle ID ' + profiles.bundleId + ' 匹配 ' + profiles.matching.length + ' 个');
      if (profiles.scanned > 0 && profiles.readable === 0) lines.push('    [WARN] ' + (profiles.error || '描述文件无法解码'));
      for (const profile of profiles.matching) {
        lines.push('    - ' + profile.name + ' · team ' + (profile.team || '?') + ' · ' + (profile.matchType === 'wildcard' ? '通配' : '显式') + ' · 到期 ' + (profile.expiresAt || '?') + (profile.includesConnectedDevice ? ' · 含已连接真机 ' + profile.matchedDevices.join('/') : ' · 不含已连接真机 UDID'));
      }
    } else {
      lines.push('  [WARN] 描述文件: ' + (profiles.error || '不可用'));
    }
  }
  lines.push('');

  lines.push('[iOS 模拟器]');
  if (report.host.platform !== 'darwin') {
    lines.push('  非 macOS 主机：跳过。');
  } else if (!report.ios.simulators.available || report.ios.simulators.error) {
    lines.push('  [WARN] ' + (report.ios.simulators.error || '不可用'));
  } else {
    lines.push('  可用设备: ' + report.ios.simulators.total + ' 台，已启动 ' + report.ios.simulators.booted + ' 台');
    for (const runtime of report.ios.simulators.runtimes) {
      lines.push('    - ' + runtime.name + ': ' + runtime.deviceCount + ' 台（已启动 ' + runtime.bootedCount + '）');
    }
    const booted = report.ios.simulators.devices.filter((device) => device.state === 'Booted');
    if (booted.length) lines.push('  已启动: ' + booted.map((device) => device.name + '（' + device.udid + '）').join('；'));
  }
  lines.push('');

  lines.push('[端口]');
  lines.push('  ' + report.port.port + ': ' + (report.port.inUse ? '占用（IPv4=' + report.port.ipv4 + '，IPv6=' + report.port.ipv6 + '）' : '空闲（IPv4/IPv6 回环均无监听）') + (report.port.listeners.length ? '；监听进程: ' + report.port.listeners.join(' | ') : ''));
  lines.push('');

  lines.push('[仓库产物]');
  for (const artifact of report.artifacts) {
    if (artifact.exists) {
      const detail = artifact.kind === 'file' ? formatBytes(artifact.sizeBytes) + ' · ' + artifact.modifiedAt : '目录 · ' + artifact.modifiedAt;
      lines.push('  [OK] ' + artifact.label + ' — ' + artifact.path + '（' + detail + '）');
    } else {
      lines.push('  [--] ' + artifact.label + ' — ' + artifact.path + '（不存在' + (artifact.hint ? '；生成: ' + artifact.hint : '') + '）');
    }
  }
  lines.push('');

  const counts = report.summary.counts;
  const blockers = report.checks.filter((check) => check.status === 'fail');
  const warnings = report.checks.filter((check) => check.status === 'warn');
  lines.push('[结论] ' + (report.summary.status === 'blocked' ? '存在阻断项，环境未就绪' : '无阻断项，可继续执行验收') + ' — ok ' + counts.ok + ' · warn ' + counts.warn + ' · fail ' + counts.fail + ' · skip ' + counts.skip);
  if (blockers.length) {
    lines.push('阻断项:');
    for (const check of blockers) lines.push('  [FAIL] ' + check.id + ' — ' + check.title + '：' + check.detail);
  }
  if (warnings.length) {
    lines.push('警告项:');
    for (const check of warnings) lines.push('  [WARN] ' + check.id + ' — ' + check.title + '：' + check.detail);
  }
  lines.push('后续步骤:');
  report.nextSteps.forEach((step, index) => lines.push('  ' + (index + 1) + '. ' + step));
  lines.push('');
  lines.push('提示: 本预检只读；预检通过只表示环境具备执行条件，不代表真机验收通过。验收证据以 docs/real-device-acceptance.md 的用例与记录为准。');
  if (report.options.strict) lines.push('strict 模式: ' + (blockers.length ? '存在 ' + blockers.length + ' 个阻断项，退出码 1。' : '无阻断项，退出码 0。'));
  return lines.join('\n');
}

async function collect(options) {
  const started = Date.now();
  const includesIos = options.target === 'all' || options.target === 'ios';
  const includesAndroid = options.target === 'all' || options.target === 'android';
  const checks = [];
  const addCheck = (id, status, title, detail) => {
    checks.push({ id, status, title, detail });
  };

  const sdk = findAndroidSdk();
  const adb = probeAdb(sdk);
  const tc = probeToolchain();
  const signing = probeSigning();
  const devicectl = probeDevicectl();
  let xctrace = { available: false, ok: false, error: null, devices: [], used: false, skipped: true };
  let deviceSource = null;
  let physicalDevices = [];
  if (process.platform === 'darwin') {
    if (devicectl.ok && devicectl.devices.length > 0) {
      physicalDevices = devicectl.devices;
      deviceSource = 'devicectl';
    } else {
      xctrace = { ...probeXctrace(), used: false, skipped: false };
      if (xctrace.ok && xctrace.devices.length > 0) {
        physicalDevices = xctrace.devices;
        deviceSource = 'xctrace';
        xctrace.used = true;
      } else if (devicectl.ok) {
        physicalDevices = devicectl.devices;
        deviceSource = 'devicectl';
      } else if (xctrace.ok) {
        deviceSource = 'xctrace';
        xctrace.used = true;
      }
    }
  }
  const connectedDevices = physicalDevices.filter((device) => device.state === 'connected');
  const profiles = probeProfiles(options.bundleId, connectedDevices);
  const simulators = probeSimulators();
  const artifacts = probeArtifacts(REPO_ROOT);
  const port = await probePort(options.port);

  const nodeOk = nodeVersionAtLeast(process.versions.node, MIN_NODE);
  addCheck('node-version', nodeOk ? 'ok' : 'fail', 'Node.js 版本', nodeOk
    ? 'Node ' + process.version + '（要求 >=' + MIN_NODE.join('.') + '）'
    : '当前 Node ' + process.version + '，要求 >=' + MIN_NODE.join('.'));
  addCheck('npm', tc.npm.available ? 'ok' : 'fail', 'npm 可用', tc.npm.available ? 'npm ' + tc.npm.version : (tc.npm.error || '未找到 npm'));
  addCheck('port', port.inUse ? 'fail' : 'ok', '端口 ' + options.port + ' 占用', port.inUse
    ? '端口 ' + options.port + ' 已被占用' + (port.listeners.length ? '：' + port.listeners.join(' | ') : '（回环 TCP 可连接）')
    : '端口 ' + options.port + ' 空闲（IPv4/IPv6 回环均无监听）');
  if (options.targetApp) {
    addCheck('target-app', 'ok', '真实目标 App 声明', '已声明外部真实目标 App（Bundle ID ' + options.bundleId + '）；预检不验证其安装与接入，请按手册 §2 登记版本/构建号/接入方式');
  } else {
    addCheck('target-app', 'warn', '真实目标 App 声明', '未声明外部真实目标 App（--target-app --bundle-id <宿主 Bundle ID>）；当前按仓库 Demo/示例对象预检，不能作为真实目标 App 验收证据');
  }

  const missingSupport = artifacts.filter((item) => item.group === 'support' && !item.exists);
  addCheck('repo-support', missingSupport.length ? 'fail' : 'ok', '验收支撑文件', missingSupport.length
    ? '缺少: ' + missingSupport.map((item) => item.path).join(', ')
    : 'fixture、示例项目、Demo 工程与 Pod 安装标记均存在');
  const missingDeps = artifacts.filter((item) => item.group === 'deps' && !item.exists);
  addCheck('repo-deps', missingDeps.length ? 'warn' : 'ok', 'Node 依赖', missingDeps.length
    ? '未安装: ' + missingDeps.map((item) => item.path).join(', ') + '（可执行 npm --prefix simulator ci / npm --prefix electron ci）'
    : 'simulator/node_modules 与 electron/node_modules 存在');

  if (includesAndroid) {
    if (!adb.available) addCheck('android-adb', 'fail', 'adb 可用', adb.error || 'adb 不可用');
    else addCheck('android-adb', 'ok', 'adb 可用', 'adb ' + adb.version + '（' + adb.path + '）');
    if (!adb.available) {
      addCheck('android-device', 'fail', 'Android 真机在线', 'adb 不可用，无法枚举 Android 设备');
    } else if (adb.errorDevices) {
      addCheck('android-device', 'fail', 'Android 真机在线', adb.errorDevices);
    } else {
      const onlinePhysical = adb.devices.filter((device) => device.online && device.kind === 'physical');
      const onlineEmulators = adb.devices.filter((device) => device.online && device.kind === 'emulator');
      const notOnline = adb.devices.filter((device) => !device.online);
      if (onlinePhysical.length > 0) {
        addCheck('android-device', 'ok', 'Android 真机在线', '在线实体设备 ' + onlinePhysical.length + ' 台：' + onlinePhysical.map((device) => device.serial + (device.model ? '（' + device.model + '）' : '')).join('；') + (onlineEmulators.length ? '；另有模拟器 ' + onlineEmulators.length + ' 台（仅非真机证据）' : ''));
      } else {
        const notes = [];
        if (onlineEmulators.length) notes.push('仅有模拟器在线: ' + onlineEmulators.map((device) => device.serial + (device.model ? '（' + device.model + '）' : '')).join('；'));
        if (notOnline.length) notes.push('未就绪设备 ' + notOnline.length + ' 台: ' + notOnline.map((device) => device.serial + '=' + device.state).join('；'));
        addCheck('android-device', 'fail', 'Android 真机在线', '未发现在线 Android 实体设备' + (notes.length ? '（' + notes.join('；') + '）' : '（adb devices -l 为空）') + '；真机验收需要 state=device 的实体设备，模拟器结果只能作为非真机证据');
      }
    }
    if (!sdk.exists) addCheck('android-sdk', 'fail', 'Android SDK', '未找到 Android SDK；请设置 ANDROID_HOME 或安装到 ' + (process.platform === 'darwin' ? '~/Library/Android/sdk' : '~/Android/Sdk'));
    else if (!sdk.hasPlatform35) addCheck('android-sdk', 'warn', 'Android SDK', 'SDK 位于 ' + sdk.path + '，但未发现 platforms/android-35（已有: ' + (sdk.platforms.join(', ') || '无') + '）');
    else addCheck('android-sdk', 'ok', 'Android SDK', 'SDK 位于 ' + sdk.path + '（' + sdk.source + '）；platforms: ' + sdk.platforms.join(', ') + '；build-tools: ' + (sdk.buildTools.join(', ') || '无'));
    if (!tc.java.available) addCheck('android-java', 'fail', 'Java / JDK 17', tc.java.error || '未找到 java');
    else {
      const major = javaMajor(tc.java.version);
      if (major === 17) addCheck('android-java', 'ok', 'Java / JDK 17', 'java ' + tc.java.version);
      else if (tc.java.jdk17) addCheck('android-java', 'ok', 'Java / JDK 17', '默认 java ' + tc.java.version + '；检测到 JDK 17: ' + tc.java.jdk17 + '（Android 构建时设置 JAVA_HOME 指向它）');
      else addCheck('android-java', 'warn', 'Java / JDK 17', '默认 java ' + (tc.java.version || '未知版本') + '；未检测到 JDK 17（README 要求 JDK 17，请安装并设置 JAVA_HOME）');
    }
    const apk = artifacts.find((item) => item.id === 'android-apk');
    addCheck('android-apk', apk && apk.exists ? 'ok' : 'warn', 'Android Debug Demo APK', apk && apk.exists
      ? '存在: ' + apk.path + '（' + formatBytes(apk.sizeBytes) + '，' + apk.modifiedAt + '）'
      : '未找到 APK；可执行 cd android && ./gradlew -p sdk publish && ./gradlew -p demo assembleDebug');
  }

  if (includesIos) {
    if (process.platform !== 'darwin') {
      addCheck('ios-platform', 'fail', 'iOS 验收主机', '当前主机 ' + process.platform + ' 不是 macOS；iOS 真机验收需要 macOS + Xcode');
      addCheck('ios-device', 'skip', 'iOS 真机在线', '非 macOS 主机跳过');
      addCheck('ios-signing', 'skip', 'Apple 签名身份', '非 macOS 主机跳过');
      addCheck('ios-profiles', 'skip', 'iOS 描述文件', '非 macOS 主机跳过');
      addCheck('ios-simulator', 'skip', 'iOS 模拟器', '非 macOS 主机跳过');
    } else {
      addCheck('ios-xcodebuild', tc.xcodebuild.available ? 'ok' : 'fail', 'Xcode 命令行工具', tc.xcodebuild.available ? tc.xcodebuild.version : (tc.xcodebuild.error || '未找到 xcodebuild'));
      addCheck('ios-xcrun', tc.xcrun.available ? 'ok' : 'fail', 'xcrun 可用', tc.xcrun.available ? (tc.xcrun.version || '可用') : (tc.xcrun.error || '未找到 xcrun'));
      if (!signing.available) addCheck('ios-signing', 'fail', 'Apple 签名身份', signing.error || 'security 不可用');
      else if (signing.validCount <= 0) addCheck('ios-signing', 'fail', 'Apple 签名身份', '未发现有效 Apple Development 签名身份（security find-identity -v -p codesigning）');
      else addCheck('ios-signing', 'ok', 'Apple 签名身份', '有效签名身份 ' + signing.validCount + ' 个：' + signing.identities.map((item) => item.name).join('；'));
      if (!deviceSource) {
        addCheck('ios-device', 'fail', 'iOS 真机在线', '无法枚举 iOS 真机：' + (devicectl.error || xctrace.error || 'devicectl 与 xctrace 均未返回结果'));
      } else if (connectedDevices.length === 0) {
        addCheck('ios-device', 'fail', 'iOS 真机在线', '发现 ' + physicalDevices.length + ' 台历史/配对设备，但无 connected 真机：' + physicalDevices.map((device) => device.name + '=' + device.state).join('；') + '；请用 USB 连接、解锁并信任此电脑');
      } else {
        addCheck('ios-device', 'ok', 'iOS 真机在线', connectedDevices.map((device) => device.name + '（' + device.model + ' · iOS ' + (device.osVersion || '?') + (device.transport ? ' · ' + device.transport : '') + ' · UDID ' + (device.udid || '?') + '）').join('；'));
      }
      if (!profiles.available) addCheck('ios-profiles', 'warn', 'iOS 描述文件', profiles.error || '无法读取描述文件');
      else if (profiles.scanned > 0 && profiles.readable === 0) addCheck('ios-profiles', 'warn', 'iOS 描述文件', '无法解码描述文件（' + (profiles.error || 'security cms 不可用') + '）；已发现 ' + profiles.scanned + ' 个候选文件');
      else {
        const usable = profiles.matching.filter((item) => item.includesConnectedDevice);
        if (profiles.matching.length === 0) {
          addCheck('ios-profiles', 'warn', 'iOS 描述文件', '扫描 ' + profiles.scanned + ' 个描述文件（可读 ' + profiles.readable + '、未过期 ' + profiles.unexpired + '），未发现匹配 Bundle ID ' + options.bundleId + ' 的未过期描述文件；可依赖 Xcode 自动签名（需登录账号并联网），或为该 Bundle ID 与真机 UDID 重新生成描述文件');
        } else if (usable.length === 0) {
          addCheck('ios-profiles', 'warn', 'iOS 描述文件', '匹配 Bundle ID ' + options.bundleId + ' 的未过期描述文件 ' + profiles.matching.length + ' 个，但均不包含已连接真机 UDID：' + profiles.matching.map((item) => item.name + '（' + (item.team || '?') + '）').join('；'));
        } else {
          addCheck('ios-profiles', 'ok', 'iOS 描述文件', '扫描 ' + profiles.scanned + ' 个（未过期 ' + profiles.unexpired + '）；匹配 Bundle ID ' + options.bundleId + ' 且含已连接真机 UDID 的描述文件 ' + usable.length + ' 个：' + usable.map((item) => item.name + '（team ' + (item.team || '?') + '，' + (item.matchType === 'wildcard' ? '通配' : '显式') + '，含 ' + item.matchedDevices.join('/') + '，到期 ' + (item.expiresAt || '?') + '）').join('；'));
        }
      }
      addCheck('ios-pod', tc.pod.available ? 'ok' : 'warn', 'CocoaPods', tc.pod.available ? 'pod ' + tc.pod.version : (tc.pod.error || '未找到 pod') + '；已有 Pods 产物时可尝试直接构建，新宿主接入需安装 CocoaPods');
      if (!simulators.available || simulators.error) addCheck('ios-simulator', 'warn', 'iOS 模拟器', simulators.error || '不可用');
      else if (simulators.total === 0) addCheck('ios-simulator', 'warn', 'iOS 模拟器', '没有可用模拟器设备（不影响真机验收；仅影响非真机演示）');
      else addCheck('ios-simulator', 'ok', 'iOS 模拟器', '可用 ' + simulators.total + ' 台（已启动 ' + simulators.booted + ' 台）；' + simulators.runtimes.map((runtime) => runtime.name + ' ' + runtime.deviceCount + ' 台').join('，'));
      const simApps = artifacts.filter((item) => item.id === 'ios-demo-sim-app' || item.id === 'ios-objc-sim-app');
      const existingSimApps = simApps.filter((item) => item.exists);
      addCheck('ios-artifact-sim-app', existingSimApps.length ? 'ok' : 'warn', 'iOS Demo 模拟器构建产物', existingSimApps.length
        ? '存在模拟器 .app ' + existingSimApps.length + ' 个：' + existingSimApps.map((item) => item.path + '（' + item.modifiedAt + '）').join('；')
        : '未找到 ios/demo/DerivedData 下的模拟器 .app；可按手册 §3 现场 xcodebuild');
    }
  }

  const countBy = (status) => checks.filter((check) => check.status === status).length;
  const counts = { ok: countBy('ok'), warn: countBy('warn'), fail: countBy('fail'), skip: countBy('skip') };
  const blockers = checks.filter((check) => check.status === 'fail');
  const tools = [
    { name: 'node', available: true, version: tc.node.version, path: tc.node.path, requiredFor: 'all', note: '要求 >=' + MIN_NODE.join('.') },
    { name: 'npm', available: tc.npm.available, version: tc.npm.version, path: tc.npm.path, requiredFor: 'all', note: tc.npm.available ? '' : tc.npm.error },
    { name: 'git', available: tc.git.available, version: tc.git.version, path: tc.git.path, requiredFor: 'optional', note: tc.git.available ? '' : tc.git.error },
    { name: 'java', available: tc.java.available, version: tc.java.version, path: tc.java.path, requiredFor: 'android', note: tc.java.jdk17 ? '检测到 JDK 17: ' + tc.java.jdk17 : (tc.java.available ? '' : tc.java.error) },
    { name: 'adb', available: adb.available, version: adb.version || '', path: adb.path || '', requiredFor: 'android', note: adb.available ? (adb.source ? '来源 ' + adb.source : '') : (adb.error || '') },
    { name: 'xcodebuild', available: tc.xcodebuild.available, version: tc.xcodebuild.version, path: tc.xcodebuild.path, requiredFor: 'ios', note: tc.xcodebuild.available ? '' : (process.platform === 'darwin' ? tc.xcodebuild.error : '仅 macOS') },
    { name: 'xcrun', available: tc.xcrun.available, version: tc.xcrun.version, path: tc.xcrun.path, requiredFor: 'ios', note: tc.xcrun.available ? '' : (process.platform === 'darwin' ? tc.xcrun.error : '仅 macOS') },
    { name: 'swift', available: tc.swift.available, version: tc.swift.version, path: tc.swift.path, requiredFor: 'optional', note: tc.swift.available ? '' : tc.swift.error },
    { name: 'pod', available: tc.pod.available, version: tc.pod.version, path: tc.pod.path, requiredFor: 'ios', note: tc.pod.available ? '' : tc.pod.error },
    { name: 'security', available: signing.available, version: signing.available ? '可用' : '', path: 'security', requiredFor: 'ios', note: signing.available ? '' : (process.platform === 'darwin' ? (signing.error || '') : '仅 macOS') },
  ];
  tools.forEach((tool) => { if (tool.note === null || tool.note === undefined) tool.note = ''; });

  const report = {
    schemaVersion: 1,
    generatedAt: new Date().toISOString(),
    durationMs: Date.now() - started,
    host: { platform: process.platform, release: release(), arch: arch(), node: process.version },
    repo: { root: REPO_ROOT },
    options: { target: options.target, strict: options.strict, port: options.port, bundleId: options.bundleId, targetApp: options.targetApp },
    summary: {
      status: blockers.length ? 'blocked' : 'ready',
      counts,
      blockers: blockers.map((check) => ({ id: check.id, title: check.title, detail: check.detail })),
      warningCount: counts.warn,
      strictExitCode: options.strict && blockers.length > 0 ? 1 : 0,
    },
    tools,
    android: { sdk, adb },
    ios: {
      supported: process.platform === 'darwin',
      deviceSource,
      devices: physicalDevices,
      devicectl: { available: devicectl.available, ok: devicectl.ok, error: devicectl.error, deviceCount: devicectl.devices.length },
      xctrace: { available: xctrace.available, ok: xctrace.ok, error: xctrace.error, used: xctrace.used, skipped: xctrace.skipped, deviceCount: (xctrace.devices ?? []).length },
      signing,
      provisionedProfiles: profiles,
      simulators,
    },
    port,
    artifacts,
    checks,
    nextSteps: [],
  };
  report.nextSteps = buildNextSteps(report);
  return report;
}

async function main() {
  const argv = process.argv.slice(2);
  let language;
  try {
    language = languageFromArgs(argv) ?? getLanguage();
  } catch (error) {
    console.error(error.message);
    process.exitCode = 2;
    return;
  }
  const t = (text) => translate(text, language);
  let options;
  try {
    options = parseArgs(argv);
  } catch (error) {
    console.error(t(error.message));
    console.error('');
    console.error(t(USAGE));
    process.exitCode = 2;
    return;
  }
  if (options.help) {
    console.log(t(USAGE));
    return;
  }
  let report;
  try {
    report = await collect(options);
  } catch (error) {
    // Preflight should not crash because a single probe throws; fall back to a diagnosable error output.
    console.error(t('预检执行异常: ') + String(error?.stack ?? error));
    process.exitCode = 1;
    return;
  }
  if (options.json) console.log(JSON.stringify(localizeValue(report, language), null, 2));
  else console.log(t(renderHuman(report)));
  process.exitCode = options.strict && report.summary.counts.fail > 0 ? 1 : 0;
}

await main();
