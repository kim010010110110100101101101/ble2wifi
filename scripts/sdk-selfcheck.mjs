#!/usr/bin/env node
// BLE2WiFi SDK compatibility self-check.
// Reads sdk-coverage.json (coverage matrix + selfcheck.rules) and scans host-app
// sources for supported / unsupported / localOnly / unknown BLE API usage.
// Also prints non-fatal integration hints (Android Hook / iOS Pod + imports).

import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { basename, dirname, extname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { getLanguage, languageFromArgs, localizeValue, translate } from './i18n.mjs';

process.stdout.on('error', (error) => { if (error.code === 'EPIPE') process.exit(0); });

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(SCRIPT_DIR, '..');
const DEFAULT_MANIFEST = join(REPO_ROOT, 'sdk-coverage.json');

const IOS_EXTS = new Set(['.swift', '.m', '.mm', '.h']);
const ANDROID_EXTS = new Set(['.java', '.kt']);
const STATUS_ORDER = ['unsupported', 'unknown', 'localOnly', 'supported'];
const KNOWN_FAIL_ON = new Set(['supported', 'unsupported', 'localOnly', 'unknown', 'none']);

const HELP = [
  '用法: node scripts/sdk-selfcheck.mjs [选项]',
  '',
  'BLE2WiFi 宿主 App 兼容性自检：按 sdk-coverage.json 的规则扫描 BLE API / 回调使用，',
  '报告 supported / unsupported / localOnly / unknown，并给出 Android Hook / iOS Pod 集成提示。',
  '',
  '选项:',
  '  --platform <android|ios|all>   扫描平台，默认 all',
  '  --path <file|dir>              可重复；目录递归扫描（忽略 .git/build/DerivedData/Pods 等）',
  '                                 省略时默认扫描仓库 Demo: ios/demo 与 android/demo',
  '  --json                         输出 JSON 报告（仅 stdout；退出码语义不变）',
  '  --fail-on <statuses>           逗号分隔的状态，命中即 exit 2；默认 unsupported',
  '                                 可选: unsupported,unknown,localOnly,supported,none（可重复）',
  '  --manifest <file>              覆盖清单路径，默认仓库根 sdk-coverage.json',
  '  --lang <en|zh-CN>              输出语言，默认 en（也可用 BLE2WIFI_LANG）',
  '  -h, --help                     显示本帮助',
  '',
  '退出码: 0 = 扫描完成且未命中 fail-on；1 = 用法/IO 错误；2 = 命中 fail-on 状态',
  '',
  '示例:',
  '  node scripts/sdk-selfcheck.mjs --platform all --path ios/demo --path android/demo',
  '  node scripts/sdk-selfcheck.mjs --platform android --path android/demo/src --json',
  '  node scripts/sdk-selfcheck.mjs --path app/src --fail-on unsupported,unknown'
].join('\n');

let language;
try {
  language = languageFromArgs(process.argv.slice(2)) ?? getLanguage();
} catch (error) {
  console.error('sdk-selfcheck: ' + error.message);
  process.exit(1);
}
const t = (text) => translate(text, language);

function die(message) {
  console.error('sdk-selfcheck: ' + t(message));
  process.exit(1);
}

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------

function parseArgs(argv) {
  const opts = {
    platform: 'all',
    paths: [],
    json: false,
    failOn: null,
    manifest: DEFAULT_MANIFEST,
    help: false
  };
  for (let i = 0; i < argv.length; i++) {
    const raw = argv[i];
    let name = raw;
    let inline = null;
    if (raw.startsWith('--') && raw.includes('=')) {
      const at = raw.indexOf('=');
      name = raw.slice(0, at);
      inline = raw.slice(at + 1);
    }
    const need = () => {
      if (inline !== null) return inline;
      if (i + 1 >= argv.length) die('参数缺少值: ' + name);
      return argv[++i];
    };
    if (name === '-h' || name === '--help') { opts.help = true; continue; }
    if (name === '--json') { opts.json = true; continue; }
    if (name === '--lang') { if (inline === null) i += 1; continue; }
    if (name === '--platform') { opts.platform = String(need()).toLowerCase(); continue; }
    if (name === '--path') { opts.paths.push(String(need())); continue; }
    if (name === '--manifest') { opts.manifest = String(need()); continue; }
    if (name === '--fail-on') {
      const value = String(need());
      if (!opts.failOn) opts.failOn = [];
      for (const part of value.split(',')) {
        const trimmed = part.trim();
        if (!trimmed) continue;
        const normalized = trimmed === 'localonly' ? 'localOnly' : trimmed;
        if (!KNOWN_FAIL_ON.has(normalized)) {
          die('无效 --fail-on 状态: ' + trimmed + '（可选 unsupported,unknown,localOnly,supported,none）');
        }
        opts.failOn.push(normalized);
      }
      continue;
    }
    die('未知参数: ' + raw + '\n\n' + HELP);
  }
  if (!['android', 'ios', 'all'].includes(opts.platform)) {
    die('无效 --platform: ' + opts.platform + '（可选 android|ios|all）');
  }
  return opts;
}

const opts = parseArgs(process.argv.slice(2));
if (opts.help) { console.log(t(HELP)); process.exit(0); }

// ---------------------------------------------------------------------------
// Manifest
// ---------------------------------------------------------------------------

let manifest;
try {
  manifest = JSON.parse(readFileSync(opts.manifest, 'utf8'));
} catch (error) {
  die('无法读取 manifest ' + opts.manifest + ': ' + error.message);
}
if (!manifest || manifest.version !== 1 || !manifest.selfcheck || !Array.isArray(manifest.selfcheck.rules)) {
  die('manifest 结构不符合预期（需要 version=1 与 selfcheck.rules）: ' + opts.manifest);
}
const selfcheck = manifest.selfcheck;
const platformsWanted = opts.platform === 'all' ? ['ios', 'android'] : [opts.platform];

let failOn = opts.failOn;
if (!failOn || failOn.length === 0) {
  failOn = Array.isArray(selfcheck.defaultFailOn) ? selfcheck.defaultFailOn.slice() : ['unsupported'];
}
failOn = [...new Set(failOn.filter((s) => s !== 'none'))];
const failOnSet = new Set(failOn);

// ---------------------------------------------------------------------------
// File discovery
// ---------------------------------------------------------------------------

const ignoreDirs = new Set(selfcheck.ignoreDirectories || []);
const configNames = new Set(selfcheck.configFileNames || []);
const configSuffixes = selfcheck.configFileSuffixes || [];

function isConfigName(name) {
  if (configNames.has(name)) return true;
  return configSuffixes.some((suffix) => name.endsWith(suffix));
}

function platformOfExt(ext) {
  if (IOS_EXTS.has(ext)) return 'ios';
  if (ANDROID_EXTS.has(ext)) return 'android';
  return null;
}

function displayPath(abs) {
  const rel = relative(process.cwd(), abs);
  if (rel && rel !== '..' && !rel.startsWith('..' + sep)) return rel.split(sep).join('/');
  return abs.split(sep).join('/');
}

const defaultPaths = {
  all: ['ios/demo', 'android/demo'],
  ios: ['ios/demo'],
  android: ['android/demo']
};

const targets = opts.paths.length > 0
  ? opts.paths.map((p) => resolve(process.cwd(), p))
  : defaultPaths[opts.platform].map((p) => join(REPO_ROOT, p));

for (const target of targets) {
  if (!existsSync(target)) die('路径不存在: ' + displayPath(target));
}

const codeFiles = [];   // { abs, platform, ext }
const configFiles = []; // { abs, name, text }
const warnings = [];

function addExplicitFile(abs) {
  const name = basename(abs);
  const ext = extname(name).toLowerCase();
  const platform = platformOfExt(ext);
  if (platform) {
    codeFiles.push({ abs, platform, ext });
  } else if (isConfigName(name)) {
    configFiles.push({ abs, name, text: safeRead(abs) });
  } else {
    warnings.push('跳过不支持的文件类型: ' + displayPath(abs));
  }
}

function safeRead(abs) {
  try { return readFileSync(abs, 'utf8'); }
  catch (error) { warnings.push('无法读取 ' + displayPath(abs) + ': ' + error.message); return ''; }
}

function walk(abs) {
  let stat;
  try { stat = statSync(abs); }
  catch (error) { warnings.push('无法访问 ' + displayPath(abs) + ': ' + error.message); return; }
  if (stat.isFile()) { addExplicitFile(abs); return; }
  if (!stat.isDirectory()) return;
  let entries;
  try { entries = readdirSync(abs, { withFileTypes: true }); }
  catch (error) { warnings.push('无法读取目录 ' + displayPath(abs) + ': ' + error.message); return; }
  entries.sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    const child = join(abs, entry.name);
    if (entry.isDirectory()) {
      if (ignoreDirs.has(entry.name)) continue;
      walk(child);
    } else if (entry.isFile()) {
      const ext = extname(entry.name).toLowerCase();
      const platform = platformOfExt(ext);
      if (platform) codeFiles.push({ abs: child, platform, ext });
      else if (isConfigName(entry.name)) configFiles.push({ abs: child, name: entry.name, text: safeRead(child) });
    }
  }
}

