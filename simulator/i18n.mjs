// Shared language state and message translation for BLE2WiFi.
// English is the default. Chinese strings in existing sources are translated at output boundaries
// using a catalog of Chinese source phrases -> English; `zh-CN` returns the original text.
import { enMessages as simulatorMessages, enPatterns as simulatorPatterns } from './i18n-messages.mjs';

// Ideographs identify Chinese text; full-width punctuation is translated too when a message mixes it in.
const CJK = /[\u3400-\u9fff]/;
const TRANSLATABLE = /[\u3400-\u9fff\u3000-\u303f\uff00-\uffef]/;
const MAX_PATTERN_DEPTH = 6;
let languageOverride;

export function normalizeLanguage(value) {
  if (value === undefined || value === null || value === '') return undefined;
  const text = String(value).trim();
  if (/^(zh|zh-cn|zh_cn|zh-hans|chinese|中文)$/i.test(text)) return 'zh-CN';
  if (/^(en|en-us|en_us|english)$/i.test(text)) return 'en';
  throw new Error(`Unsupported language: ${text} (expected en or zh-CN)`);
}

export function getLanguage() {
  return languageOverride ?? normalizeLanguage(process.env.BLE2WIFI_LANG) ?? 'en';
}

export function setLanguage(value) {
  languageOverride = value === undefined || value === null || value === '' ? undefined : normalizeLanguage(value);
  return getLanguage();
}

// Return --lang/--lang= from argv without consuming it; callers' parsers skip the option.
export function languageFromArgs(argv) {
  let found;
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--lang') {
      if (index + 1 >= argv.length) throw new Error('--lang requires a value (en or zh-CN)');
      found = normalizeLanguage(argv[index + 1]);
      index += 1;
    } else if (arg.startsWith('--lang=')) found = normalizeLanguage(arg.slice(7));
  }
  return found;
}

// Resolve the process language for a CLI: --lang wins, then BLE2WIFI_LANG, then English.
// Applies the result with setLanguage so the rest of the process sees it.
export function resolveLanguage(argv = process.argv.slice(2), env = process.env) {
  try {
    const fromArgs = languageFromArgs(argv);
    if (fromArgs !== undefined) { setLanguage(fromArgs); return fromArgs; }
    const raw = env?.BLE2WIFI_LANG;
    if (raw === undefined || raw === null || String(raw).trim() === '') { setLanguage('en'); return 'en'; }
    let normalized;
    try { normalized = normalizeLanguage(raw); }
    catch { throw new Error(`Invalid BLE2WIFI_LANG value: ${raw} (expected en or zh-CN)`); }
    setLanguage(normalized);
    return normalized;
  } catch (error) {
    // Fall back to a valid environment language so the error output can still be translated.
    try { setLanguage(normalizeLanguage(env?.BLE2WIFI_LANG) ?? 'en'); } catch { setLanguage('en'); }
    throw error;
  }
}

export function hasChinese(text) { return CJK.test(String(text)); }

// English count phrase helper ("1 service" / "3 services"); callers use it for data lines.
export function plural(count, singular, many = singular + 's') {
  return count + ' ' + (count === 1 ? singular : many);
}

const mergedCache = new WeakMap();
function mergedCatalog(extraCatalog) {
  if (!extraCatalog) return simulatorMessages;
  let merged = mergedCache.get(extraCatalog);
  if (!merged) { merged = { ...simulatorMessages, ...extraCatalog }; mergedCache.set(extraCatalog, merged); }
  return merged;
}

const sortedCache = new Map();
function sortedEntries(catalog) {
  let entries = sortedCache.get(catalog);
  if (!entries) {
    entries = Object.entries(catalog).filter(([source]) => source).sort((a, b) => b[0].length - a[0].length);
    sortedCache.set(catalog, entries);
  }
  return entries;
}

function escapeRegExp(text) { return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }

// Compile `{0}`, `{1}` placeholders in the Chinese template into capture groups.
// Braces that are not followed by digits (e.g. `{ add, mod?, min? }`) are literal text.
function compilePatterns() {
  const list = [];
  for (const entry of simulatorPatterns ?? []) {
    const [zh, en] = entry;
    let source = '';
    let last = 0;
    const re = /\{(\d+)\}/g;
    let match;
    while ((match = re.exec(zh))) {
      source += escapeRegExp(zh.slice(last, match.index)) + '(.+?)';
      last = re.lastIndex;
    }
    source += escapeRegExp(zh.slice(last));
    list.push({ zh, en, regex: new RegExp('^' + source + '$', 's') });
  }
  list.sort((a, b) => b.zh.length - a.zh.length);
  return list;
}
const patterns = compilePatterns();

function translateInternal(text, language, extraCatalog, depth) {
  if (typeof text !== 'string' || !text || language === 'zh-CN' || !TRANSLATABLE.test(text)) return text;
  const catalog = mergedCatalog(extraCatalog);
  if (Object.hasOwn(catalog, text)) return catalog[text];
  if (depth < MAX_PATTERN_DEPTH) {
    for (const pattern of patterns) {
      const match = pattern.regex.exec(text);
      if (!match) continue;
      return pattern.en.replace(/\{(\d+)\}/g, (whole, index) => {
        const value = match[Number(index) + 1];
        if (value === undefined) return whole;
        return translateInternal(value, language, extraCatalog, depth + 1);
      });
    }
  }
  let result = text;
  for (const [source, replacement] of sortedEntries(catalog)) {
    if (result.includes(source)) result = result.split(source).join(replacement);
  }
  return result;
}

// Translate Chinese source text to English by exact match, then placeholder templates,
// then longest fragment replacement. Already-English strings are returned unchanged.
export function translate(text, language = getLanguage(), extraCatalog = null) {
  return translateInternal(text, language, extraCatalog, 0);
}

// Translate a Chinese template first, then interpolate user data so data is never rewritten.
export function formatMessage(template, vars = {}) {
  const translated = translate(template);
  return translated.replace(/\{([A-Za-z_][\w]*)\}/g, (whole, key) => (Object.hasOwn(vars, key) ? String(vars[key]) : whole));
}

// Create a translator bound to an additional catalog (for Electron and script-owned messages).
export function createTranslator(extraCatalog = null, language = () => getLanguage()) {
  return (text) => translate(text, language(), extraCatalog);
}

export function translateError(error, language = getLanguage(), extraCatalog = null) {
  if (error === undefined || error === null) return error;
  if (typeof error === 'string') return translate(error, language, extraCatalog);
  if (error instanceof Error) {
    const translated = new Error(translate(error.message, language, extraCatalog), { cause: error.cause });
    if (error.name && error.name !== 'Error') translated.name = error.name;
    for (const key of ['code', 'gattStatus', 'status', 'details', 'path']) if (error[key] !== undefined) translated[key] = error[key];
    return translated;
  }
  return error;
}
