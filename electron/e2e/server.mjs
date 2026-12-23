// Test transport for the production renderer and action handlers. Electron IPC itself is not emulated.
import { createServer } from 'node:http';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { resolve, extname, join, sep } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { createActions } from '../actions.mjs';
import { createBridge } from '../bridge.mjs';
import { persistDeviceFile, restoreDeviceFile } from '../device-storage.mjs';
import { openHistoryFile } from '../history.mjs';
import { persistMockFile, restoreMockFile } from '../mock-storage.mjs';
import { localizeActionValue, localizeErrorMessage, localizeSnapshot, setLanguage } from '../i18n.mjs';

const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
const workspace = await mkdtemp(join(tmpdir(), 'ble2wifi-ui-'));
let bridge;
let history;
let actions;
let mockWarning;
let historyWarning;
let exportPath;

async function initialize(clear = false) {
  if (bridge) await bridge.stop();
  await history?.flush();
  if (clear) {
    // Every browser spec starts from the environment language (zh-CN for the existing Chinese
    // assertions); the renderer then switches it to its selected UI language.
    setLanguage(process.env.BLE2WIFI_LANG ?? 'en');
    for (const file of ['mock-rules.json', 'devices.json', 'ble-history.json', 'export.json', 'export.txt']) await rm(join(workspace, file), { force: true });
  }
  historyWarning = undefined;
  bridge = createBridge(() => history?.schedule());
  history = openHistoryFile(join(workspace, 'ble-history.json'), bridge.history, (warning) => { historyWarning = warning; });
  mockWarning = restoreMockFile(join(workspace, 'mock-rules.json'), bridge);
  restoreDeviceFile(join(workspace, 'devices.json'), bridge);
  actions = createActions({ bridge, getHistoryFile: () => history, getMockWarning: () => mockWarning,
    persistMock: (config) => { persistMockFile(join(workspace, 'mock-rules.json'), config); mockWarning = undefined; },
    persistDevices: (profiles) => { persistDeviceFile(join(workspace, 'devices.json'), profiles); },
    showSaveDialog: async ({ filters }) => {
      exportPath = join(workspace, `export.${filters[0].extensions[0]}`);
      return { canceled: false, filePath: exportPath };
    }, copyText: () => {},
  });
}
await initialize();
const state = () => { const snapshot = bridge.snapshot(); return localizeSnapshot({ ...snapshot, history: { ...snapshot.history, warning: historyWarning } }); };
const shim = `window.bleBridge=Object.fromEntries(${JSON.stringify(Object.keys(actions))}.map(name=>[name,(...args)=>fetch('/rpc',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({name,args},(_key,value)=>value instanceof Uint8Array?{__bytes:Array.from(value)}:value)}).then(response=>response.json())]));window.bleBridge.subscribe=listener=>{const timer=setInterval(()=>window.bleBridge.snapshot().then(result=>listener(result.state)),100);return()=>clearInterval(timer);};`;
const json = async (request) => {
  let source = '';
  for await (const chunk of request) source += chunk;
  return JSON.parse(source, (_key, value) => value && Array.isArray(value.__bytes) ? Uint8Array.from(value.__bytes) : value);
};
const server = createServer(async (request, response) => {
  const send = (value) => { response.setHeader('Content-Type', 'application/json'); response.end(JSON.stringify(value)); };
  try {
    if (request.url === '/health') return response.end('ok');
    if (request.url === '/favicon.ico') return response.writeHead(204).end();
    if (request.url === '/__test/reset') { await initialize(true); return send({ ok: true }); }
    if (request.url === '/__test/restart') { await initialize(); return send({ ok: true }); }
    if (request.url === '/__test/export') return send({ content: await readFile(exportPath, 'utf8') });
    if (request.url === '/rpc') {
      const { name, args } = await json(request);
      let value; let error;
      try {
        if (!Object.hasOwn(actions, name)) throw new Error('Unknown action');
        value = await actions[name](...args);
      } catch (failure) { error = localizeErrorMessage(failure); }
      return send({ state: state(), value: localizeActionValue(name, value), error });
    }
    if (request.url === '/ui/test-bridge.js') { response.setHeader('Content-Type', 'text/javascript'); return response.end(shim); }
    const pathname = request.url === '/' ? '/ui/index.html' : new URL(request.url, 'http://localhost').pathname;
    const file = resolve(root, '.' + decodeURIComponent(pathname));
    if (!file.startsWith(root + sep)) throw new Error('Invalid path');
    let contents = await readFile(file);
    if (file.endsWith('/ui/index.html')) contents = Buffer.from(contents.toString()
      .replace("default-src 'none';", "default-src 'none'; connect-src 'self';")
      .replace('<script defer src="mock-directory.js">', '<script defer src="test-bridge.js"></script><script defer src="mock-directory.js">'));
    response.setHeader('Content-Type', { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml' }[extname(file)] ?? 'application/octet-stream');
    response.setHeader('Cache-Control', 'no-store');
    response.end(contents);
  } catch (error) { response.statusCode = 500; send({ error: error.message }); }
});
server.listen(Number(process.env.BLE2WIFI_TEST_PORT), '127.0.0.1');
process.on('SIGTERM', async () => {
  await bridge.stop();
  await history.flush();
  server.closeAllConnections();
  server.close(async () => { await rm(workspace, { recursive: true, force: true }); process.exit(0); });
});