for (const target of targets) walk(target);

const eligibleCode = codeFiles.filter((f) => platformsWanted.includes(f.platform));
const skippedByPlatform = codeFiles.length - eligibleCode.length;

if (eligibleCode.length === 0 && configFiles.length === 0) {
  die('没有可扫描文件（支持 .swift/.m/.mm/.h/.java/.kt 与 Podfile/gradle/Info.plist/AndroidManifest 等配置）。请检查 --path。');
}

// ---------------------------------------------------------------------------
// Comment / string stripping (keeps offsets + line numbers)
// ---------------------------------------------------------------------------

function stripSource(text) {
  const code = [];
  const bare = [];
  const n = text.length;
  let i = 0;
  const copy = (value, bareValue) => { code.push(value); bare.push(bareValue === undefined ? value : bareValue); };
  while (i < n) {
    const c = text[i];
    const d = text[i + 1];
    if (c === '/' && d === '/') {
      while (i < n && text[i] !== '\n') { copy(' '); i++; }
      continue;
    }
    if (c === '/' && d === '*') {
      copy(' '); copy(' '); i += 2;
      while (i < n && !(text[i] === '*' && text[i + 1] === '/')) {
        if (text[i] === '\n') copy('\n'); else copy(' ');
        i++;
      }
      if (i < n) { copy(' '); copy(' '); i += 2; }
      continue;
    }
    if (c === '"' || c === "'") {
      const triple = text.startsWith('"""', i);
      const quote = triple ? '"""' : c;
      for (const q of quote) copy(q);
      i += quote.length;
      while (i < n) {
        if (text[i] === '\\') {
          copy(text[i], ' '); i++;
          if (i < n) {
            if (text[i] === '\n') copy('\n'); else copy(text[i], ' ');
            i++;
          }
          continue;
        }
        if (text.startsWith(quote, i)) {
          for (const q of quote) copy(q);
          i += quote.length;
          break;
        }
        if (text[i] === '\n') copy('\n'); else copy(text[i], ' ');
        i++;
      }
      continue;
    }
    copy(c);
    i++;
  }
  return { code: code.join(''), bare: bare.join('') };
}

