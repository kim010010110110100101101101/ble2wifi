import { randomBytes } from 'node:crypto';
import { networkInterfaces } from 'node:os';
import { mockResponseLimit, mockRuleLimit, payloadBytes } from 'ble2wifi-simulator/mock.mjs';
import { startSimulator } from 'ble2wifi-simulator/server.mjs';
import { createHistory } from './history.mjs';
import { compileDesktopMock } from './mock-text.mjs';

export const localHost = '127.0.0.1';
const logLimit = 250;
const emptyMockSource = JSON.stringify({ groups: [] });

export function interfaces() {
  const entries = Object.entries(networkInterfaces()).flatMap(([name, addresses]) =>
    addresses.filter(({ family, internal }) => family === 'IPv4' && !internal)
      .map(({ address }) => ({ address, name })));
  return [{ address: localHost, name: 'Local only' }, ...entries];
}

export function createBridge(onChange = () => {}, getInterfaces = interfaces) {
  let server;
  let pending;
  let endpoint = null;
  let token = null;
  let echo = true;
  let mock = { enabled: false, source: emptyMockSource };
  let compiled = compileDesktopMock(mock.source);
  let sequence = 0;
  let counts = { in: 0, out: 0 };
  const traffic = [];
  const history = createHistory();

  function record({ sessionId = null, direction = 'system', action, frame = {}, requestId }) {
    if (direction === 'in' || direction === 'out') counts[direction]++;
    const json = JSON.stringify(frame);
    const log = { id: ++sequence, timestamp: Date.now(), sessionId, direction, action: action.slice(0, 96),
      summary: (action === 'mock.hit' ? frame.rule : action === 'mock.miss' ? frame.fallback : null) ??
        (direction === 'out' && frame.kind === 'result' ? (frame.ok ? 'OK' : frame.error) :
        typeof frame.value === 'string' ? (frame.value.length <= 684 ? `${Buffer.from(frame.value, 'base64').length} B` : 'Oversized') :
        (frame.address ?? (typeof frame.connectionId === 'string' ? frame.connectionId : ''))),
      json: json.length > 2048 ? `${json.slice(0, 2048)}…` : json };
    traffic.push(log);
    if (traffic.length > logLimit) traffic.shift();
    history.record(log, frame, requestId);
    onChange();
  }

  async function start(host, port) {
    if (server || pending) throw new Error('Stop the current listener first');
    if (!getInterfaces().some((entry) => entry.address === host)) throw new Error('Select an available network interface');
    if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('Port must be between 1024 and 65535');
    const bearerToken = host === localHost ? null : randomBytes(24).toString('base64url');
    pending = startSimulator({ host, port, bearerToken, onActivity: record,
      matchWrite: (bytes) => mock.enabled ? compiled.match(bytes) : undefined });
    try {
      await new Promise((resolve, reject) => {
        const failed = (error) => { pending.off('listening', started); reject(error); };
        const started = () => { pending.off('error', failed); resolve(); };
        pending.once('error', failed).once('listening', started);
      });
      server = pending;
      server.setEcho(echo);
      endpoint = `ws://${host}:${port}/ble`;
      token = bearerToken;
      record({ action: 'listener.start', frame: { endpoint } });
    } catch (error) {
      if (error.code === 'EADDRINUSE') throw new Error(`Port ${port} is already in use`);
      throw error;
    } finally {
      pending = undefined;
    }
  }

  async function stop() {
    if (!server || pending) return;
    const current = server;
    pending = current;
    endpoint = null;
    token = null;
    try {
      await new Promise((resolve) => current.close(resolve));
      record({ action: 'listener.stop' });
    } finally {
      server = undefined;
      pending = undefined;
    }
  }

  return {
    start, stop, history,
    snapshot: () => ({ endpoint, token, echo, counts: { ...counts }, traffic: [...traffic],
      sessions: endpoint ? server.sessions() : [], interfaces: getInterfaces(),
      mock: { enabled: mock.enabled, count: compiled.count }, history: history.info() }),
    mockConfig: () => ({ ...mock, groups: compiled.groups, ruleLimit: mockRuleLimit, responseLimit: mockResponseLimit }),
    setMock: (enabled, source, persist = () => {}) => {
      if (typeof enabled !== 'boolean') throw new Error('无效的 Mock 开关');
      const next = compileDesktopMock(source);
      if (enabled && !next.count) throw new Error('启用 Mock 至少需要一条规则');
      persist({ enabled, source });
      mock = { enabled, source };
      compiled = next;
      onChange();
    },
    previewMock: (source, type, text) => {
      const result = compileDesktopMock(source).match(payloadBytes(type, text));
      if (!result) return null;
      return { name: result.name, responses: result.values.map((value) => {
        const bytes = Buffer.from(value, 'base64');
        return { text: bytes.toString('utf8'), hex: bytes.toString('hex').match(/../g).join(' ').toUpperCase() };
      }) };
    },
    clear: () => { traffic.length = 0; counts = { in: 0, out: 0 }; onChange(); },
    setEcho: (enabled) => {
      if (typeof enabled !== 'boolean') throw new Error('Invalid echo mode');
      echo = enabled;
      server?.setEcho(echo);
      onChange();
    },
    notify: (sessionId, connectionId, encoding, text) => {
      if (!endpoint) throw new Error('Listener is stopped');
      if (typeof text !== 'string' || text.length > 8192) throw new Error('Invalid payload');
      let bytes;
      if (encoding === 'hex') {
        const hex = text.replace(/\s/g, '');
        if (!/^(?:[\da-f]{2})+$/i.test(hex)) throw new Error('Enter complete hexadecimal byte pairs');
        bytes = Buffer.from(hex, 'hex');
      } else if (encoding === 'utf8') bytes = Buffer.from(text, 'utf8');
      else throw new Error('Unknown encoding');
      if (!bytes.length || bytes.length > 512) throw new Error('Payload must be 1–512 bytes');
      server.notify(sessionId, connectionId, bytes.toString('base64'));
    },
    disconnect: (sessionId, connectionId) => {
      if (!endpoint) throw new Error('Listener is stopped');
      server.disconnectLink(sessionId, connectionId);
    },
  };
}
