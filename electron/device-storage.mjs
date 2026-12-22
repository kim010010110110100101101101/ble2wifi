import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

export const deviceLibraryVersion = 1;
export const deviceLibraryFile = 'devices.json';

export function resolveDeviceStorage(appData, userDataOverride) {
  const standardDirectory = resolve(appData, 'BLE2WiFi');
  const directory = userDataOverride ? resolve(userDataOverride) : standardDirectory;
  return { file: join(directory, deviceLibraryFile), isolated: directory !== standardDirectory };
}

export function deviceLibraryDocument(profiles) {
  return { version: deviceLibraryVersion, profiles };
}

// Atomic write: the complete library is written to a sibling temporary file and renamed into place.
export function persistDeviceFile(file, profiles) {
  if (!Array.isArray(profiles)) throw new Error('设备库数据无效');
  const temporary = `${file}.tmp`;
  try {
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
    writeFileSync(temporary, JSON.stringify(deviceLibraryDocument(profiles), null, 2), { mode: 0o600 });
    renameSync(temporary, file);
  } catch (error) {
    try { rmSync(temporary, { force: true }); } catch {}
    throw error;
  }
}

export function parseDeviceFile(text) {
  let document;
  try { document = JSON.parse(text); } catch { throw new Error('设备库文件不是有效的 JSON'); }
  if (!document || typeof document !== 'object' || Array.isArray(document)) throw new Error('设备库文件格式无效');
  if (document.version !== deviceLibraryVersion) throw new Error('不支持的设备库版本');
  if (!Array.isArray(document.profiles)) throw new Error('设备库文件缺少 profiles 列表');
  return document.profiles;
}

function unreadableWarning(reason) {
  return `未能加载设备库（${reason}）。自定义设备未启用，内置设备仍可用。`;
}

// Missing files mean an empty custom library. Any read/parse failure disables all custom devices
// (never a partial set) and reports a warning through the bridge snapshot; the file is left untouched.
export function restoreDeviceFile(file, bridge) {
  let profiles;
  try {
    let text;
    try { text = readFileSync(file, 'utf8'); }
    catch (error) {
      if (error.code !== 'ENOENT') throw new Error('无法读取设备库文件');
    }
    profiles = text === undefined ? [] : parseDeviceFile(text);
  } catch (error) {
    return bridge.setDeviceWarning(unreadableWarning(error.message));
  }
  return bridge.restoreDevices(profiles);
}