function buildLineStarts(text) {
  const starts = [0];
  for (let i = 0; i < text.length; i++) if (text[i] === '\n') starts.push(i + 1);
  return starts;
}

function lineIndexAt(starts, index) {
  let lo = 0;
  let hi = starts.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (starts[mid] <= index) lo = mid; else hi = mid - 1;
  }
  return lo;
}

function locate(text, starts, index) {
  const lineIndex = lineIndexAt(starts, index);
  const lineStart = starts[lineIndex];
  let lineEnd = text.indexOf('\n', lineStart);
  if (lineEnd < 0) lineEnd = text.length;
  const rawLine = text.slice(lineStart, lineEnd);
  return {
    line: lineIndex + 1,
    column: index - lineStart + 1,
    snippet: rawLine.trim().slice(0, 200)
  };
}

// ---------------------------------------------------------------------------
// Rule matching
// ---------------------------------------------------------------------------

const rulesByPlatform = { ios: [], android: [] };
for (const rule of selfcheck.rules) {
  if (!rule || !rule.id || !rule.platform || !rule.status || !Array.isArray(rule.patterns)) {
    die('selfcheck.rules 条目结构无效: ' + JSON.stringify(rule).slice(0, 120));
  }
  let regexes;
  try {
    regexes = rule.patterns.map((p) => new RegExp(p, 'g'));
  } catch (error) {
    die('规则 ' + rule.id + ' 的 pattern 无效: ' + error.message);
  }
  rulesByPlatform[rule.platform].push(Object.assign({}, rule, { regexes }));
}

const files = [];
for (const f of eligibleCode) {
  let text;
  try { text = readFileSync(f.abs, 'utf8'); }
  catch (error) { die('无法读取 ' + displayPath(f.abs) + ': ' + error.message); }
  const stripped = stripSource(text);
  files.push({
    abs: f.abs,
    platform: f.platform,
    rel: displayPath(f.abs),
    text,
    code: stripped.code,
    bare: stripped.bare,
    lineStarts: buildLineStarts(text)
  });
}

const findings = [];
const seen = new Set();

function addFinding(finding) {
  findings.push(finding);
}

