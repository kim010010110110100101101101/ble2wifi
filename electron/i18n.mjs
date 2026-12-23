// Electron main-process language state and IPC-boundary localization.
// English is the default. Electron modules keep their Chinese diagnostic source strings and
// main.mjs translates them at the IPC boundary (plus native dialog / console diagnostics) with
// the Electron catalog in ./i18n-messages.mjs. zh-CN returns the Chinese source text unchanged.
import {
  getLanguage as sharedGetLanguage,
  setLanguage as sharedSetLanguage,
  normalizeLanguage,
  translate as translateShared,
} from 'ble2wifi-simulator/i18n.mjs';
import { enMessages } from './i18n-messages.mjs';

export { normalizeLanguage };
export { enMessages };

const CJK = /[\u3400-\u9fff]/;

// Electron-owned messages with interpolated values are matched as whole templates so the
// English word order stays natural and interpolated user data is never translated.
const messageTemplates = [
  [/^规则 · 第 (\d+) 行$/, (match) => `Rule · line ${match[1]}`],
  [/^第 (\d+) 行的 Req 缺少 Ans$/, (match) => `Line ${match[1]}: Req is missing Ans`],
  [/^第 (\d+) 行：(.+)$/s, (match, language) => `Line ${match[1]}: ${translate(match[2], language)}`],
  [/^单条规则最多 (\d+) 条响应$/, (match) => `A rule can have at most ${match[1]} responses`],
  [/^分组最多支持 (\d+) 级$/, (match) => `Groups support at most ${match[1]} levels`],
  [/^最多 (\d+) 条规则$/, (match) => `At most ${match[1]} rules`],
  [/^最多 (\d+) 个分组$/, (match) => `At most ${match[1]} groups`],
  [/^「(.+)」有 (\d+) 处无法解析的指令，顺序场景不能跳过；请检查动态控制标记或 Req\/Ans 格式$/,
    (match) => `"${match[1]}" has ${match[2]} unparseable instructions that cannot be skipped in sequence mode; check dynamic control markers or Req/Ans formatting`],
  [/^「(.+)」缺少文本内容$/, (match) => `"${match[1]}" is missing text content`],
  [/^「(.+)」的文件类型无效$/, (match) => `"${match[1]}" has an invalid file type`],
  [/^「(.+)」缺少 \[BASIC SETTING\] 工装文件头$/, (match) => `"${match[1]}" is missing the [BASIC SETTING] tooling file header`],
  [/^一级分组内已有同名文本「(.+)」$/, (match) => `The root group already contains a text named "${match[1]}"`],
  [/^「(.+)」：(.+)$/s, (match, language) => `"${match[1]}": ${translate(match[2], language)}`],
  [/^第 (\d+) 行的分组名称格式无效$/, (match) => `Invalid group name format on line ${match[1]}`],
  [/^第 (\d+) 行的 Group 后需要 Match 和 Response$/, (match) => `The Group on line ${match[1]} must be followed by Match and Response`],
  [/^已保留完整工装文本，可回放 (\d+) 条静态请求。$/, (match) => `Kept the complete tooling text; ${match[1]} static requests can be replayed.`],
  [/^规则文件必须为 1 字节至 ([\d.]+) MiB$/, (match) => `The rules file must be between 1 byte and ${match[1]} MiB`],
  [/^Mock JSON 格式错误：(.+)$/s, (match, language) => `Invalid Mock JSON: ${translate(match[1], language)}`],
];

function fromTemplate(text, language) {
  for (const [pattern, render] of messageTemplates) {
    const match = pattern.exec(text);
    if (match) return render(match, language);
  }
  return undefined;
}

export function getLanguage() {
  return sharedGetLanguage();
}

export function setLanguage(language) {
  return sharedSetLanguage(language);
}

// Translate Chinese diagnostic text to the current (or explicit) language. English is the
// default output; zh-CN returns the Chinese source text. The shared simulator catalog is
// applied too, so simulator Error messages are covered at the same IPC boundary.
export function translate(text, language = getLanguage()) {
  if (typeof text !== 'string' || !text || language === 'zh-CN' || !CJK.test(text)) return text;
  const templated = fromTemplate(text, language);
  if (templated !== undefined) return templated;
  return translateShared(text, language, enMessages);
}

