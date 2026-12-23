import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { networkInterfaces } from 'node:os';
import { fileURLToPath } from 'node:url';
import { mockResponseLimit, mockRuleLimit, payloadBytes } from 'ble2wifi-simulator/mock.mjs';
import { startSimulator } from 'ble2wifi-simulator/server.mjs';
import { describePacket, protocolPresets, compileProtocol } from 'ble2wifi-simulator/protocol.mjs';
import { createProjectMatcher } from 'ble2wifi-simulator/project.mjs';
import { createHistory } from './history.mjs';
import { compileDesktopMock, mockGroupDepthLimit, projectSettingsConfig } from './mock-text.mjs';

export const localHost = '127.0.0.1';
const logLimit = 250;
const emptyMockSource = JSON.stringify({ groups: [] });

// The generic device modules are optional at load time so legacy modes keep working even when the
// bundled simulator copy predates them. Files that exist are imported normally (errors propagate).
const simulatorFile = (relative) => fileURLToPath(new URL(`./node_modules/ble2wifi-simulator/${relative}`, import.meta.url));
const optionalSimulatorModule = async (relative) => existsSync(simulatorFile(relative)) ? import(`ble2wifi-simulator/${relative}`) : {};
const deviceRuntime = await optionalSimulatorModule('device.mjs');
const packsModule = await optionalSimulatorModule('packs.mjs');
const legacyPack = await optionalSimulatorModule('packs/legacy-vci.mjs');
const packLoader = await optionalSimulatorModule('pack-loader.mjs');
const captureModule = await optionalSimulatorModule('capture.mjs');

const legacyDecorator = typeof legacyPack.decorateLegacyActivity === 'function' ? legacyPack.decorateLegacyActivity : (activity) => {
  if (activity?.action !== 'mock.miss') return activity;
  const frame = activity.frame;
  if (frame?.request?.header !== '55aaf0f8' || frame.request.prefix !== '211802') return activity;
  const { length, sequence } = frame.request;
  const sequenceLabel = Number.isInteger(sequence) ? ` · 序号 ${sequence.toString(16).toUpperCase().padStart(2, '0')}` : '';
  return { ...activity, frame: { ...frame, reason: frame.fallback,
    fallback: `License 校验 21 18 02${sequenceLabel} · ${length} B · 无校验应答` } };
};

function isPlainObject(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function canonicalUuid(value) {
  if (typeof value !== 'string') return null;
  const text = value.trim().toLowerCase();
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(text)) return text;
  if (/^[0-9a-f]{4}$/.test(text)) return `0000${text}-0000-1000-8000-00805f9b34fb`;
  if (/^[0-9a-f]{8}$/.test(text)) return `${text}-0000-1000-8000-00805f9b34fb`;
  return null;
}

function propertyNames(properties) {
  if (Array.isArray(properties)) return properties.filter((name) => typeof name === 'string');
  if (Number.isInteger(properties)) {
    const names = [];
    for (const [bit, name] of [[2, 'read'], [4, 'writeWithoutResponse'], [8, 'write'], [16, 'notify'], [32, 'indicate']]) {
      if (properties & bit) names.push(name);
    }
    return names;
  }
  return [];
}

function deviceSummary(profile, builtin, meta = {}) {
  const services = (Array.isArray(profile?.gatt?.services) ? profile.gatt.services : []).map((service) => ({
    uuid: service.uuid,
    characteristics: (Array.isArray(service.characteristics) ? service.characteristics : []).map((characteristic) => {
      const properties = propertyNames(characteristic.properties);
      return { uuid: characteristic.uuid, properties,
        notify: properties.includes('notify'), indicate: properties.includes('indicate'),
        writable: properties.includes('write') || properties.includes('writeWithoutResponse') };
    }),
  }));
  const hookNames = Array.isArray(meta.hookNames) ? [...meta.hookNames] : [];
  const hookCount = Number.isInteger(meta.hookCount) ? meta.hookCount : hookNames.length;
  return { id: profile.id, name: profile.name, description: profile.description ?? '', category: profile.category ?? '',
    builtin, source: meta.source ?? (builtin ? 'builtin' : 'custom'), external: Boolean(meta.external),
    hookCount, hasHooks: hookCount > 0, hookNames,
    ...(typeof meta.sourceFile === 'string' ? { sourceFile: meta.sourceFile } : {}),
    deviceId: profile.peripheral?.deviceId ?? '', address: profile.peripheral?.address ?? '',
    peripheralName: profile.peripheral?.name ?? profile.name, rssi: profile.peripheral?.rssi ?? -46,
    serviceCount: services.length,
    characteristicCount: services.reduce((total, service) => total + service.characteristics.length, 0),
    services };
}

