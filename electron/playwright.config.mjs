import { defineConfig } from '@playwright/test';
import { existsSync } from 'node:fs';
import { createServer } from 'node:net';
import { once } from 'node:events';

// Existing browser and native specs assert the original Chinese copy and select it explicitly.
// Keep the Electron backend in the same language for this run (native launches inherit the
// Playwright process environment); i18n.spec starts from an empty localStorage, so the UI
// still boots in English and switches the backend to English through the new setLanguage IPC.
process.env.BLE2WIFI_LANG ??= 'zh-CN';

let port = Number(process.env.BLE2WIFI_TEST_PORT);
if (!port) {
  const probe = createServer().listen(0, '127.0.0.1');
  await once(probe, 'listening');
  port = probe.address().port;
  await new Promise((resolve) => probe.close(resolve));
  process.env.BLE2WIFI_TEST_PORT = String(port);
}

export default defineConfig({
  testDir: './e2e', workers: 1, timeout: 30000, expect: { timeout: 5000 },
  reporter: [['line'], ['json', { outputFile: 'test-results/ui-report.json' }]],
  use: { baseURL: `http://127.0.0.1:${port}`, headless: true,
    channel: process.env.BLE2WIFI_TEST_BROWSER ?? (existsSync('/Applications/Google Chrome.app') ? 'chrome' : undefined),
    viewport: { width: 1440, height: 1000 }, screenshot: 'only-on-failure', trace: 'retain-on-failure' },
  webServer: { command: 'node e2e/server.mjs', url: `http://127.0.0.1:${port}/health`, timeout: 10000,
    env: { ...process.env, BLE2WIFI_TEST_PORT: String(port), BLE2WIFI_LANG: process.env.BLE2WIFI_LANG }, reuseExistingServer: false },
});
