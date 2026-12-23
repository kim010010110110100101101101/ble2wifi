// Shared language state and message translation for root tooling scripts.
// English is the default. Chinese strings in existing sources are translated at output boundaries
// using a catalog of Chinese source phrases -> English; `zh-CN` returns the original text.
// The API mirrors simulator/i18n.mjs so scripts and simulator share the same language semantics.
import { enMessages } from './i18n-messages.mjs';

const CJK = /[\u3000-\u303f\u3400-\u9fff\uff00-\uffef]/;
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

export function hasChinese(text) { return CJK.test(String(text)); }

function mergedCatalog(extraCatalog) {
  if (!extraCatalog) return enMessages;
  return { ...enMessages, ...extraCatalog };
}

const sortedCache = new WeakMap();
function sortedEntries(catalog) {
  let entries = sortedCache.get(catalog);
  if (!entries) {
    entries = Object.entries(catalog).filter(([source]) => source).sort((a, b) => b[0].length - a[0].length);
    sortedCache.set(catalog, entries);
  }
  return entries;
}

// Translate Chinese source text to English by exact match, then longest-fragment replacement.
// Already-English strings (including interpolated technical values) are returned unchanged.
export function translate(text, language = getLanguage(), extraCatalog = null) {
  if (typeof text !== 'string' || !text || language === 'zh-CN' || !CJK.test(text)) return text;
  const catalog = mergedCatalog(extraCatalog);
  if (Object.hasOwn(catalog, text)) return catalog[text];
  let result = text;
  for (const [source, replacement] of sortedEntries(catalog)) {
    if (result.includes(source)) result = result.split(source).join(replacement);
  }
  return result;
}

// Create a translator bound to an additional catalog (for script-owned diagnostics).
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

// Recursively translate readable string values in a report without touching keys, numbers,
// booleans, enums or paths (already-English technical values pass through unchanged).
export function localizeValue(value, language = getLanguage()) {
  if (typeof value === 'string') return translate(value, language);
  if (Array.isArray(value)) return value.map((item) => localizeValue(item, language));
  if (value && typeof value === 'object') {
    const result = {};
    for (const [key, item] of Object.entries(value)) result[key] = localizeValue(item, language);
    return result;
  }
  return value;
}

export { enMessages };
