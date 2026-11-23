import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { app, BrowserWindow, clipboard, dialog, ipcMain } from 'electron';
import { createBridge } from './bridge.mjs';
import { openHistoryFile } from './history.mjs';
import { importMock, exportMock, importToolingGroup, importVciGroup } from './mock-text.mjs';

const page = new URL('./ui/index.html', import.meta.url);
let window;
let update;
let draining = false;
let mockWarning;
let historyWarning;
let historyFile;

const mockPath = () => join(app.getPath('userData'), 'mock-rules.json');

function persistMock(config) {
  const file = mockPath();
  const temporary = `${file}.tmp`;
  writeFileSync(temporary, JSON.stringify(config), { mode: 0o600 });
  renameSync(temporary, file);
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

const actions = {
  snapshot: () => undefined,
  start: (host, port, name, address, sourceId) => bridge.start(host, port, 'vci', name, address, sourceId),
  loadVciTrace: (...parameters) => bridge.loadVciTrace(...parameters),
  stop: () => bridge.stop(),
  clear: () => bridge.clear(),
  notify: (...parameters) => bridge.notify(...parameters),
  disconnect: (...parameters) => bridge.disconnect(...parameters),
  mockConfig: () => ({ ...bridge.mockConfig(), warning: mockWarning }),
  saveMock: (enabled, source) => bridge.setMock(enabled, source, persistMock),
  previewMock: (source, type, text) => bridge.previewMock(source, type, text),
  importMock,
  importToolingGroup,
  importVciGroup,
  exportMock,
  saveMockFile: async (format, input) => {
    const imported = importMock(format, input);
    const text = exportMock(imported.format, JSON.stringify({ groups: imported.groups }));
    const extension = imported.format === 'json' ? 'json' : 'txt';
    const { canceled, filePath } = await dialog.showSaveDialog(window, {
      title: '导出 Mock 规则', defaultPath: `mock-rules.${extension}`, filters: [{ name: 'Mock 规则', extensions: [extension] }],
    });
    if (canceled || !filePath) return false;
    await writeFile(filePath, text, 'utf8');
    return true;
  },
  historyList: (query) => ({
    entries: bridge.history.list(typeof query === 'string' ? query.trim().toLowerCase() : ''),
    revision: bridge.history.info().revision,
  }),
  historyDetail: (id, offset, limit) => bridge.history.detail(id,
    Number.isSafeInteger(offset) && offset >= 0 ? offset : 0,
    Number.isSafeInteger(limit) && limit > 0 ? Math.min(limit, 100) : 60),
  historyFindFrames: (id, query, offset) => bridge.history.findFrames(id,
    typeof query === 'string' ? query.slice(0, 2048).trim().toLowerCase() : '',
    Number.isSafeInteger(offset) && offset >= 0 ? offset : 0),
  clearHistory: async () => {
    bridge.history.clear();
    publish();
    await historyFile.flush();
  },
  copy: (key) => {
    if (key !== 'endpoint' && key !== 'token') throw new Error('Nothing to copy');
    const value = bridge.snapshot()[key];
    if (!value) throw new Error('Nothing to copy');
    clipboard.writeText(value);
  },
};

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
  try {
    const { enabled, source } = JSON.parse(readFileSync(mockPath(), 'utf8'));
    bridge.setMock(enabled, source);
  } catch (error) {
    if (error.code !== 'ENOENT') mockWarning = '未能加载已保存的 Mock 规则。Mock 未启用。';
  }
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
