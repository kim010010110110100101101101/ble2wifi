import { mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

export function saveXcodeListener(file, { endpoint, token } = {}) {
  if (!endpoint) {
    rmSync(file, { force: true });
    return;
  }

  const temporaryDirectory = mkdtempSync(join(dirname(file), '.xcode-listener-'));
  const temporary = join(temporaryDirectory, 'listener.json');
  try {
    writeFileSync(temporary, JSON.stringify({ endpoint, token, pid: process.pid }), { mode: 0o600 });
    renameSync(temporary, file);
  } finally {
    rmSync(temporaryDirectory, { recursive: true, force: true });
  }
}
