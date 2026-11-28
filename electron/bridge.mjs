import { randomBytes } from 'node:crypto';
import { networkInterfaces } from 'node:os';
import { mockResponseLimit, mockRuleLimit, payloadBytes } from 'ble2wifi-simulator/mock.mjs';
import { startSimulator } from 'ble2wifi-simulator/server.mjs';
import { decodeVciTrace, parseVciTrace } from 'ble2wifi-simulator/vci-replay.mjs';
import { describePacket, protocolPresets, compileProtocol } from 'ble2wifi-simulator/protocol.mjs';
import { createProjectMatcher } from 'ble2wifi-simulator/project.mjs';
import { createHistory } from './history.mjs';
import { compileDesktopMock, mockGroupDepthLimit, projectSettingsConfig } from './mock-text.mjs';

export const localHost = '127.0.0.1';
const logLimit = 250;
const emptyMockSource = JSON.stringify({ groups: [] });

function traceInfo(id, { name, group, trace }) {
  return { id, name, group, count: trace.exchanges.length, duplicates: trace.duplicates, unrelated: trace.unrelated,
    gatt: trace.gatt };
}

const playable = ({ count, ecu }) => Boolean(count || ecu);

function projectChoices(compiled) {
  if (!compiled.projects.some(({ scoped }) => scoped)) return [];
  const shared = compiled.projects.filter(({ scoped }) => !scoped);
  const choices = compiled.projects.filter(playable);
  if (shared.length > 1 && playable(compiled)) choices.unshift(compiled);
  return choices;
}

function selectProject(compiled, id) {
  if (id === undefined || id === '') return projectChoices(compiled)[0] ?? compiled;
  const selected = compiled.projects.find((project) => project.id === id);
  if (!selected) throw new Error('所选一级分组不存在，请重新选择模拟分组');
  return selected;
}

function projectInfo({ id = '', group, project, protocol, count, ecu }) {
  return { id, group, project, protocolName: protocol.name, count, ecuFormat: ecu?.format };
}

export function interfaces() {
  const entries = Object.entries(networkInterfaces()).flatMap(([name, addresses]) =>
    addresses.filter(({ family, internal }) => family === 'IPv4' && !internal)
      .map(({ address }) => ({ address, name })));
  return [{ address: localHost, name: 'Local only' }, ...entries];
}