for (const file of files) {
  const rules = rulesByPlatform[file.platform] || [];
  for (const rule of rules) {
    // Default: match comment-free code with string literals blanked out (no false hits from logs).
    // Rules with matchInStrings: true (e.g. getSystemService("bluetooth")) read the code text as-is.
    const target = rule.matchInStrings ? file.code : file.bare;
    for (const regex of rule.regexes) {
      regex.lastIndex = 0;
      let match;
      while ((match = regex.exec(target)) !== null) {
        if (match[0].length === 0) { regex.lastIndex++; continue; }
        const at = locate(file.text, file.lineStarts, match.index);
        const dedupe = rule.id + '|' + file.abs + '|' + at.line;
        if (seen.has(dedupe)) continue;
        seen.add(dedupe);
        addFinding({
          platform: file.platform,
          status: rule.status,
          rule: rule.id,
          kind: rule.kind || 'api',
          label: rule.label,
          matched: match[0].trim().slice(0, 120),
          file: file.rel,
          line: at.line,
          column: at.column,
          snippet: at.snippet,
          advice: rule.advice || '',
          source: rule.source || null
        });
      }
    }
  }

  const unknownCfg = selfcheck.unknown && selfcheck.unknown[file.platform];
  if (unknownCfg && unknownCfg.pattern) {
    const known = new Set(unknownCfg.knownSymbols || []);
    const regex = new RegExp(unknownCfg.pattern, 'g');
    let match;
    while ((match = regex.exec(file.bare)) !== null) {
      const token = match[0];
      if (!token || known.has(token)) continue;
      const at = locate(file.text, file.lineStarts, match.index);
      const dedupe = 'unknown-token|' + token + '|' + file.abs + '|' + at.line;
      if (seen.has(dedupe)) continue;
      seen.add(dedupe);
      addFinding({
        platform: file.platform,
        status: 'unknown',
        rule: 'unknown-token',
        kind: 'token',
        label: token,
        matched: token,
        file: file.rel,
        line: at.line,
        column: at.column,
        snippet: at.snippet,
        advice: unknownCfg.advice || '',
        source: null
      });
    }
  }
}

findings.sort((a, b) => {
  const fileCmp = a.file.localeCompare(b.file);
  if (fileCmp !== 0) return fileCmp;
  if (a.line !== b.line) return a.line - b.line;
  const statusCmp = STATUS_ORDER.indexOf(a.status) - STATUS_ORDER.indexOf(b.status);
  if (statusCmp !== 0) return statusCmp;
  return a.rule.localeCompare(b.rule);
});

// ---------------------------------------------------------------------------
// Integration hints (never affect exit code)
// ---------------------------------------------------------------------------

function lineAtText(text, index) {
  return buildLineStarts(text).length ? lineIndexAt(buildLineStarts(text), index) + 1 : 1;
}

function firstMatch(text, regex) {
  const re = new RegExp(regex.source, regex.flags.replace('g', ''));
  const m = re.exec(text);
  if (!m) return null;
  return { index: m.index, text: m[0], match: m };
}

function filesBySuffix(list, predicate) {
  return list.filter((f) => predicate(f.name || basename(f.abs)));
}

const configRecords = configFiles.map((c) => ({
  abs: c.abs,
  rel: displayPath(c.abs),
  name: c.name,
  text: c.text || ''
}));

const hints = [];

function addHint(hint) {
  hints.push(Object.assign({ platform: hint.platform, id: hint.id, status: hint.status }, hint));
}

function hintFromMatch(hint, file, text, match) {
  const starts = buildLineStarts(text);
  hint.file = file.rel;
  hint.line = lineIndexAt(starts, match.index) + 1;
  hint.snippet = text.slice(starts[hint.line - 1], (text.indexOf('\n', starts[hint.line - 1]) < 0 ? text.length : text.indexOf('\n', starts[hint.line - 1]))).trim().slice(0, 200);
  addHint(hint);
}

