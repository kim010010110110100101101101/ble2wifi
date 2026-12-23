// Native Electron e2e: real BrowserWindow + sandboxed preload + ipcMain handlers.
// Verified on macOS (arm64) against the downloaded Electron runtime. Windows/Linux are not
// executed in this environment; the spec relies only on cross-platform Playwright Electron
// APIs, os.tmpdir() and a 127.0.0.1 loopback listener so it can run there unchanged.
import { test, expect, _electron as electron } from '@playwright/test';
import { createServer } from 'node:net';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { useChinese, LANGUAGE_STORAGE_KEY } from './language.mjs';

const electronDir = resolve(fileURLToPath(new URL('..', import.meta.url)));
const preloadFile = join(electronDir, 'preload.cjs');

test.describe.configure({ timeout: 90_000 });

async function unusedPort() {
  const probe = createServer().listen(0, '127.0.0.1');
  await once(probe, 'listening');
  const { port } = probe.address();
  await new Promise((resolvePort) => probe.close(resolvePort));
  return port;
}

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

test.beforeEach(async () => {
  userDataDir = await mkdtemp(join(tmpdir(), 'ble2wifi-electron-native-'));
  ({ instance: app, window: page } = await launchNative());
  // Existing native assertions expect the original Chinese UI; select it explicitly.
  await useChinese(page);
  await page.reload();
  await page.waitForLoadState('domcontentloaded');
});

test.afterEach(async () => {
  const current = app;
  app = undefined;
  page = undefined;
  if (current) {
    const child = current.process();
    const closed = current.close().catch(() => {});
    const timedOut = new Promise((resolveTimeout) => setTimeout(() => resolveTimeout('timeout'), 8_000));
    if (await Promise.race([closed, timedOut]) === 'timeout' && child && child.exitCode === null) {
      try { child.kill(); } catch {}
    }
  }
  if (userDataDir) await rm(userDataDir, { recursive: true, force: true });
  userDataDir = undefined;
});

test('native window loads the sandboxed preload bridge and isolated state', async () => {
  await expect(page).toHaveURL(/\/ui\/index\.html$/);
  expect(await page.title()).toBe('BLE2WiFi · 联调台');
  await expect(page.locator('h1')).toHaveText('BLE2WiFi');
  await expect(page.locator('.workspace')).toHaveText('联调台');
  await expect(page.locator('#page-live')).toBeVisible();
  await expect(page.locator('#status')).toHaveText('未监听');

  const windowInfo = await app.evaluate(({ BrowserWindow }) => {
    const windows = BrowserWindow.getAllWindows();
    return { count: windows.length, title: windows[0]?.getTitle() ?? null, url: windows[0]?.webContents.getURL() ?? null };
  });
  expect(windowInfo.count).toBe(1);
  expect(windowInfo.title).toBe('BLE2WiFi · 联调台');
  expect(windowInfo.url).toContain('/ui/index.html');

  const surface = await page.evaluate(() => ({
    bridge: typeof window.bleBridge,
    keys: Object.keys(window.bleBridge).sort(),
    types: Object.values(window.bleBridge).map((value) => typeof value),
    nodeRequire: typeof window.require,
    nodeProcess: typeof window.process,
    ipcRenderer: typeof window.ipcRenderer,
    unknownAction: typeof window.bleBridge.notAnActualIpcAction,
  }));
  expect(surface.bridge).toBe('object');
  expect(surface.types.every((type) => type === 'function')).toBe(true);
  for (const key of ['snapshot', 'setLanguage', 'deviceLibrary', 'validateDevice', 'importPackSource', 'captureToProfile', 'start', 'stop', 'notify', 'disconnect',
    'saveDevice', 'deleteDevice', 'setDeviceState', 'subscribe', 'saveMockFile']) {
    expect(surface.keys).toContain(key);
  }
  expect(surface.keys).not.toContain('ipcRenderer');
  expect(surface.nodeRequire).toBe('undefined');
  expect(surface.nodeProcess).toBe('undefined');
  expect(surface.ipcRenderer).toBe('undefined');
  expect(surface.unknownAction).toBe('undefined');

  const snapshotResponse = await page.evaluate(async () => await window.bleBridge.snapshot());
  expect(snapshotResponse.error).toBeUndefined();
  const state = snapshotResponse.state;
  expect(state.endpoint).toBeNull();
  expect(state.profile).toBeNull();
  expect(state.isolatedMockLibrary).toBe(true);
  expect(state.deviceWarning ?? null).toBeNull();
  expect(state.activeDevice).toBeNull();
  expect(state.deviceState).toBeNull();
  expect(state.sessions).toEqual([]);
  expect(Array.isArray(state.devices)).toBe(true);
  expect(state.devices.length).toBeGreaterThan(0);
  expect(state.devices.some((device) => device.builtin)).toBe(true);

  const library = await page.evaluate(async () => await window.bleBridge.deviceLibrary());
  expect(library.error).toBeUndefined();
  expect(library.value.devices.length).toBe(state.devices.length);
  expect(library.value.devices.map((device) => device.id)).toEqual(state.devices.map((device) => device.id));
  for (const device of library.value.devices) {
    expect(device.profile.id).toBe(device.id);
    expect(device.profile.schemaVersion).toBe(3);
    expect(Array.isArray(device.services)).toBe(true);
    expect(device.serviceCount).toBe(device.services.length);
  }
});

