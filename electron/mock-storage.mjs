import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

export function resolveMockStorage(appData, userDataOverride) {
  const standardDirectory = resolve(appData, 'BLE2WiFi');
  const directory = userDataOverride ? resolve(userDataOverride) : standardDirectory;
  return { file: join(directory, 'mock-rules.json'), isolated: directory !== standardDirectory };
}

export function persistMockFile(file, config) {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  const temporary = `${file}.tmp`;
  writeFileSync(temporary, JSON.stringify(config), { mode: 0o600 });
  renameSync(temporary, file);
}

export function restoreMockFile(file, bridge) {
  try {
    const { enabled, source } = JSON.parse(readFileSync(file, 'utf8'));
    bridge.setMock(enabled, source);
  } catch (error) {
    if (error.code !== 'ENOENT') return '未能加载已保存的 Mock 规则。Mock 未启用。';
  }
}