function scanIntegration() {
  const iosCode = files.filter((f) => f.platform === 'ios');
  const androidCode = files.filter((f) => f.platform === 'android');
  const podfiles = configRecords.filter((f) => f.name === 'Podfile');
  const gradles = configRecords.filter((f) => f.name.endsWith('.gradle') || f.name.endsWith('.gradle.kts'));
  const gradleProps = configRecords.filter((f) => f.name === 'gradle.properties');
  const manifests = configRecords.filter((f) => f.name === 'AndroidManifest.xml');
  const infoPlists = configRecords.filter((f) => f.name === 'Info.plist');
  const xcodeConfigs = configRecords.filter((f) => f.name.endsWith('.pbxproj') || f.name.endsWith('.xcconfig'));

  if (platformsWanted.includes('ios')) {
    // --- presence ---
    let foundPod = null;
    for (const pod of podfiles) {
      const m = firstMatch(pod.text, /^[ \t]*pod[ \t]+['"]BLE2WiFi(?:\/[^'"]*)?['"]/m);
      if (m) { foundPod = { pod, m }; break; }
    }
    if (foundPod) {
      hintFromMatch({
        platform: 'ios', id: 'ios-podfile', status: 'found',
        message: 'Podfile 已声明 BLE2WiFi pod',
        advice: "确认仅在 Debug 接入：:configurations => ['Debug']"
      }, foundPod.pod, foundPod.pod.text, foundPod.m);
    } else if (podfiles.length === 0) {
      addHint({ platform: 'ios', id: 'ios-podfile', status: 'info', message: '未扫描到 Podfile（可能不在 --path 范围）；无法确认 Pod 声明' });
    } else {
      addHint({ platform: 'ios', id: 'ios-podfile', status: 'missing', message: 'Podfile 未发现 BLE2WiFi pod 声明', advice: "添加 pod 'BLE2WiFi', :path => '../ble2wifi/ios/sdk', :configurations => ['Debug']" });
    }

    let foundSwiftImport = null;
    let foundObjcImport = null;
    let foundCondition = null;
    let foundConfigure = null;
    let foundObjcCompatHeader = null;
    let foundWs = null;
    let foundAllowInsecure = null;
    for (const f of iosCode) {
      if (!foundSwiftImport) { const m = firstMatch(f.code, /^[ \t]*import[ \t]+BLE2WiFi\b/m); if (m) foundSwiftImport = { f, m }; }
      if (!foundObjcImport) { const m = firstMatch(f.code, /(?:^[ \t]*@import[ \t]+BLE2WiFi\b|^[ \t]*#import[ \t]+<BLE2WiFi\/)/m); if (m) foundObjcImport = { f, m }; }
      if (!foundCondition) { const m = firstMatch(f.text, /#[ \t]*(?:if|ifdef|ifndef|elif)\b[^\n]*\bBLE2WIFI\b/); if (m) foundCondition = { f, m }; }
      if (!foundConfigure) { const m = firstMatch(f.code, /BLE2WiFiConfiguration[ \t]*\.[ \t]*configure[ \t]*\(|configureWithURL[ \t]*:|configureWithEndpoint[ \t]*:|ObjectiveCBridge[ \t]*\.[ \t]*configure/); if (m) foundConfigure = { f, m }; }
      if (!foundObjcCompatHeader) { const m = firstMatch(f.code, /#import[ \t]+[<"](?:BLE2WiFi\/|BLEMode\.h|[^"\n]*BLEMode\.h)/); if (m) foundObjcCompatHeader = { f, m }; }
      if (!foundWs) { const m = firstMatch(f.text, /ws:\/\//); if (m) foundWs = { f, m }; }
      if (!foundAllowInsecure) { const m = firstMatch(f.code, /allowInsecure[ \t]*:[ \t]*true/); if (m) foundAllowInsecure = { f, m }; }
    }
    if (foundSwiftImport) {
      hintFromMatch({ platform: 'ios', id: 'ios-swift-import', status: 'found', message: 'Swift 已 import BLE2WiFi' }, foundSwiftImport.f, foundSwiftImport.f.code, foundSwiftImport.m);
    }
    if (foundObjcImport) {
      hintFromMatch({ platform: 'ios', id: 'ios-objc-import', status: 'found', message: 'Objective-C 已导入 BLE2WiFi 模块头' }, foundObjcImport.f, foundObjcImport.f.code, foundObjcImport.m);
    }
    if (foundCondition) {
      hintFromMatch({ platform: 'ios', id: 'ios-compile-condition', status: 'found', message: '发现 BLE2WIFI 条件编译（#if BLE2WIFI）' }, foundCondition.f, foundCondition.f.text, foundCondition.m);
    }
    if (foundConfigure) {
      hintFromMatch({ platform: 'ios', id: 'ios-configure', status: 'found', message: '发现 BLE2WiFi WS 配置调用' }, foundConfigure.f, foundConfigure.f.code, foundConfigure.m);
    }

    let foundXcodeCond = null;
    for (const f of xcodeConfigs) {
      const m = firstMatch(f.text, /\bBLE2WIFI\b/);
      if (m) { foundXcodeCond = { f, m }; break; }
    }
    if (foundXcodeCond) {
      hintFromMatch({ platform: 'ios', id: 'ios-xcode-condition', status: 'found', message: 'Xcode 构建配置中出现 BLE2WIFI 编译条件' }, foundXcodeCond.f, foundXcodeCond.f.text, foundXcodeCond.m);
    }

    let foundPlist = null;
    for (const f of infoPlists) {
      const m = firstMatch(f.text, /NSLocalNetworkUsageDescription/);
      if (m) { foundPlist = { f, m }; break; }
    }
    if (foundPlist) {
      hintFromMatch({ platform: 'ios', id: 'ios-local-network', status: 'found', message: 'Info.plist 已声明 NSLocalNetworkUsageDescription' }, foundPlist.f, foundPlist.f.text, foundPlist.m);
    } else if (infoPlists.length > 0) {
      addHint({ platform: 'ios', id: 'ios-local-network', status: 'missing', message: 'Info.plist 未发现 NSLocalNetworkUsageDescription', advice: 'iOS 14+ 真机局域网连接必须声明该 key（CocoaPods 不会自动添加）' });
    }

    // --- missing / advisory heuristics (only when iOS code was scanned) ---
    if (iosCode.length > 0) {
      if (!foundCondition && !foundSwiftImport) {
        addHint({ platform: 'ios', id: 'ios-swift-optin', status: 'missing', message: '未发现 #if BLE2WIFI 或 import BLE2WiFi：仅添加 Pod 不会接管 CoreBluetooth', advice: 'Swift 用 #if BLE2WIFI 选择 import BLE2WiFi；ObjC 用 BLE2WIFI=1 + 兼容头。' });
      } else if (foundCondition && !foundSwiftImport) {
        addHint({ platform: 'ios', id: 'ios-swift-import', status: 'missing', message: '发现 #if BLE2WIFI 但未发现 import BLE2WiFi', advice: '在 #if BLE2WIFI 分支 import BLE2WiFi。' });
      } else if (foundSwiftImport && !foundCondition) {
        addHint({ platform: 'ios', id: 'ios-compile-condition', status: 'missing', message: '发现 import BLE2WiFi 但未发现 #if BLE2WIFI 条件编译', advice: '仅 Debug 接入时建议用 #if BLE2WIFI 条件导入，Release 回退 CoreBluetooth。' });
      }
      if (!foundConfigure) {
        addHint({ platform: 'ios', id: 'ios-configure', status: 'missing', message: '未发现 BLE2WiFiConfiguration.configure(...) / BLE2WiFiBridge configure...', advice: '创建 CBCentralManager 之前必须配置 WS 地址。' });
      }
      for (const f of iosCode) {
        if (!f.rel.endsWith('.m') && !f.rel.endsWith('.mm')) continue;
        if (!/\bCBCentralManager\b|\bCBPeripheral\b/.test(f.code)) continue;
        if (/#import[ \t]+[<"](?:BLE2WiFi\/|BLEMode\.h|[^"\n]*BLEMode\.h)/.test(f.code)) continue;
        const m = firstMatch(f.code, /\bCBCentralManager\b|\bCBPeripheral\b/);
        if (m) {
          hintFromMatch({ platform: 'ios', id: 'ios-objc-compat-header', status: 'missing', message: 'ObjC 文件使用 CoreBluetooth 类型但未导入 BLE2WiFi 兼容头', advice: '在需要切换的 .m 文件导入兼容头（Demo 的 BLEMode.h）；仅添加 Pod 不会自动接管。' }, f, f.code, m);
          break;
        }
      }
      if (foundWs && !foundAllowInsecure) {
        hintFromMatch({ platform: 'ios', id: 'ios-allow-insecure', status: 'warning', message: '源码出现 ws://，但未发现 allowInsecure: true', advice: '明文 ws:// 必须在 configure(...) 传 allowInsecure: true。' }, foundWs.f, foundWs.f.text, foundWs.m);
      }
    }
  }

  if (platformsWanted.includes('android')) {
    let foundHook = null;
    let foundDep = null;
    let foundPackages = null;
    for (const f of gradles) {
      if (!foundHook) { const m = firstMatch(f.text, /dev\.ble2wifi\.hook/); if (m) foundHook = { f, m }; }
      if (!foundDep) { const m = firstMatch(f.text, /dev\.ble2wifi:runtime/); if (m) foundDep = { f, m }; }
    }
    for (const f of gradleProps) {
      const m = firstMatch(f.text, /ble2wifi\.packages[ \t]*[=:][ \t]*(\S+)/);
      if (m) { foundPackages = { f, m }; break; }
    }
    if (foundHook) hintFromMatch({ platform: 'android', id: 'android-hook-plugin', status: 'found', message: '已发现 dev.ble2wifi.hook Gradle 插件' }, foundHook.f, foundHook.f.text, foundHook.m);
    if (foundDep) hintFromMatch({ platform: 'android', id: 'android-runtime-dep', status: 'found', message: '已发现 dev.ble2wifi:runtime 依赖' }, foundDep.f, foundDep.f.text, foundDep.m);
    if (foundPackages) hintFromMatch({ platform: 'android', id: 'android-packages', status: 'found', message: 'ble2wifi.packages = ' + foundPackages.m.match[1] }, foundPackages.f, foundPackages.f.text, foundPackages.m);

    if (gradles.length === 0) {
      addHint({ platform: 'android', id: 'android-gradle', status: 'info', message: '未扫描到 Gradle 构建文件（可能不在 --path 范围）；无法确认 Hook 插件/依赖' });
    } else {
      if (!foundHook) addHint({ platform: 'android', id: 'android-hook-plugin', status: 'missing', message: 'Gradle 文件未发现 dev.ble2wifi.hook 插件', advice: "App 模块 plugins 添加 id 'dev.ble2wifi.hook' version '0.1.1'" });
      if (!foundDep) addHint({ platform: 'android', id: 'android-runtime-dep', status: 'missing', message: 'Gradle 文件未发现 dev.ble2wifi:runtime 依赖', advice: "debugImplementation 'dev.ble2wifi:runtime:0.1.1'" });
    }
    if (gradleProps.length === 0) {
      if (gradles.length > 0) addHint({ platform: 'android', id: 'android-packages', status: 'info', message: '未扫描到 gradle.properties；无法确认 ble2wifi.packages' });
    } else if (!foundPackages) {
      addHint({ platform: 'android', id: 'android-packages', status: 'missing', message: 'gradle.properties 未发现 ble2wifi.packages', advice: '设置 ble2wifi.packages=<宿主 BLE 源码包前缀>（逗号分隔），否则 Hook 不插桩。' });
    }

    let foundConfigure = null;
    let foundClassService = null;
    let foundWs = null;
    let foundCleartext = null;
    let foundLocalNetwork = null;
    for (const f of androidCode) {
      if (!foundConfigure) { const m = firstMatch(f.code, /BridgeBle[ \t]*\.[ \t]*configure[ \t]*\(/); if (m) foundConfigure = { f, m }; }
      if (!foundClassService) { const m = firstMatch(f.code, /getSystemService[ \t]*\([ \t]*BluetoothManager\.class[ \t]*\)/); if (m) foundClassService = { f, m }; }
      if (!foundWs) { const m = firstMatch(f.text, /ws:\/\//); if (m) foundWs = { f, m }; }
    }
    for (const f of manifests) {
      if (!foundCleartext) { const m = firstMatch(f.text, /usesCleartextTraffic[ \t]*=[ \t]*"true"/); if (m) foundCleartext = { f, m }; }
      if (!foundLocalNetwork) { const m = firstMatch(f.text, /ACCESS_LOCAL_NETWORK/); if (m) foundLocalNetwork = { f, m }; }
    }
    if (foundConfigure) hintFromMatch({ platform: 'android', id: 'android-configure', status: 'found', message: '发现 BridgeBle.configure(...) 调用' }, foundConfigure.f, foundConfigure.f.code, foundConfigure.m);
    else if (androidCode.length > 0) addHint({ platform: 'android', id: 'android-configure', status: 'missing', message: '未发现 BridgeBle.configure(...) 调用', advice: 'Debug 启动代码需在主线程、扫描前调用 BridgeBle.configure(url, bearerToken, allowInsecure)。' });

    if (foundClassService) hintFromMatch({ platform: 'android', id: 'android-class-system-service', status: 'found', message: '发现 getSystemService(BluetoothManager.class)（Hook 可改写）' }, foundClassService.f, foundClassService.f.code, foundClassService.m);
    if (foundCleartext) hintFromMatch({ platform: 'android', id: 'android-cleartext', status: 'found', message: 'Manifest 已允许 usesCleartextTraffic="true"' }, foundCleartext.f, foundCleartext.f.text, foundCleartext.m);
    if (foundLocalNetwork) hintFromMatch({ platform: 'android', id: 'android-local-network', status: 'found', message: 'Manifest 声明了 ACCESS_LOCAL_NETWORK' }, foundLocalNetwork.f, foundLocalNetwork.f.text, foundLocalNetwork.m);
    if (foundWs && !foundCleartext && manifests.length > 0) {
      hintFromMatch({ platform: 'android', id: 'android-cleartext', status: 'warning', message: '源码出现 ws://，但 manifest 未发现 usesCleartextTraffic="true"', advice: 'Android 9+ 会阻断明文 ws://；在 Debug manifest 允许明文或改用 wss://。' }, foundWs.f, foundWs.f.text, foundWs.m);
    }
  }
}

scanIntegration();

// ---------------------------------------------------------------------------
// Report
// ---------------------------------------------------------------------------

const counts = { supported: 0, unsupported: 0, localOnly: 0, unknown: 0 };
for (const f of findings) counts[f.status] = (counts[f.status] || 0) + 1;
const hintCounts = { found: 0, missing: 0, warning: 0, info: 0 };
for (const h of hints) hintCounts[h.status] = (hintCounts[h.status] || 0) + 1;
const failing = findings.filter((f) => failOnSet.has(f.status));
const failed = failing.length > 0;
const exitCode = failed ? 2 : 0;

const codeCounts = { ios: 0, android: 0 };
for (const f of files) codeCounts[f.platform]++;

const report = {
  schema: 'ble2wifi-sdk-selfcheck/v1',
  manifestVersion: manifest.version,
  manifest: displayPath(opts.manifest),
  generatedAt: new Date().toISOString(),
  platform: opts.platform,
  failOn,
  paths: targets.map(displayPath),
  summary: {
    filesScanned: files.length,
    codeFiles: codeCounts,
    configFiles: configRecords.length,
    skippedByPlatform,
    findings: counts,
    integrationHints: hintCounts,
    failed,
    exitCode
  },
  findings,
  integration: hints,
  warnings
};

if (opts.json) {
  process.stdout.write(JSON.stringify(localizeValue(report, language), null, 2) + '\n');
  process.exitCode = exitCode;
} else {

const out = [];
out.push('BLE2WiFi SDK selfcheck  ·  manifest v' + manifest.version + '  ·  platform=' + opts.platform + '  ·  fail-on=' + (failOn.length ? failOn.join(',') : 'none'));
out.push('路径: ' + targets.map(displayPath).join(', '));
out.push('扫描: ' + files.length + ' 个源码文件 (ios ' + codeCounts.ios + ', android ' + codeCounts.android + '), ' + configRecords.length + ' 个配置文件' + (skippedByPlatform ? ', 跳过其它平台 ' + skippedByPlatform + ' 个' : ''));
out.push('结果: supported ' + counts.supported + ' · unsupported ' + counts.unsupported + ' · localOnly ' + counts.localOnly + ' · unknown ' + counts.unknown + '  =>  ' + (failed ? 'FAIL (exit 2)' : 'PASS (exit 0)'));
out.push('');

for (const status of STATUS_ORDER) {
  const list = findings.filter((f) => f.status === status);
  out.push('── ' + status.toUpperCase() + ' (' + list.length + ') ──');
  if (list.length === 0) {
    out.push(status === 'unsupported' ? '  未发现明确不支持 / 不会生效的 API。' : '  （无）');
  } else {
    for (const f of list) {
      if (status === 'supported') {
        // Many supported hits: list file:line + match + advice on one line to keep the text report readable.
        out.push('  [' + f.platform + '] ' + f.file + ':' + f.line + ':' + f.column + '  ' + f.label + (f.advice ? '  — ' + f.advice : ''));
        continue;
      }
      out.push('  [' + f.platform + '] ' + f.file + ':' + f.line + ':' + f.column + '  ' + f.label);
      out.push('      匹配: ' + f.matched + '  · 规则: ' + f.rule);
      if (f.advice) out.push('      建议: ' + f.advice);
      out.push('      源码: ' + f.snippet);
    }
  }
  out.push('');
}

out.push('── INTEGRATION HINTS (' + hints.length + ', 仅提示，不影响退出码) ──');
if (hints.length === 0) out.push('  （无）');
for (const h of hints) {
  const where = h.file ? '  ' + h.file + (h.line ? ':' + h.line : '') : '';
  out.push('  [' + h.status + '] ' + h.platform + where + '  ' + h.message);
  if (h.advice) out.push('      建议: ' + h.advice);
}
out.push('');
if (warnings.length > 0) {
  out.push('── WARNINGS (' + warnings.length + ') ──');
  for (const w of warnings) out.push('  ' + w);
  out.push('');
}
out.push(failed
  ? 'FAIL: 命中 --fail-on 状态 ' + [...new Set(failing.map((f) => f.status))].join(',') + '（' + failing.length + ' 项）'
  : 'PASS: 未命中 --fail-on 状态 ' + (failOn.length ? failOn.join(',') : 'none'));

  process.stdout.write(t(out.join('\n')) + '\n');
  process.exitCode = exitCode;
}
