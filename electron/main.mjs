import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { app, BrowserWindow, clipboard, dialog, ipcMain } from 'electron';
import { createBridge } from './bridge.mjs';
import { openHistoryFile } from './history.mjs';
import { createActions } from './actions.mjs';
import { persistMockFile, restoreMockFile } from './mock-storage.mjs';

const page = new URL('./ui/index.html', import.meta.url);
let window;
let update;
let draining = false;
let mockWarning;
let historyWarning;
let historyFile;

const mockPath = () => join(app.getPath('userData'), 'mock-rules.json');

function persistMock(config) {
  persistMockFile(mockPath(), config);
  mockWarning = undefined;
}

function snapshot() {
  const state = bridge.snapshot();
  return { ...state, history: { ...state.history, warning: historyWarning } };
}

function publish() {
  if (update) return;
  update = setTimeout(() => {
    update = undefined;
    if (window && !window.isDestroyed()) window.webContents.send('bridge:changed', snapshot());
  }, 100);
}

const bridge = createBridge(() => {
  historyFile?.schedule();
  publish();
});

function createWindow() {
  window = new BrowserWindow({
    width: 1320, height: 850, minWidth: 740, minHeight: 620, backgroundColor: '#f4f6f8',
    title: 'BLE2WiFi',
    webPreferences: {
      preload: fileURLToPath(new URL('./preload.cjs', import.meta.url)),
      nodeIntegration: false, contextIsolation: true, sandbox: true,
    },
  });
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', (event) => event.preventDefault());
  window.webContents.on('will-prevent-unload', (event) => {
    const choice = dialog.showMessageBoxSync(window, {
      type: 'warning', buttons: ['继续编辑', '放弃更改'], defaultId: 0, cancelId: 0,
      message: 'Mock 有未保存的更改', detail: '关闭窗口会丢弃尚未保存的 Mock 更改。',
    });
    if (choice === 1) event.preventDefault();
  });
  window.on('closed', () => { window = undefined; });
  window.loadFile(fileURLToPath(page));
}

const actions = createActions({ bridge, persistMock, getMockWarning: () => mockWarning,
  getHistoryFile: () => historyFile, onChange: publish,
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
  historyFile = openHistoryFile(join(app.getPath('userData'), 'ble-history.json'), bridge.history, (warning) => {
    historyWarning = warning;
    publish();
  });
  mockWarning = restoreMockFile(mockPath(), bridge);
  createWindow();
});
app.on('activate', () => { if (!window) createWindow(); });
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
app.on('will-quit', (event) => {
  event.preventDefault();
  if (draining) return;
  draining = true;
  setImmediate(() => {
    bridge.stop().then(() => historyFile?.flush()).catch((error) => console.error(error)).finally(() => app.exit(0));
  });
});