test('IPC source validation rejects foreign windows and listener lifecycle round-trips through preload', async () => {
  const rejected = await app.evaluate(async ({ BrowserWindow }, preload) => {
    const foreign = new BrowserWindow({
      show: false,
      webPreferences: { preload, contextIsolation: true, sandbox: true, nodeIntegration: false },
    });
    try {
      await foreign.loadURL('data:text/html,<html><body>foreign window</body></html>');
      const bridgeType = await foreign.webContents.executeJavaScript('typeof window.bleBridge');
      const outcome = await foreign.webContents.executeJavaScript(
        "window.bleBridge.snapshot().then(() => 'resolved').catch((error) => error.message)");
      return { bridgeType, outcome };
    } finally {
      foreign.destroy();
    }
  }, preloadFile);
  expect(rejected.bridgeType).toBe('object');
  expect(rejected.outcome).toContain('Invalid IPC source');

  const stillOk = await page.evaluate(async () => await window.bleBridge.snapshot());
  expect(stillOk.error).toBeUndefined();
  expect(stillOk.state.endpoint).toBeNull();

  await page.evaluate(() => {
    window.__nativeBridgeEvents = [];
    window.__nativeBridgeUnsubscribe = window.bleBridge.subscribe((snapshot) => {
      window.__nativeBridgeEvents.push({
        endpoint: snapshot.endpoint,
        profile: snapshot.profile,
        activeDevice: snapshot.activeDevice?.id ?? null,
      });
    });
  });

  const port = await unusedPort();
  const endpoint = 'ws://127.0.0.1:' + port + '/ble';
  const started = await page.evaluate(async ({ port }) => await window.bleBridge.start('127.0.0.1', port, 'echo'), { port });
  expect(started.error).toBeUndefined();
  expect(started.state.endpoint).toBe(endpoint);
  expect(started.state.profile).toBe('echo');
  expect(started.state.activeDevice).toBeNull();
  expect((await page.evaluate(async () => await window.bleBridge.snapshot())).state.endpoint).toBe(endpoint);
  await expect.poll(async () => page.evaluate((target) =>
    window.__nativeBridgeEvents.some((event) => event.endpoint === target && event.profile === 'echo'), endpoint)).toBe(true);

  const stopped = await page.evaluate(async () => await window.bleBridge.stop());
  expect(stopped.error).toBeUndefined();
  expect(stopped.state.endpoint).toBeNull();
  expect(stopped.state.profile).toBeNull();
  expect(stopped.state.sessions).toEqual([]);
  await expect.poll(async () => page.evaluate(() =>
    window.__nativeBridgeEvents.some((event) => event.endpoint === null && event.profile === null))).toBe(true);

  const devices = await page.evaluate(async () => (await window.bleBridge.deviceLibrary()).value.devices);
  const device = devices.find((entry) => entry.builtin) ?? devices[0];
  expect(device).toBeTruthy();
  const devicePort = await unusedPort();
  const deviceEndpoint = 'ws://127.0.0.1:' + devicePort + '/ble';
  const deviceStarted = await page.evaluate(async ({ port, id }) =>
    await window.bleBridge.start('127.0.0.1', port, 'device', id), { port: devicePort, id: device.id });
  expect(deviceStarted.error).toBeUndefined();
  expect(deviceStarted.state.profile).toBe('device');
  expect(deviceStarted.state.endpoint).toBe(deviceEndpoint);
  expect(deviceStarted.state.activeDevice?.id).toBe(device.id);
  expect(deviceStarted.state.activeDevice?.address).toBe(device.address);
  expect(deviceStarted.state.deviceState).not.toBeNull();
  expect(typeof deviceStarted.state.deviceState).toBe('object');

  const deviceStopped = await page.evaluate(async () => await window.bleBridge.stop());
  expect(deviceStopped.error).toBeUndefined();
  expect(deviceStopped.state.endpoint).toBeNull();
  expect(deviceStopped.state.profile).toBeNull();
  expect(deviceStopped.state.activeDevice).toBeNull();
  expect(deviceStopped.state.deviceState).toBeNull();
  await page.evaluate(() => window.__nativeBridgeUnsubscribe?.());
});

