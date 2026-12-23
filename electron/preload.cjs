const { contextBridge, ipcRenderer } = require('electron');

const call = (name) => (...parameters) => ipcRenderer.invoke(`bridge:${name}`, ...parameters);
contextBridge.exposeInMainWorld('bleBridge', {
  snapshot: call('snapshot'), start: call('start'), stop: call('stop'),
  setLanguage: call('setLanguage'),
  openStandardMockLibrary: call('openStandardMockLibrary'),
  clear: call('clear'), notify: call('notify'), disconnect: call('disconnect'), copy: call('copy'),
  mockConfig: call('mockConfig'), saveMock: call('saveMock'), previewMock: call('previewMock'),
  deviceLibrary: call('deviceLibrary'), validateDevice: call('validateDevice'), saveDevice: call('saveDevice'),
  importPackSource: call('importPackSource'), captureToProfile: call('captureToProfile'),
  deleteDevice: call('deleteDevice'), setDeviceState: call('setDeviceState'),
  protocolPreview: call('protocolPreview'),
  importMock: call('importMock'), exportMock: call('exportMock'), saveMockFile: call('saveMockFile'),
  importToolingGroup: call('importToolingGroup'),
  historyList: call('historyList'), historyDetail: call('historyDetail'), clearHistory: call('clearHistory'),
  historyFindFrames: call('historyFindFrames'),
  subscribe: (listener) => {
    const handler = (_event, snapshot) => listener(snapshot);
    ipcRenderer.on('bridge:changed', handler);
    return () => ipcRenderer.off('bridge:changed', handler);
  },
});
