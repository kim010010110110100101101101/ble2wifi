import { writeFile } from 'node:fs/promises';
import { importMock, exportMock, importToolingGroup } from './mock-text.mjs';
import { setLanguage, translate } from './i18n.mjs';

export function createActions({ bridge, persistMock = () => {}, persistDevices = () => {}, getMockWarning = () => undefined,
  getHistoryFile = () => undefined, onChange = () => {}, showSaveDialog, copyText, openStandardMockLibrary = () => {} }) {
  return {
    snapshot: () => undefined,
    // Switch the Electron main-process language state; the UI calls this at startup and on every
    // switch so later errors, warnings and native dialogs use the same language.
    setLanguage: (language) => {
      const next = setLanguage(language);
      onChange();
      return next;
    },
    openStandardMockLibrary,
    start: (host, port, profile = 'project', selection) => bridge.start(host, port, profile, selection),
    stop: () => bridge.stop(), clear: () => bridge.clear(),
    notify: (...parameters) => bridge.notify(...parameters), disconnect: (...parameters) => bridge.disconnect(...parameters),
    mockConfig: () => ({ ...bridge.mockConfig(), warning: getMockWarning() }),
    saveMock: (enabled, source) => bridge.setMock(enabled, source, persistMock),
    deviceLibrary: () => bridge.deviceLibrary(),
    importPackSource: (source, filename) => bridge.loadExternalPackSource(source, filename),
    captureToProfile: (capture) => bridge.captureToProfile(capture),
    validateDevice: (profile) => bridge.validateDevice(profile),
    saveDevice: (profile) => bridge.saveDevice(profile, persistDevices),
    deleteDevice: (id) => bridge.deleteDevice(id, persistDevices),
    setDeviceState: (state, deviceId) => bridge.setDeviceState(state, deviceId),
    previewMock: (...parameters) => bridge.previewMock(...parameters), protocolPreview: (...parameters) => bridge.protocolPreview(...parameters),
    importMock, importToolingGroup, exportMock,
    saveMockFile: async (format, input, context = {}) => {
      const imported = importMock(format, input, undefined, context);
      const text = exportMock(imported.format, imported.source, { bodyOnly: format === 'text' });
      const extension = imported.format === 'json' ? 'json' : 'txt';
      const { canceled, filePath } = await showSaveDialog({ title: translate('导出 Mock 规则'), defaultPath: `mock-rules.${extension}`,
        filters: [{ name: translate('Mock 规则'), extensions: [extension] }] });
      if (canceled || !filePath) return false;
      await writeFile(filePath, text, 'utf8');
      return true;
    },
    historyList: (query) => ({ entries: bridge.history.list(typeof query === 'string' ? query.trim().toLowerCase() : ''),
      revision: bridge.history.info().revision }),
    historyDetail: (id, offset, limit) => bridge.history.detail(id,
      Number.isSafeInteger(offset) && offset >= 0 ? offset : 0,
      Number.isSafeInteger(limit) && limit > 0 ? Math.min(limit, 100) : 60),
    historyFindFrames: (id, query, offset) => bridge.history.findFrames(id,
      typeof query === 'string' ? query.slice(0, 2048).trim().toLowerCase() : '',
      Number.isSafeInteger(offset) && offset >= 0 ? offset : 0),
    clearHistory: async () => { bridge.history.clear(); onChange(); await getHistoryFile()?.flush(); },
    copy: (key) => {
      if (key !== 'endpoint' && key !== 'token') throw new Error('Nothing to copy');
      const value = bridge.snapshot()[key];
      if (!value) throw new Error('Nothing to copy');
      copyText(value);
    },
  };
}