test('native save dialog path writes an exported file through main-process IPC', async () => {
  const exportFile = join(userDataDir, 'native-dialog-export.json');
  await app.evaluate(({ dialog }, filePath) => {
    dialog.showSaveDialog = async () => ({ canceled: false, filePath });
  }, exportFile);
  const saved = await page.evaluate(async () =>
    await window.bleBridge.saveMockFile('json', JSON.stringify({ groups: [] })));
  expect(saved.error).toBeUndefined();
  expect(saved.value).toBe(true);
  expect(JSON.parse(await readFile(exportFile, 'utf8'))).toEqual({ groups: [] });

  await app.evaluate(({ dialog }) => { dialog.showSaveDialog = async () => ({ canceled: true }); });
  const cancelled = await page.evaluate(async () =>
    await window.bleBridge.saveMockFile('json', JSON.stringify({ groups: [] })));
  expect(cancelled.error).toBeUndefined();
  expect(cancelled.value).toBe(false);
});

test('native language switch persists across an Electron restart', async () => {
  await expect(page.locator('html')).toHaveAttribute('lang', 'zh-CN');
  await expect(page.locator('#language-chinese')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('#language-english')).toHaveAttribute('aria-pressed', 'false');

  await page.locator('#language-english').click();
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');
  await expect(page).toHaveTitle('BLE2WiFi · Workbench');
  await expect(page.locator('.workspace')).toHaveText('Workbench');
  await expect(page.locator('#status')).toHaveText('Not listening');
  await expect(page.locator('#language-english')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('#language-chinese')).toHaveAttribute('aria-pressed', 'false');

  await page.locator('#language-chinese').click();
  await expect(page.locator('html')).toHaveAttribute('lang', 'zh-CN');
  await expect(page).toHaveTitle('BLE2WiFi · 联调台');
  await expect(page.locator('#status')).toHaveText('未监听');
  expect(await page.evaluate((key) => localStorage.getItem(key), LANGUAGE_STORAGE_KEY)).toBe('zh-CN');

  const previous = app;
  app = undefined;
  page = undefined;
  await previous.close();

  ({ instance: app, window: page } = await launchNative());
  await expect(page.locator('html')).toHaveAttribute('lang', 'zh-CN');
  await expect(page).toHaveTitle('BLE2WiFi · 联调台');
  await expect(page.locator('.workspace')).toHaveText('联调台');
  await expect(page.locator('#status')).toHaveText('未监听');
  await expect(page.locator('#language-chinese')).toHaveAttribute('aria-pressed', 'true');
  expect(await page.evaluate((key) => localStorage.getItem(key), LANGUAGE_STORAGE_KEY)).toBe('zh-CN');
});

test('native language switch changes subsequent backend error messages through preload setLanguage', async () => {
  await expect(page.locator('html')).toHaveAttribute('lang', 'zh-CN');
  const chinese = await page.evaluate(async () => await window.bleBridge.deleteDevice('custom.missing'));
  expect(chinese.error).toBe('设备不存在或已被删除');

  // Direct bridge call: the new IPC answers with the resolved language and updates the main process.
  const switched = await page.evaluate(async () => await window.bleBridge.setLanguage('en'));
  expect(switched.error).toBeUndefined();
  expect(switched.value).toBe('en');
  const english = await page.evaluate(async () => await window.bleBridge.deleteDevice('custom.missing'));
  expect(english.error).toBe('The device does not exist or has already been deleted');

  // Clicking the masthead switch must also update the backend for later operations.
  await page.locator('#language-english').click();
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');
  await expect(page.locator('#status')).toHaveText('Not listening');
  const stateError = await page.evaluate(async () => await window.bleBridge.setDeviceState({ battery: 91 }));
  expect(stateError.error).toBe('Device state can only be updated while generic device simulation is running');

  await page.locator('#language-chinese').click();
  await expect(page.locator('html')).toHaveAttribute('lang', 'zh-CN');
  await expect.poll(async () => (await page.evaluate(async () => await window.bleBridge.setDeviceState({ battery: 91 }))).error)
    .toBe('仅通用设备模拟运行时可更新设备状态');
});
