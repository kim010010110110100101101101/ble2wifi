import { writeFile } from 'node:fs/promises';
import { importMock, exportMock, importToolingGroup, importVciGroup } from './mock-text.mjs';

export function createActions({ bridge, persistMock = () => {}, getMockWarning = () => undefined,
  getHistoryFile = () => undefined, onChange = () => {}, showSaveDialog, copyText }) {
  return {
    snapshot: () => undefined,
    start: (host, port, name, address, sourceId, profile = 'project', projectId) => bridge.start(host, port, profile, name, address, sourceId, projectId),
    loadVciTrace: (...parameters) => bridge.loadVciTrace(...parameters),
    stop: () => bridge.stop(), clear: () => bridge.clear(),
    notify: (...parameters) => bridge.notify(...parameters), disconnect: (...parameters) => bridge.disconnect(...parameters),
    mockConfig: () => ({ ...bridge.mockConfig(), warning: getMockWarning() }),
    saveMock: (enabled, source) => bridge.setMock(enabled, source, persistMock),
    previewMock: (...parameters) => bridge.previewMock(...parameters), protocolPreview: (...parameters) => bridge.protocolPreview(...parameters),
    importMock, importToolingGroup, importVciGroup, exportMock,
    saveMockFile: async (format, input, context = {}) => {
      const imported = importMock(format, input, undefined, context);
      const text = exportMock(imported.format, imported.source, { bodyOnly: format === 'text' });
      const extension = imported.format === 'json' ? 'json' : 'txt';
      const { canceled, filePath } = await showSaveDialog({ title: '导出 Mock 规则', defaultPath: `mock-rules.${extension}`,
        filters: [{ name: 'Mock 规则', extensions: [extension] }] });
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