// Copy an Error without mutating it, translating only its message. Machine-readable fields such
// as code and gattStatus stay intact so unchanged error handling keeps working.
export function localizeError(error, language = getLanguage()) {
  if (error === undefined || error === null) return error;
  if (typeof error === 'string') return translate(error, language);
  if (!(error instanceof Error)) return error;
  const localized = new Error(translate(error.message, language), { cause: error.cause });
  if (error.name && error.name !== 'Error') localized.name = error.name;
  for (const key of Object.keys(error)) {
    if (key === 'message' || key === 'stack' || key === 'cause' || key === 'name') continue;
    localized[key] = error[key];
  }
  return localized;
}

export function localizeErrorMessage(error, language = getLanguage()) {
  const localized = localizeError(error, language);
  if (localized instanceof Error) return localized.message;
  if (localized === undefined || localized === null) return '';
  return String(localized);
}

// Only backend-generated diagnostics are translated here. Mock content, device profile data,
// names, user input and protocol fields pass through untouched.
function localizeTrafficFrame(frame, language) {
  if (!frame || typeof frame !== 'object') return frame;
  const next = { ...frame };
  for (const field of ['reason', 'fallback', 'error']) {
    if (typeof frame[field] === 'string') next[field] = translate(frame[field], language);
  }
  if (typeof frame.summary === 'string' && generatedSummary(frame)) {
    next.summary = translate(frame.summary, language);
  }
  return next;
}

function generatedSummary(frame) {
  if (frame.summary === '设备状态手动更新') return true;
  if (['mock.miss', 'behavior.error', 'http.rejected', 'ws.rejected'].includes(frame.action)) return true;
  return /^\d+ B 指令体$/.test(frame.summary);
}

export function localizeSnapshot(snapshot, language = getLanguage()) {
  if (!snapshot || typeof snapshot !== 'object') return snapshot;
  const next = { ...snapshot };
  if (typeof next.deviceWarning === 'string') next.deviceWarning = translate(next.deviceWarning, language);
  if (next.history && typeof next.history === 'object') {
    next.history = { ...next.history };
    if (typeof next.history.warning === 'string') next.history.warning = translate(next.history.warning, language);
  }
  if (Array.isArray(next.traffic)) next.traffic = next.traffic.map((frame) => localizeTrafficFrame(frame, language));
  return next;
}

export function localizeMockConfig(config, language = getLanguage()) {
  if (!config || typeof config !== 'object' || Array.isArray(config)) return config;
  if (typeof config.warning !== 'string') return config;
  return { ...config, warning: translate(config.warning, language) };
}

export function localizeDeviceLibrary(library, language = getLanguage()) {
  if (!library || typeof library !== 'object' || Array.isArray(library)) return library;
  const next = { ...library };
  for (const field of ['warning', 'error', 'deviceWarning']) {
    if (typeof next[field] === 'string') next[field] = translate(next[field], language);
  }
  return next;
}

export function localizeWarningResult(value, language = getLanguage()) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || typeof value.warning !== 'string') return value;
  return { ...value, warning: translate(value.warning, language) };
}

// Localize the diagnostic fields of the values returned by known actions. Everything else is
// returned by reference, so success values and their shapes do not change.
export function localizeActionValue(action, value, language = getLanguage()) {
  if (value === null || value === undefined) return value;
  if (action === 'mockConfig') return localizeMockConfig(value, language);
  if (action === 'deviceLibrary') return localizeDeviceLibrary(value, language);
  if (action === 'importMock') return localizeWarningResult(value, language);
  return value;
}

// Native unsaved-changes prompt (buttons, title and detail) follows the active language.
export function unsavedChangesDialog(language = getLanguage()) {
  return {
    type: 'warning',
    buttons: [translate('继续编辑', language), translate('放弃更改', language)],
    defaultId: 0,
    cancelId: 0,
    message: translate('有未保存的更改', language),
    detail: translate('关闭窗口会丢弃尚未保存的 Mock 或设备草稿更改。', language),
  };
}