export function createBridge(onChange = () => {}, getInterfaces = interfaces) {
  let server;
  let pending;
  let stopping;
  let resolveSocketClose;
  let endpoint = null;
  let token = null;
  let echo = true;
  let externalTrace;
  let activeVci;
  let runningProfile = null;
  let runningProject;
  let mock = { enabled: false, source: emptyMockSource };
  let compiled = compileDesktopMock(mock.source);
  let choices = [];
  let sequence = 0;
  let counts = { in: 0, out: 0 };
  const traffic = [];
  const history = createHistory();

  function matchRawMock(bytes) {
    if (!mock.enabled) return;
    const projects = compiled.projects.length ? compiled.projects : [compiled];
    let searched = false;
    for (const project of projects) {
      if (project.codec.framed) continue;
      searched = true;
      const result = project.match(bytes);
      if (result) return result;
    }
    return searched ? null : undefined;
  }

  function record({ sessionId = null, direction = 'system', action, frame = {}, requestId }) {
    if (direction === 'in' || direction === 'out') counts[direction]++;
    const json = JSON.stringify(frame);
    const log = { id: ++sequence, timestamp: Date.now(), sessionId, direction, action: action.slice(0, 96),
      summary: (action === 'mock.hit' ? frame.rule : action === 'mock.miss' ? frame.fallback :
        frame.packet ? `${Buffer.from(frame.packet.body, 'base64').length} B 指令体` :
        frame.reason ? [frame.status, frame.reason].filter(Boolean).join(' ') : null) ??
        (direction === 'out' && frame.kind === 'result' ? (frame.ok ? 'OK' : frame.error) :
        typeof frame.value === 'string' ? (frame.value.length <= 684 ? `${Buffer.from(frame.value, 'base64').length} B` : 'Oversized') :
        (frame.address ?? (typeof frame.connectionId === 'string' ? frame.connectionId : ''))),
      json: json.length > 2048 ? `${json.slice(0, 2048)}…` : json, packet: frame.packet };
    traffic.push(log);
    if (traffic.length > logLimit) traffic.shift();
    history.record(log, frame, requestId);
    if (action === 'socket.close' && direction === 'system' && resolveSocketClose && !server.sessions().length) {
      resolveSocketClose();
    }
    onChange();
  }

  async function start(host, port, profile = 'echo', name, address, sourceId = 'external', projectId) {
    if (server || pending) throw new Error('Stop the current listener first');
    if (!getInterfaces().some((entry) => entry.address === host)) throw new Error('Select an available network interface');
    if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('Port must be between 1024 and 65535');
    if (!['echo', 'vci', 'project'].includes(profile)) throw new Error('无效的模拟外设模式');
    const project = profile === 'project' ? selectProject(compiled, projectId) : undefined;
    if (project && (!mock.enabled || !playable(project))) throw new Error('请先在 Mock 管理中启用并保存指令体规则或 ECU 配置');
    let vci;
    let source;
    if (profile === 'vci') {
      source = sourceId === 'external' ? externalTrace : compiled.vciTraces?.get(sourceId);
      if (!source) throw new Error('请选择 Mock 管理中已保存的 VCI 日志，或打开日志文件');
      if (typeof name !== 'string' || !name.trim() || name.length > 64) throw new Error('请输入 App 查找的外设名称（1–64 字符）');
      const mac = typeof address === 'string' ? address.trim().toUpperCase() : '';
      if (!/^(?:[0-9A-F]{2}:){5}[0-9A-F]{2}$/.test(mac)) throw new Error('MAC 地址格式应为 XX:XX:XX:XX:XX:XX');
      vci = { name: name.trim(), address: mac, trace: source.trace };
    }
    const bearerToken = host === localHost ? null : randomBytes(24).toString('base64url');
    runningProfile = profile;
    try {
      pending = startSimulator({ host, port, bearerToken, onActivity: record, vci, project, matchWrite: matchRawMock });
      await new Promise((resolve, reject) => {
        const failed = (error) => { pending.off('listening', started); reject(error); };
        const started = () => { pending.off('error', failed); resolve(); };
        pending.once('error', failed).once('listening', started);
      });
      server = pending;
      server.setEcho(echo);
      endpoint = `ws://${host}:${port}/ble`;
      token = bearerToken;
      runningProject = project;
      activeVci = source ? traceInfo(sourceId, source) : null;
      const mockTextName = source?.name ?? (project ? project.group ?? project.project.name : compiled.tooling?.map(({ name }) => name).join('、'));
      record({ action: 'listener.start', frame: { endpoint, profile, mockTextName } });
    } catch (error) {
      runningProfile = null;
      if (error.code === 'EADDRINUSE') throw new Error(`Port ${port} is already in use`);
      throw error;
    } finally {
      pending = undefined;
    }
  }

  async function stop() {
    if (stopping) return stopping;
    if (!server || pending) return;
    const current = server;
    pending = current;
    endpoint = null;
    token = null;
    runningProfile = null;
    runningProject = undefined;
    activeVci = null;
    // The HTTP close callback can run before the WebSocket close events.
    const socketsClosed = current.sessions().length ?
      new Promise((resolve) => { resolveSocketClose = resolve; }) : undefined;
    stopping = Promise.all([socketsClosed, new Promise((resolve) => current.close(resolve))]).then(() => {
      record({ action: 'listener.stop' });
    }).finally(() => {
      server = undefined;
      pending = undefined;
      resolveSocketClose = undefined;
      stopping = undefined;
    });
    return stopping;
  }

  return {
    start, stop, history,
    loadVciTrace: (name, bytes) => {
      if (server || pending) throw new Error('请先停止监听');
      if (typeof name !== 'string' || !name.trim() || name.length > 255) throw new Error('VCI 文件名无效');
      externalTrace = { name, trace: parseVciTrace(decodeVciTrace(bytes)) };
      onChange();
    },
    snapshot: () => {
      const activeProject = runningProject ? projectInfo(runningProject) : null;
      const { project, protocolName, count, ecuFormat } = activeProject ?? choices[0] ?? projectInfo(compiled);
      return { endpoint, token, echo, counts: { ...counts }, traffic: [...traffic],
        vciSources: [...compiled.vciTraces ?? []].map(([id, source]) => traceInfo(id, source)),
        externalVci: externalTrace ? traceInfo('external', externalTrace) : null, activeVci, profile: runningProfile,
        sessions: endpoint ? server.sessions() : [], interfaces: getInterfaces(),
        mock: { enabled: mock.enabled, count, ecuFormat }, project, protocolName, projectChoices: choices,
        activeProject, history: history.info() };
    },
    mockConfig: () => ({ ...mock, groups: compiled.groups, ruleLimit: mockRuleLimit, responseLimit: mockResponseLimit,
      groupDepthLimit: mockGroupDepthLimit, ...projectSettingsConfig(compiled), presets: protocolPresets() }),
    setMock: (enabled, source, persist = () => {}) => {
      if ((server || pending) && runningProfile === 'project') throw new Error('请先停止项目监听，再修改项目、协议或指令体');
      if (typeof enabled !== 'boolean') throw new Error('无效的 Mock 开关');
      const next = compileDesktopMock(source);
      const nextChoices = projectChoices(next);
      if (enabled && !nextChoices.length && !playable(next)) throw new Error('启用 Mock 至少需要一条规则或 ECU 配置');
      persist({ enabled, source });
      mock = { enabled, source };
      compiled = next;
      choices = nextChoices.map(projectInfo);
      onChange();
    },
    protocolPreview: (profile, type, text) => {
      const codec = compileProtocol(profile);
      const body = payloadBytes(type, text, codec.maxBodyLength, codec.framed);
      const request = codec.encode('request', body, { counters: {} });
      const response = codec.encode('response', body, { request: request.fields, counters: {} });
      return { request: describePacket(request), response: describePacket(response) };
    },
    previewMock: (source, type, text, projectId) => {
      const draft = selectProject(compileDesktopMock(source), projectId);
      const request = draft.codec.encode('request', payloadBytes(type, text, draft.codec.requestBodyLimit, draft.codec.framed), { counters: {} });
      const result = createProjectMatcher(draft).handle(request.body);
      if (result.error) return null;
      const counters = {};
      return { name: result.name, request: describePacket(request), state: result.state, responses: result.values.map((value) => {
        const bytes = Buffer.from(value, 'base64');
        const packet = draft.codec.encode('response', bytes, { request: request.fields, counters });
        return { text: bytes.toString('utf8'), hex: bytes.toString('hex').match(/../g)?.join(' ').toUpperCase() ?? '', packet: describePacket(packet) };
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
      if (typeof text !== 'string' || text.length > 524288) throw new Error('Invalid payload');
      const codec = runningProject?.codec;
      let bytes;
      if (encoding === 'hex') {
        const hex = text.replace(/\s/g, '');
        if ((!hex && !codec?.framed) || !/^(?:[\da-f]{2})*$/i.test(hex)) throw new Error('Enter complete hexadecimal byte pairs');
        bytes = Buffer.from(hex, 'hex');
      } else if (encoding === 'utf8') bytes = Buffer.from(text, 'utf8');
      else throw new Error('Unknown encoding');
      const maxBytes = codec?.responseBodyLimit ?? 512;
      if (!bytes.length && !codec?.framed || bytes.length > maxBytes) throw new Error(`Payload must be 1–${maxBytes} bytes`);
      server.notify(sessionId, connectionId, bytes.toString('base64'));
    },
    disconnect: (sessionId, connectionId) => {
      if (!endpoint) throw new Error('Listener is stopped');
      server.disconnectLink(sessionId, connectionId);
    },
  };
}
