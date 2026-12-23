import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { app, BrowserWindow, clipboard, dialog, ipcMain } from 'electron';
import { createBridge } from './bridge.mjs';
import { openHistoryFile } from './history.mjs';
import { createActions } from './actions.mjs';
import { persistDeviceFile, resolveDeviceStorage, restoreDeviceFile } from './device-storage.mjs';
import { persistMockFile, resolveMockStorage, restoreMockFile } from './mock-storage.mjs';
import { saveXcodeListener } from './xcode-listener.mjs';

const page = new URL('./ui/index.html', import.meta.url);
const mockStorage = resolveMockStorage(app.getPath('appData'), app.commandLine.getSwitchValue('user-data-dir'));
const deviceStorage = resolveDeviceStorage(app.getPath('appData'), app.commandLine.getSwitchValue('user-data-dir'));
const libraryDirectory = dirname(mockStorage.file);
const xcodeListenerFile = join(libraryDirectory, 'xcode-listener.json');
mkdirSync(libraryDirectory, { recursive: true, mode: 0o700 });
app.setPath('userData', libraryDirectory);
if (!app.requestSingleInstanceLock()) app.exit(0);

let window;
let update;
let draining = false;
let mockWarning;
let historyWarning;
let historyFile;

function persistMock(config) {
  persistMockFile(mockStorage.file, config);
  mockWarning = undefined;
}

function persistDevices(profiles) {
  persistDeviceFile(deviceStorage.file, profiles);
}

function snapshot() {
  const state = bridge.snapshot();
  return { ...state, isolatedMockLibrary: mockStorage.isolated,
    history: { ...state.history, warning: historyWarning } };
}

function publish() {
  if (update) return;
  update = setTimeout(() => {
    update = undefined;
    if (window && !window.isDestroyed()) window.webContents.send('bridge:changed', snapshot());
  }, 100);
}

function updateXcodeListener(listener) {
  if (process.platform !== 'darwin' || mockStorage.isolated) return;
  try {
    saveXcodeListener(xcodeListenerFile, listener);
  } catch (error) {
    console.error('Could not update the local Xcode listener file:', error.code);
  }
}

const bridge = createBridge((action) => {
  if (action === 'listener.start') updateXcodeListener(bridge.snapshot());
  if (action === 'listener.stop') updateXcodeListener();
  historyFile?.schedule();
  publish();
});

function createWindow() {
  window = new BrowserWindow({
    width: 1320, height: 850, minWidth: 740, minHeight: 620, backgroundColor: '#f4f6f8',
    webPreferences: {
      preload: fileURLToPath(new URL('./preload.cjs', import.meta.url)),
      nodeIntegration: false, contextIsolation: true, sandbox: true,
    },
  });
  // Let the native window title follow the renderer's localized document.title (Workbench in
  // English and its localized translation) instead of freezing a Chinese-only title before
  // the UI language is known.
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', (event) => event.preventDefault());
  window.webContents.on('will-prevent-unload', (event) => {
    const choice = dialog.showMessageBoxSync(window, {
      type: 'warning', buttons: ['继续编辑', '放弃更改'], defaultId: 0, cancelId: 0,
      message: '有未保存的更改', detail: '关闭窗口会丢弃尚未保存的 Mock 或设备草稿更改。',
    });
    if (choice === 1) event.preventDefault();
  });
  window.on('closed', () => { window = undefined; });
  window.loadFile(fileURLToPath(page));
}

async function openStandardMockLibrary() {
  if (!mockStorage.isolated) return;
  const args = app.isPackaged ? [] : [app.getAppPath()];
  await new Promise((resolve, reject) => {
    const child = spawn(process.execPath, args, { detached: true, stdio: 'ignore' });
    child.once('error', reject);
    child.once('spawn', () => { child.unref(); resolve(); });
  });
}

const actions = createActions({ bridge, persistMock, persistDevices, getMockWarning: () => mockWarning,
  getHistoryFile: () => historyFile, onChange: publish, openStandardMockLibrary,
  showSaveDialog: (options) => dialog.showSaveDialog(window, options), copyText: (value) => clipboard.writeText(value) });

for (const [name, handler] of Object.entries(actions)) {
  ipcMain.handle(`bridge:${name}`, async (event, ...parameters) => {
    if (event.sender !== window?.webContents || event.senderFrame !== window.webContents.mainFrame ||
        event.senderFrame.url !== page.href) throw new Error('Invalid IPC source');
    try {
      const value = await handler(...parameters);
      return { state: snapshot(), value };
    } catch (error) {
      return { state: snapshot(), error: error.message };
    }
  });
}

app.whenReady().then(() => {
  updateXcodeListener();
  historyFile = openHistoryFile(join(libraryDirectory, 'ble-history.json'), bridge.history, (warning) => {
    historyWarning = warning;
    publish();
  });
  mockWarning = restoreMockFile(mockStorage.file, bridge);
  restoreDeviceFile(deviceStorage.file, bridge);
  createWindow();
});
app.on('activate', () => { if (!window) createWindow(); });
app.on('second-instance', () => {
  if (!window) createWindow();
  if (window.isMinimized()) window.restore();
  app.focus({ steal: true });
  window.focus();
});
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
app.on('will-quit', (event) => {
  event.preventDefault();
  if (draining) return;
  draining = true;
  setImmediate(() => {
    bridge.stop().then(() => historyFile?.flush()).catch((error) => console.error(error)).finally(() => app.exit(0));
  });
});
