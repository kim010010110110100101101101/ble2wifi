import { readFileSync, renameSync, writeFileSync } from 'node:fs';

export function persistMockFile(file, config) {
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