function compileDeviceProfile(profile, hooks) {
  if (typeof deviceRuntime.compileDevice !== 'function') throw new Error('通用设备运行时不可用');
  return deviceRuntime.compileDevice(hooks ? { profile, hooks } : profile);
}

function normalizedProfile(compiled, fallback) {
  for (const candidate of [compiled?.profile, compiled?.normalizedProfile, compiled?.schemaVersion === 3 ? compiled : undefined, fallback]) {
    if (candidate && typeof candidate === 'object' && !Array.isArray(candidate)) return structuredClone(candidate);
  }
  return fallback;
}

let builtinCache;
function builtinCatalog() {
  if (builtinCache) return builtinCache;
  const items = [];
  const listed = typeof packsModule.listPacks === 'function' ? packsModule.listPacks()
    : Array.isArray(packsModule.builtinPacks) ? packsModule.builtinPacks
    : Array.isArray(packsModule.packs) ? packsModule.packs : [];
  for (const entry of Array.isArray(listed) ? listed : []) {
    let profile;
    if (typeof entry === 'string' && typeof packsModule.getPack === 'function') {
      const pack = packsModule.getPack(entry);
      profile = pack?.profile ?? pack;
    } else if (entry && typeof entry === 'object') {
      if (entry.schemaVersion === 3) profile = entry;
      else if (entry.profile && typeof entry.profile === 'object') profile = entry.profile;
      else if (typeof entry.id === 'string' && typeof packsModule.getPack === 'function') {
        const pack = packsModule.getPack(entry.id);
        profile = pack?.profile ?? pack;
      }
    }
    if (!profile || typeof profile !== 'object' || typeof profile.id !== 'string') continue;
    const compiled = typeof deviceRuntime.compileDevice === 'function' ? deviceRuntime.compileDevice(profile) : undefined;
    items.push({ profile: normalizedProfile(compiled, profile), builtin: true });
  }
  builtinCache = items;
  return builtinCache;
}

const playable = ({ count, ecu, thinkcar }) => Boolean(count || ecu || thinkcar);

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

function projectInfo({ id = '', group, project, protocol, count, ecu, thinkcar }) {
  return { id, group, project, protocolName: protocol.name, count, ecuFormat: ecu?.format, thinkcarProfile: thinkcar?.name };
}

