// Trusted Pack module loader for the headless simulator CLI.
// A Pack is an ESM module whose default export (or named `pack` export) is
// { id?, name?, description?, category?, profile, hooks? }; profile must be a
// DeviceProfile v3 object and hooks may only use the supported hook names.
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { compileDevice } from './device.mjs';

export const PACK_HOOK_NAMES = Object.freeze([
  'onConnect', 'onSubscribe', 'onWrite', 'onRead', 'onDisconnect', 'onDescriptorRead', 'onDescriptorWrite',
]);

const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const labelFor = (sourceFile) => (sourceFile === undefined || sourceFile === null || sourceFile === ''
  ? 'inline pack' : String(sourceFile));
let importSequence = 0;

function normalizeHooks(hooks, label) {
  if (hooks === undefined || hooks === null) return null;
  if (!isPlainObject(hooks)) throw new Error(`Pack ${label} 的 hooks 必须为普通对象`);
  for (const [name, hook] of Object.entries(hooks)) {
    if (!PACK_HOOK_NAMES.includes(name)) {
      throw new Error(`Pack ${label} 的 hooks 包含不支持的 hook：${name}（可用：${PACK_HOOK_NAMES.join(', ')}）`);
    }
    if (typeof hook !== 'function') throw new Error(`Pack ${label} 的 hooks.${name} 必须为函数`);
  }
  return hooks;
}

// Validate + normalize a Pack module object. `sourceFile` is only a label used in
// error messages and the returned sourceFile field (it may be null).
export function normalizePack(pack, sourceFile) {
  const label = labelFor(sourceFile);
  if (!isPlainObject(pack)) throw new Error(`Pack ${label} 必须导出对象`);
  if (!isPlainObject(pack.profile)) throw new Error(`Pack ${label} 缺少 profile（需为 DeviceProfile v3 对象）`);
  const hooks = normalizeHooks(pack.hooks, label);
  let compiled;
  try { compiled = compileDevice({ profile: pack.profile, hooks }); }
  catch (error) { throw new Error(`Pack ${label} 的 profile 校验失败: ${error.message}`); }
  const profile = compiled.profile ?? pack.profile;
  const id = pack.id ?? profile.id;
  if (typeof id !== 'string' || !id.trim() || id.length > 64) {
    throw new Error(`Pack ${label} 的 id 必须为 1–64 个字符的字符串`);
  }
  const name = pack.name ?? profile.name;
  if (typeof name !== 'string' || !name.trim() || name.length > 64) {
    throw new Error(`Pack ${label} 的 name 必须为 1–64 个字符的字符串`);
  }
  const description = pack.description ?? profile.description ?? '';
  if (typeof description !== 'string' || description.length > 256) {
    throw new Error(`Pack ${label} 的 description 必须为不超过 256 字符的字符串`);
  }
  const category = pack.category ?? profile.category ?? '';
  if (typeof category !== 'string' || category.length > 32) {
    throw new Error(`Pack ${label} 的 category 必须为不超过 32 字符的字符串`);
  }
  return { id, name, description, category, profile, hooks: hooks ?? null, sourceFile: sourceFile ?? null, external: true };
}

function pickPackExport(namespace, label) {
  if (namespace && Object.hasOwn(namespace, 'default') && namespace.default !== undefined) return namespace.default;
  if (namespace && Object.hasOwn(namespace, 'pack') && namespace.pack !== undefined) return namespace.pack;
  throw new Error(`Pack ${label} 必须默认导出 pack 对象（或导出名为 pack）`);
}

// Import a Pack module from a file path. Relative imports inside the module are
// resolved by Node normally (relative to the module file).
export async function loadPackFile(file) {
  if (typeof file !== 'string' || !file.trim()) throw new Error('Pack 文件路径必须为非空字符串');
  const absolute = resolve(file);
  let namespace;
  try { namespace = await import(`${pathToFileURL(absolute).href}?pack=${++importSequence}`); }
  catch (error) { throw new Error(`Pack ${absolute} 加载失败: ${error.message}`); }
  const candidate = pickPackExport(namespace, absolute);
  return normalizePack(candidate, absolute);
}

// Load a Pack from inline ESM source. The source is written to a temporary .mjs
// file (removed in finally) and imported; relative imports are NOT supported here
// because the temp file lives in the OS temp dir — use loadPackFile for multi-file packs.
export async function loadPackSource(source, filename) {
  if (typeof source !== 'string' || !source.trim()) throw new Error('Pack 源码必须为非空字符串');
  const label = labelFor(filename);
  const dir = await mkdtemp(join(tmpdir(), 'ble2wifi-pack-'));
  const base = filename ? basename(String(filename)) : 'pack.mjs';
  const name = base.toLowerCase().endsWith('.mjs') ? base : `${base}.mjs`;
  const file = join(dir, name);
  try {
    await writeFile(file, source, 'utf8');
    let namespace;
    try { namespace = await import(`${pathToFileURL(file).href}?pack=${++importSequence}`); }
    catch (error) {
      const hint = error?.code === 'ERR_MODULE_NOT_FOUND' ? '（loadPackSource 仅支持单文件 pack，请不要使用相对 import）' : '';
      throw new Error(`Pack ${label} 加载失败: ${error.message}${hint}`);
    }
    const candidate = pickPackExport(namespace, label);
    return normalizePack(candidate, filename ?? null);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
