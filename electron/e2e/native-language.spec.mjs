// Native Electron language tests that need a fresh userData directory (no stored preference):
// default English UI, main-process diagnostics following the UI, and localized native dialogs.
import { test, expect, _electron as electron } from '@playwright/test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { LANGUAGE_STORAGE_KEY } from './language.mjs';

const electronDir = resolve(fileURLToPath(new URL('..', import.meta.url)));
test.describe.configure({ timeout: 90_000 });

let app;
let page;
let userDataDir;

async function launchNative() {
  const env = { ...process.env };
  // The harness may export ELECTRON_RUN_AS_NODE=1; Electron must boot as a GUI app here.
  delete env.ELECTRON_RUN_AS_NODE;
  const instance = await electron.launch({ args: ['.', '--user-data-dir=' + userDataDir], cwd: electronDir, env, timeout: 60_000 });
  const window = await instance.firstWindow();
  await window.waitForLoadState('domcontentloaded');
  return { instance, window };
}

async function closeNative() {
  const current = app;
  app = undefined;
  page = undefined;
  if (!current) return;
  const child = current.process();
  const closed = current.close().catch(() => {});
  const timedOut = new Promise((resolveTimeout) => setTimeout(() => resolveTimeout('timeout'), 8_000));
  if (await Promise.race([closed, timedOut]) === 'timeout' && child && child.exitCode === null) {
    try { child.kill(); } catch {}
  }
}

// Capture the options main.mjs passes to the native unsaved-changes dialog without showing it.
async function captureUnsavedPrompt() {
  return app.evaluate(({ dialog, BrowserWindow }) => {
    const window = BrowserWindow.getAllWindows()[0];
    const prompts = [];
    const original = dialog.showMessageBoxSync;
    dialog.showMessageBoxSync = (_window, options) => { prompts.push(options); return 0; };
    try {
      window.webContents.emit('will-prevent-unload', { preventDefault() {} });
    } finally {
      dialog.showMessageBoxSync = original;
    }
    return prompts[0] ?? null;
  });
}

test.beforeEach(async () => {
  userDataDir = await mkdtemp(join(tmpdir(), 'ble2wifi-electron-language-'));
  ({ instance: app, window: page } = await launchNative());
});

test.afterEach(async () => {
  await closeNative();
  if (userDataDir) await rm(userDataDir, { recursive: true, force: true });
  userDataDir = undefined;
});

test('fresh native profile boots in English and switches backend diagnostics with the UI', async () => {
  // Playwright passes BLE2WIFI_LANG=zh-CN to native launches; the empty renderer preference still
  // boots in English and immediately tells the main process to use English through setLanguage.
  expect(await app.evaluate(() => process.env.BLE2WIFI_LANG)).toBe('zh-CN');
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');
  await expect(page).toHaveTitle('BLE2WiFi · Workbench');
  await expect(page.locator('.workspace')).toHaveText('Workbench');
  await expect(page.locator('#status')).toHaveText('Not listening');
  await expect(page.locator('#language-english')).toHaveAttribute('aria-pressed', 'true');
  expect(await page.evaluate((key) => localStorage.getItem(key), LANGUAGE_STORAGE_KEY)).toBeNull();
  await expect.poll(async () => (await page.evaluate(async () => await window.bleBridge.deleteDevice('custom.missing'))).error)
    .toBe('The device does not exist or has already been deleted');
  const englishPrompt = await captureUnsavedPrompt();
  expect(englishPrompt).toMatchObject({
    type: 'warning', buttons: ['Keep editing', 'Discard changes'], defaultId: 0, cancelId: 0,
    message: 'Unsaved changes', detail: 'Closing the window will discard unsaved Mock or device draft changes.',
  });
  expect(englishPrompt.buttons).not.toContain('继续编辑');

  await page.locator('#language-chinese').click();
  await expect(page.locator('html')).toHaveAttribute('lang', 'zh-CN');
  await expect(page).toHaveTitle('BLE2WiFi · 联调台');
  await expect(page.locator('.workspace')).toHaveText('联调台');
  await expect(page.locator('#language-chinese')).toHaveAttribute('aria-pressed', 'true');
  await expect.poll(async () => (await page.evaluate(async () => await window.bleBridge.deleteDevice('custom.missing'))).error)
    .toBe('设备不存在或已被删除');
  await expect.poll(async () => (await captureUnsavedPrompt())?.buttons).toEqual(['继续编辑', '放弃更改']);
  const chinesePrompt = await captureUnsavedPrompt();
  expect(chinesePrompt).toMatchObject({
    type: 'warning', message: '有未保存的更改', detail: '关闭窗口会丢弃尚未保存的 Mock 或设备草稿更改。',
  });

  await page.locator('#language-english').click();
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');
  await expect.poll(async () => (await page.evaluate(async () => await window.bleBridge.setDeviceState({ battery: 91 }))).error)
    .toBe('Device state can only be updated while generic device simulation is running');
});

test('an already displayed device-library warning is re-localized when the UI language switches', async () => {
  await closeNative();
  await writeFile(join(userDataDir, 'devices.json'), '{ not valid json', 'utf8');
  ({ instance: app, window: page } = await launchNative());
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');
  await page.getByRole('button', { name: 'Devices', exact: true }).click();
  const warning = page.locator('#devices-warning');
  await expect(warning).toBeVisible();
  await expect(warning).toContainText('Could not load the device library');
  await expect(warning).toContainText('The device library file is not valid JSON');
  await expect(warning).toContainText('built-in devices are still available');
  await expect(warning).not.toContainText('未能加载设备库');

  await page.locator('#language-chinese').click();
  await expect(page.locator('html')).toHaveAttribute('lang', 'zh-CN');
  await expect(warning).toContainText('未能加载设备库');
  await expect(warning).toContainText('设备库文件不是有效的 JSON');
  await expect(warning).not.toContainText('Could not load the device library');

  await page.locator('#language-english').click();
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');
  await expect(warning).toContainText('Could not load the device library');
  await expect(warning).not.toContainText('未能加载设备库');
  // The device itself is still listed as a built-in: only diagnostics were re-localized.
  await expect(page.locator('#device-builtin-list .device-entry').first()).toBeVisible();
});