function activeToolingFile(runningProject, compiled) {
  if (!runningProject) return null;
  const projects = runningProject === compiled ? compiled.projects.filter(({ scoped, activeFile }) => !scoped && activeFile) : [runningProject];
  if (projects.length !== 1 || !projects[0].activeFile) return null;
  const { id, activeFile: file } = projects[0];
  return { id, file };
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
  let lastLanListener;
  let echo = true;
  let runningProfile = null;
  let runningProject;
  let runningDevices = [];
  let startingDeviceIds = new Set();
  let multiDevice = false;
  let deviceStates = {};
  let customDevices = [];
  let externalPacks = [];
  let deviceWarning = null;
  let mock = { enabled: false, source: emptyMockSource };
  let compiled = compileDesktopMock(mock.source);
  let choices = [];
  let sequence = 0;
  let counts = { in: 0, out: 0 };
  const traffic = [];
  const history = createHistory();

  function externalCatalogItem(pack) {
    return { profile: pack.profile, builtin: true, source: 'pack', external: true,
      hookCount: pack.hookCount, hookNames: pack.hookNames, sourceFile: pack.sourceFile, hooks: pack.hooks };
  }

  function catalogItems() {
    return [
      ...builtinCatalog().map((item) => ({ ...item, source: 'builtin' })),
      ...externalPacks.map(externalCatalogItem),
      ...customDevices.map((profile) => ({ profile, builtin: false, source: 'custom' })),
    ];
  }

  function deviceLibraryItem(item) {
    return { ...deviceSummary(item.profile, item.builtin, item), profile: structuredClone(item.profile) };
  }

  function findDevice(deviceId) {
    const items = catalogItems();
    if (deviceId === undefined || deviceId === null || deviceId === '') return items[0];
    return items.find((item) => item.profile.id === deviceId);
  }

  function activeDeviceSummaries() {
    return runningDevices.map((entry) => ({ ...deviceSummary(entry.profile, entry.builtin, entry),
      profile: structuredClone(entry.profile) }));
  }

  function registerExternalPack(pack, fallbackSourceFile) {
    if (!pack || typeof pack !== 'object') throw new Error('外部 Pack 数据无效');
    const hooks = pack.hooks ?? null;
    const compiledDevice = compileDeviceProfile(pack.profile, hooks ?? undefined);
    const profile = normalizedProfile(compiledDevice, pack.profile);
    if (typeof profile?.id !== 'string' || !profile.id) throw new Error('外部 Pack 的 profile 缺少有效 id');
    const items = catalogItems();
    if (items.some((item) => item.profile.id === profile.id)) throw new Error(`设备 ID 已存在：${profile.id}`);
    const address = profile.peripheral?.address;
    if (address && items.some((item) => item.profile.peripheral?.address === address)) {
      throw new Error(`设备地址已被占用：${address}`);
    }
    const deviceId = profile.peripheral?.deviceId;
    if (deviceId && items.some((item) => item.profile.peripheral?.deviceId === deviceId)) {
      throw new Error(`设备 deviceId 已被占用：${deviceId}`);
    }
    const hookNames = hooks && typeof hooks === 'object'
      ? Object.keys(hooks).filter((name) => typeof hooks[name] === 'function') : [];
    const entry = { id: profile.id, name: profile.name, description: profile.description ?? '', category: profile.category ?? '',
      profile, hooks, hookCount: hookNames.length, hookNames,
      sourceFile: typeof pack.sourceFile === 'string' && pack.sourceFile ? pack.sourceFile : (fallbackSourceFile ?? null),
      external: true };
    externalPacks.push(entry);
    onChange();
    return deviceLibraryItem(externalCatalogItem(entry));
  }

  function deviceStateKey(entry) {
    return entry.profile.peripheral?.deviceId ?? entry.profile.id;
  }

  function currentDeviceStates() {
    if (!runningDevices.length) return {};
    let raw;
    try {
      if (typeof server?.deviceStates === 'function') raw = server.deviceStates();
      else if (typeof server?.deviceState === 'function') {
        const single = server.deviceState();
        if (single && typeof single === 'object') raw = { [deviceStateKey(runningDevices[0])]: single };
      }
    } catch {}
    const next = {};
    for (const entry of runningDevices) {
      const key = deviceStateKey(entry);
      const value = raw && typeof raw === 'object' ? raw[key] : undefined;
      if (value && typeof value === 'object') next[key] = structuredClone(value);
      else if (deviceStates[key] && typeof deviceStates[key] === 'object') next[key] = structuredClone(deviceStates[key]);
      else next[key] = structuredClone(entry.profile.state ?? {});
    }
    deviceStates = next;
    return structuredClone(deviceStates);
  }

  function runningDeviceForLink(link) {
    if (!link || typeof link !== 'object') return null;
    if (typeof link.deviceId === 'string' && link.deviceId) {
      return runningDevices.find((entry) => deviceStateKey(entry) === link.deviceId)
        ?? runningDevices.find((entry) => entry.profile.id === link.deviceId)
        ?? null;
    }
    return runningDevices.length === 1 ? runningDevices[0] : null;
  }

  function resolveNotifyTarget(target, sessionId, connectionId) {
    const session = (server?.sessions?.() ?? []).find((item) => item.id === sessionId);
    if (!session) throw new Error('会话不存在或已断开');
    const link = session.links?.find((item) => item.id === connectionId);
    if (!link) throw new Error('链路不存在或已断开');
    const entry = runningDeviceForLink(link);
    if (!entry) throw new Error('链路对应的设备不在运行中');
    const candidates = [];
    for (const service of entry.profile.gatt?.services ?? []) {
      for (const characteristic of service.characteristics ?? []) {
        const properties = propertyNames(characteristic.properties);
        if (properties.includes('notify') || properties.includes('indicate')) {
          candidates.push({ serviceUuid: canonicalUuid(service.uuid), characteristicUuid: canonicalUuid(characteristic.uuid) });
        }
      }
    }
    let chosen;
    if (target === undefined || target === null) {
      if (!candidates.length) throw new Error('当前设备没有可通知的特征');
      if (candidates.length > 1) throw new Error('请选择要通知的特征');
      chosen = candidates[0];
    } else {
      if (!isPlainObject(target)) throw new Error('通知目标格式无效');
      const serviceUuid = canonicalUuid(target.serviceUuid);
      const characteristicUuid = canonicalUuid(target.characteristicUuid);
      if (!serviceUuid || !characteristicUuid) throw new Error('通知目标必须包含服务与特征 UUID');
      chosen = candidates.find((item) => item.serviceUuid === serviceUuid && item.characteristicUuid === characteristicUuid);
      if (!chosen) throw new Error('通知目标不存在或不支持通知');
    }
    const subscribed = (link.subscriptions ?? []).some((item) =>
      canonicalUuid(item.serviceUuid) === chosen.serviceUuid && canonicalUuid(item.characteristicUuid) === chosen.characteristicUuid);
    if (!subscribed) throw new Error('通知目标特征尚未订阅');
    return chosen;
  }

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

  function record(activity) {
    const decorated = legacyDecorator(activity) ?? activity;
    let { sessionId = null, direction = 'system', action, frame = {}, requestId } = decorated;
    if (!frame || typeof frame !== 'object') frame = {};
    if (direction === 'in' || direction === 'out') counts[direction]++;
    const json = JSON.stringify(frame);
    const log = { id: ++sequence, timestamp: Date.now(), sessionId, direction, action: action.slice(0, 96),
      ...(typeof frame.value === 'string' ? { value: frame.value } : {}),
      summary: (action === 'behavior.hit' ? frame.rule : action === 'behavior.miss' ? frame.characteristic :
        action === 'state.change' ? (Array.isArray(frame.keys) ? frame.keys.join(', ') : '设备状态手动更新') :
        action === 'mock.hit' ? frame.rule : action === 'mock.miss' ? frame.fallback :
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
    onChange(action);
  }

  async function start(host, port, profile = 'echo', selection) {
    if (server || pending) throw new Error('Stop the current listener first');
    if (!getInterfaces().some((entry) => entry.address === host)) throw new Error('Select an available network interface');
    if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('Port must be between 1024 and 65535');
    if (!['echo', 'project', 'device'].includes(profile)) throw new Error('无效的模拟外设模式');
    const project = profile === 'project' ? selectProject(compiled, selection) : undefined;
    if (project && (!mock.enabled || !playable(project))) throw new Error('请先在 Mock 管理中启用并保存指令体规则或 ECU 配置');
    let selectedDevices = [];
    let useDeviceList = false;
    if (profile === 'device') {
      useDeviceList = Array.isArray(selection);
      if (useDeviceList) {
        const ids = [...new Set(selection)];
        if (!ids.length) throw new Error('请至少选择一台设备');
        selectedDevices = ids.map((id) => {
          if (typeof id !== 'string' || !id) throw new Error('无效的设备 ID');
          const item = findDevice(id);
          if (!item) throw new Error(`所选设备不存在：${id}`);
          return { ...item, compiled: compileDeviceProfile(item.profile, item.hooks) };
        });
      } else {
        if (selection !== undefined && selection !== null && selection !== '' && typeof selection !== 'string') {
          throw new Error('无效的设备选择');
        }
        const item = findDevice(selection);
        if (!item) throw new Error(selection === undefined || selection === null || selection === '' ? '设备库中没有可用设备' : `所选设备不存在：${selection}`);
        selectedDevices = [{ ...item, compiled: compileDeviceProfile(item.profile, item.hooks) }];
      }
    }
    const normalizedDevices = selectedDevices.map((item) => normalizedProfile(item.compiled, item.profile));
    const launchDevices = selectedDevices.map((item, index) => item.hooks
      ? { profile: normalizedDevices[index], hooks: item.hooks } : normalizedDevices[index]);
    const nextEndpoint = `ws://${host}:${port}/ble`;
    const previousToken = lastLanListener?.endpoint === nextEndpoint ? lastLanListener.token : undefined;
    const bearerToken = host === localHost ? null : previousToken ?? randomBytes(24).toString('base64url');
    runningProfile = profile;
    startingDeviceIds = new Set(selectedDevices.map((item) => item.profile.id));
    try {
      const options = { host, port, bearerToken, onActivity: record, project };
      if (profile === 'device') {
        if (useDeviceList) options.devices = launchDevices;
        else options.device = launchDevices[0];
      } else {
        options.matchWrite = matchRawMock;
      }
      pending = startSimulator(options);
      await new Promise((resolve, reject) => {
        const failed = (error) => { pending.off('listening', started); reject(error); };
        const started = () => { pending.off('error', failed); resolve(); };
        pending.once('error', failed).once('listening', started);
      });
      server = pending;
      server.setEcho(echo);
      endpoint = nextEndpoint;
      lastLanListener = bearerToken ? { endpoint, token: bearerToken } : undefined;
      runningProject = project;
      if (profile === 'device') {
        runningDevices = selectedDevices.map((item, index) => ({ profile: normalizedDevices[index], builtin: item.builtin,
          source: item.source, external: item.external, hookCount: item.hookCount ?? 0, hookNames: item.hookNames ?? [],
          sourceFile: item.sourceFile }));
        multiDevice = useDeviceList;
        deviceStates = {};
        currentDeviceStates();
        record({ action: 'listener.start', frame: useDeviceList
          ? { endpoint, profile, multiDevice: true, deviceIds: normalizedDevices.map((device) => device.id),
            deviceNames: normalizedDevices.map((device) => device.name) }
          : { endpoint, profile, deviceId: normalizedDevices[0].id, deviceName: normalizedDevices[0].name } });
      } else {
        runningDevices = [];
        multiDevice = false;
        deviceStates = {};
        const mockTextName = project ? project.group ?? project.project.name : compiled.tooling?.map(({ name }) => name).join('、');
        record({ action: 'listener.start', frame: { endpoint, profile, mockTextName } });
      }
    } catch (error) {
      runningProfile = null;
      runningProject = undefined;
      runningDevices = [];
      multiDevice = false;
      deviceStates = {};
      startingDeviceIds = new Set();
      if (error.code === 'EADDRINUSE') throw new Error(`Port ${port} is already in use`);
      throw error;
    } finally {
      pending = undefined;
      startingDeviceIds = new Set();
    }
  }

  async function stop() {
    if (stopping) return stopping;
    if (!server || pending) return;
    const current = server;
    pending = current;
    endpoint = null;
    runningProfile = null;
    runningProject = undefined;
    runningDevices = [];
    multiDevice = false;
    deviceStates = {};
    startingDeviceIds = new Set();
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
    snapshot: () => {
      const token = endpoint ? lastLanListener?.token ?? null : null;
      const activeProject = runningProject ? projectInfo(runningProject) : null;
      const { project, protocolName, count, ecuFormat, thinkcarProfile } = activeProject ?? choices[0] ?? projectInfo(compiled);
      const devices = catalogItems().map((item) => deviceSummary(item.profile, item.builtin, item));
      const activeDevices = activeDeviceSummaries();
      const deviceStatesSnapshot = currentDeviceStates();
      const activeDevice = activeDevices[0] ?? null;
      const deviceState = activeDevice ? (deviceStatesSnapshot[deviceStateKey(runningDevices[0])] ?? {}) : null;
      return { endpoint, token, echo, counts: { ...counts }, traffic: [...traffic],
        profile: runningProfile,
        sessions: endpoint ? server.sessions() : [], interfaces: getInterfaces(),
        mock: { enabled: mock.enabled, count, ecuFormat, thinkcarProfile }, project, protocolName, projectChoices: choices,
        activeProject, activeTooling: activeToolingFile(runningProject, compiled), history: history.info(),
        devices, deviceWarning: deviceWarning ?? null, activeDevice, deviceState,
        activeDevices, deviceStates: deviceStatesSnapshot, multiDevice: Boolean(runningProfile === 'device' && multiDevice) };
    },
    deviceLibrary: () => ({ devices: catalogItems().map(deviceLibraryItem) }),
    // Convert a ble2wifi-capture transcript into a draft profile only; never touch the device library or devices.json.
    captureToProfile: (capture) => {
      if (typeof captureModule.validateCapture !== 'function' || typeof captureModule.captureToProfile !== 'function') {
        throw new Error('抓包导入不可用，请更新 ble2wifi-simulator 安装');
      }
      const profile = captureModule.captureToProfile(capture);
      return { profile };
    },
    validateDevice: (profile) => {
      if (!isPlainObject(profile)) throw new Error('设备 Profile 必须是 JSON 对象');
      const compiledDevice = compileDeviceProfile(profile);
      const normalized = normalizedProfile(compiledDevice, profile);
      return { id: normalized.id, name: normalized.name,
        services: compiledDevice.services?.length ?? 0,
        characteristics: compiledDevice.characteristics?.size ?? 0,
        profile: normalized };
    },
    saveDevice: (profile, persist = () => {}) => {
      if (!isPlainObject(profile)) throw new Error('设备 Profile 必须是 JSON 对象');
      const compiledDevice = compileDeviceProfile(profile);
      const normalized = normalizedProfile(compiledDevice, profile);
      const { id } = normalized;
      if (typeof id !== 'string' || !id) throw new Error('设备 Profile 缺少有效 id');
      if (catalogItems().some((item) => item.builtin && item.profile.id === id)) throw new Error('内置设备不可修改，请复制为自定义设备');
      if (startingDeviceIds.has(id) || (runningProfile === 'device' && runningDevices.some((entry) => entry.profile.id === id))) {
        throw new Error('运行中的设备不可修改，请先停止监听');
      }
      const index = customDevices.findIndex((item) => item.id === id);
      const next = index === -1 ? [...customDevices, normalized] : customDevices.map((item, at) => at === index ? normalized : item);
      persist(structuredClone(next));
      customDevices = next;
      deviceWarning = null;
      onChange();
      return { id };
    },
    deleteDevice: (id, persist = () => {}) => {
      if (typeof id !== 'string' || !id) throw new Error('设备 ID 无效');
      if (catalogItems().some((item) => item.builtin && item.profile.id === id)) throw new Error('内置设备不可删除');
      if (!customDevices.some((item) => item.id === id)) throw new Error('设备不存在或已被删除');
      if (startingDeviceIds.has(id) || (runningProfile === 'device' && runningDevices.some((entry) => entry.profile.id === id))) {
        throw new Error('运行中的设备不可删除，请先停止监听');
      }
      const next = customDevices.filter((item) => item.id !== id);
      persist(structuredClone(next));
      customDevices = next;
      deviceWarning = null;
      onChange();
      return { id };
    },
    setDeviceState: (state, deviceId) => {
      if (!(server && runningProfile === 'device' && !pending)) throw new Error('仅通用设备模拟运行时可更新设备状态');
      if (!isPlainObject(state)) throw new Error('设备状态必须是 JSON 对象');
      let payload;
      try { payload = JSON.parse(JSON.stringify(state)); } catch { throw new Error('设备状态必须是有效的 JSON 对象'); }
      if (!isPlainObject(payload)) throw new Error('设备状态必须是 JSON 对象');
      if (typeof server.setState !== 'function') throw new Error('当前服务端不支持更新设备状态');
      let entry;
      if (deviceId === undefined || deviceId === null || deviceId === '') {
        if (runningDevices.length > 1) throw new Error('多设备模拟必须指定 deviceId');
        entry = runningDevices[0];
      } else {
        if (typeof deviceId !== 'string') throw new Error('设备 ID 无效');
        entry = runningDevices.find((item) => deviceStateKey(item) === deviceId || item.profile.id === deviceId);
        if (!entry) throw new Error(`设备不在运行中：${deviceId}`);
      }
      if (!entry) throw new Error('Listener is stopped');
      const key = deviceStateKey(entry);
      const explicit = deviceId !== undefined && deviceId !== null && deviceId !== '';
      if (runningDevices.length === 1 && !explicit && !multiDevice) server.setState(payload);
      else server.setState(payload, key);
      currentDeviceStates();
      onChange();
      return { state: structuredClone(deviceStates[key] ?? {}), deviceId: key, deviceStates: structuredClone(deviceStates) };
    },
    loadExternalPackSource: async (source, filename) => {
      if (typeof packLoader.loadPackSource !== 'function') throw new Error('外部 Pack 加载器不可用，请更新 ble2wifi-simulator 安装');
      if (typeof source !== 'string' || !source.trim()) throw new Error('Pack 源码必须为非空字符串');
      const pack = await packLoader.loadPackSource(source, filename);
      return registerExternalPack(pack, filename);
    },
    loadExternalPackFile: async (file) => {
      if (typeof packLoader.loadPackFile !== 'function') throw new Error('外部 Pack 加载器不可用，请更新 ble2wifi-simulator 安装');
      if (typeof file !== 'string' || !file.trim()) throw new Error('Pack 文件路径必须为非空字符串');
      const pack = await packLoader.loadPackFile(file);
      return registerExternalPack(pack, file);
    },
    restoreDevices: (profiles) => {
      if (!Array.isArray(profiles)) {
        customDevices = [];
        deviceWarning = '未能加载设备库。自定义设备未启用，内置设备仍可用。';
        return deviceWarning;
      }
      if ((server || pending) && runningProfile === 'device') throw new Error('请先停止设备监听，再重新加载设备库');
      const normalized = [];
      const ids = new Set();
      const builtinIds = new Set(catalogItems().filter((item) => item.builtin).map((item) => item.profile.id));
      try {
        for (const entry of profiles) {
          if (!isPlainObject(entry)) throw new Error('设备 Profile 必须是 JSON 对象');
          const compiledDevice = compileDeviceProfile(entry);
          const profile = normalizedProfile(compiledDevice, entry);
          if (typeof profile.id !== 'string' || !profile.id) throw new Error('设备 Profile 缺少有效 id');
          if (builtinIds.has(profile.id)) throw new Error(`设备 ID 与内置设备冲突：${profile.id}`);
          if (ids.has(profile.id)) throw new Error(`设备 ID 重复：${profile.id}`);
          ids.add(profile.id);
          normalized.push(profile);
        }
      } catch (error) {
        customDevices = [];
        deviceWarning = `未能加载设备库：${error.message}。自定义设备未启用，内置设备仍可用。`;
        return deviceWarning;
      }
      customDevices = normalized;
      deviceWarning = null;
      return undefined;
    },
    setDeviceWarning: (warning) => {
      deviceWarning = typeof warning === 'string' && warning ? warning : null;
      if (deviceWarning) customDevices = [];
      return deviceWarning;
    },
    mockConfig: () => ({ ...mock, groups: compiled.groups, ruleLimit: mockRuleLimit, responseLimit: mockResponseLimit,
      groupDepthLimit: mockGroupDepthLimit, ...projectSettingsConfig(compiled), presets: protocolPresets() }),
    setMock: (enabled, source, persist = () => {}) => {
      if ((server || pending) && runningProfile === 'project') throw new Error('请先停止项目监听，再修改项目、协议或指令体');
      if (typeof enabled !== 'boolean') throw new Error('无效的 Mock 开关');
      const next = compileDesktopMock(source);
      const nextChoices = projectChoices(next);
      if (enabled && !nextChoices.length && !playable(next)) throw new Error('启用 Mock 至少需要一条规则、ECU 配置或 Thinkcar 接头模拟');
      const config = { enabled, source: next.source ?? source };
      persist(config);
      mock = config;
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
    notify: (sessionId, connectionId, encoding, text, target) => {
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
      let resolvedTarget;
      if (runningProfile === 'device') {
        if (!runningDevices.length) throw new Error('Listener is stopped');
        resolvedTarget = resolveNotifyTarget(target, sessionId, connectionId);
      }
      server.notify(sessionId, connectionId, bytes.toString('base64'), resolvedTarget);
    },
    disconnect: (sessionId, connectionId) => {
      if (!endpoint) throw new Error('Listener is stopped');
      server.disconnectLink(sessionId, connectionId);
    },
  };
}
