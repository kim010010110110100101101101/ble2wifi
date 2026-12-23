import { randomUUID, timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';
import { pathToFileURL } from 'node:url';
import { WebSocket, WebSocketServer } from 'ws';
import { compileDevice, createDeviceRuntime } from './device.mjs';
import { createLegacyDriver, device } from './packs/legacy-vci.mjs';
import { isGattStatus } from './gatt-error.mjs';
import { wireUuid } from './uuid.mjs';
import { translate } from './i18n.mjs';

export { device };

const path = '/ble';
const limit = 64 * 1024;

// Activity frames mix protocol data with diagnostic text. Translate only the known
// diagnostic fields (never payloads, values or user data) when emitting to callers.
function localizeDiagnosticFrame(frame) {
  if (!frame || typeof frame !== 'object') return frame;
  let localized = null;
  for (const key of ['reason', 'fallback']) {
    if (typeof frame[key] === 'string') {
      const translated = translate(frame[key]);
      if (translated !== frame[key]) { localized ??= { ...frame }; localized[key] = translated; }
    }
  }
  return localized ?? frame;
}

// Hosts that are loopback-only and therefore safe to listen on without a Bearer
// token: IPv4 127.0.0.0/8, IPv6 ::1 and the conventional localhost name.
export function isLoopbackHost(host) {
  if (typeof host !== 'string') return false;
  const lower = host.trim().toLowerCase();
  return lower === 'localhost' || lower === '::1' || lower === '[::1]' || /^127(?:\.\d{1,3}){3}$/.test(lower);
}

// WS v1 server composed from a driver: { project } -> legacy VCI driver, { device } -> generic
// device runtime (raw DeviceProfile / compiled device / built-in pack), no arguments -> Echo.
export function startSimulator({ host = '127.0.0.1', port = 8765, bearerToken, onActivity = () => {},
  matchWrite, project: compiled, device: deviceInput, devices: devicesInput, echo = true, hooks, clock, scheduler } = {}) {
  if (!isLoopbackHost(host) && !bearerToken) throw new Error('LAN listening requires a Bearer token');
  const devicesMode = devicesInput !== undefined;
  if (devicesMode) {
    if (deviceInput !== undefined && deviceInput !== null) throw new Error('devices cannot be combined with device or project');
    if (compiled) throw new Error('devices cannot be combined with device or project');
    if (!Array.isArray(devicesInput) || devicesInput.length === 0) throw new Error('devices must be a non-empty array');
  }
  const deviceMode = devicesMode || (!compiled && deviceInput !== undefined && deviceInput !== null);
  const authorization = bearerToken ? Buffer.from(`Bearer ${bearerToken}`) : null;
  const server = createServer((_request, response) => response.writeHead(404).end());
  const sockets = new WebSocketServer({ noServer: true, maxPayload: limit });
  const peers = new Map();
  const linkContexts = new Map();
  let connecting = null;
  let echoEnabled = echo !== false;
  const notifyLimit = compiled?.codec.responseBodyLimit ?? 512;
  let drivers;

  // Link tokens restart per driver (`link-1`, …), so link contexts are keyed by
  // driver index + token to keep two devices' links apart.
  const linkKey = (driverIndex, linkToken) => driverIndex + ':' + linkToken;

  // Resolves a driver callback (linkToken/connectionId) to its peer session.
  // Also supports callbacks emitted from inside driver.connect before the token was returned.
  function contextFor(driverIndex, event = {}) {
    if (event.linkToken) {
      const known = linkContexts.get(linkKey(driverIndex, event.linkToken));
      if (known) return known;
      if (connecting && connecting.driverIndex === driverIndex &&
          (event.connectionId === undefined || event.connectionId === connecting.connectionId)) {
        const context = { peer: connecting.peer, connectionId: connecting.connectionId };
        linkContexts.set(linkKey(driverIndex, event.linkToken), context);
        return context;
      }
    }
    if (connecting && connecting.driverIndex === driverIndex && event.connectionId !== undefined &&
        event.connectionId === connecting.connectionId) {
      return { peer: connecting.peer, connectionId: connecting.connectionId };
    }
    return undefined;
  }

  function reportActivity(driverIndex, event = {}) {
    const context = contextFor(driverIndex, event);
    const frame = localizeDiagnosticFrame(event.frame ?? {});
    if (!context) { onActivity({ direction: 'system', action: event.action, frame, requestId: event.requestId }); return; }
    const connectionId = event.connectionId ?? context.connectionId;
    onActivity({ sessionId: context.peer.id, direction: 'system', action: event.action,
      frame: connectionId === undefined ? frame : { connectionId, ...frame }, requestId: event.requestId });
  }

  function emitNotification(driverIndex, event = {}) {
    const context = contextFor(driverIndex, event);
    if (!context) return;
    const { linkToken, connectionId: _connectionId, requestId, ...fields } = event;
    context.peer.send({ kind: 'event', event: 'notification', connectionId: context.connectionId, ...fields },
      undefined, requestId);
  }

  function emitDisconnected(driverIndex, event = {}) {
    const context = contextFor(driverIndex, event);
    if (!context) return;
    const { peer, connectionId } = context;
    if (event.linkToken === undefined || peer.links.get(connectionId)?.linkToken === event.linkToken) peer.links.delete(connectionId);
    if (event.linkToken !== undefined) linkContexts.delete(linkKey(driverIndex, event.linkToken));
    peer.send({ kind: 'event', event: 'disconnected', connectionId }, undefined, event.requestId);
  }

  function hostOptionsFor(driverIndex) {
    const hostOptions = {
      emitNotification: (event) => emitNotification(driverIndex, event),
      emitDisconnected: (event) => emitDisconnected(driverIndex, event),
      onActivity: (event) => reportActivity(driverIndex, event),
    };
    if (hooks !== undefined) hostOptions.hooks = hooks;
    if (clock !== undefined) hostOptions.clock = clock;
    if (scheduler !== undefined) hostOptions.scheduler = scheduler;
    return hostOptions;
  }

  if (deviceMode) {
    const inputs = devicesMode ? devicesInput : [deviceInput];
    const compiledDevices = inputs.map((input) => compileDevice(input));
    const seenDeviceIds = new Set();
    const seenAddresses = new Set();
    for (const entry of compiledDevices) {
      const { deviceId, address } = entry.peripheral;
      if (seenDeviceIds.has(deviceId) || seenAddresses.has(address)) {
        throw new Error('Duplicate deviceId or address: ' + deviceId + ' (' + address + ')');
      }
      seenDeviceIds.add(deviceId);
      seenAddresses.add(address);
    }
    drivers = compiledDevices.map((entry, index) => createDeviceRuntime(entry, hostOptionsFor(index)));
  } else {
    drivers = [createLegacyDriver({ project: compiled, matchWrite, echo: echoEnabled,
      emitNotification: (event) => emitNotification(0, event),
      emitDisconnected: (event) => emitDisconnected(0, event),
      onActivity: (event) => reportActivity(0, event) })];
  }

  server.on('connection', (socket) => {
    onActivity({ direction: 'system', action: 'tcp.open',
      frame: { address: socket.remoteAddress, port: socket.remotePort } });
  });
  server.on('clientError', (error, socket) => {
    onActivity({ direction: 'system', action: 'http.rejected',
      frame: { address: socket.remoteAddress, reason: error.code ?? 'Invalid HTTP request' } });
    socket.destroy();
  });

  server.on('upgrade', (request, socket, head) => {
    const provided = Buffer.from(request.headers.authorization ?? '');
    const accepted = !authorization || (provided.length === authorization.length && timingSafeEqual(provided, authorization));
    const status = request.url !== path ? '404 Not Found' :
      request.headers.origin ? '403 Forbidden' : !accepted ? '401 Unauthorized' :
      peers.size >= 32 ? '503 Service Unavailable' : null;
    if (status) {
      onActivity({ direction: 'system', action: 'ws.rejected', frame: { address: socket.remoteAddress,
        status: Number(status.slice(0, 3)), reason: request.url !== path ? 'Expected /ble' :
          request.headers.origin ? 'Browser origin is not allowed' :
          !accepted ? 'Missing or invalid Bearer token' : 'Session limit reached',
        authorizationPresent: provided.length > 0 } });
      return socket.end(`HTTP/1.1 ${status}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
    }
    sockets.handleUpgrade(request, socket, head, (client) => sockets.emit('connection', client, request));
  });

  function deviceDriverById(deviceId) {
    return drivers.find((entry) => entry.peripheral.deviceId === deviceId);
  }

  Object.assign(server, {
    sessions: () => Array.from(peers.values(), ({ id, address, openedAt, links, scanId }) => ({
      id, address, openedAt, scanning: scanId !== null,
      links: Array.from(links, ([connectionId, link]) => {
        let info = {};
        try { info = link.driver.linkInfo(link.linkToken) ?? {}; } catch {}
        return { id: connectionId, ...(deviceMode ? { deviceId: link.driver.peripheral.deviceId } : {}),
          subscribed: Boolean(info.subscribed), value: info.value ?? '',
          ...(Array.isArray(info.subscriptions) ? { subscriptions: info.subscriptions } : {}) };
      }),
    })),
    setEcho: (enabled) => { echoEnabled = enabled !== false; for (const entry of drivers) entry.setEcho?.(enabled); },
    deviceStates: () => {
      if (!deviceMode) return null;
      const states = {};
      for (const entry of drivers) states[entry.peripheral.deviceId] = entry.stateSnapshot?.() ?? {};
      return states;
    },
    deviceState: (deviceId) => {
      if (!deviceMode) return null;
      if (devicesMode) {
        if (deviceId === undefined || deviceId === null) throw new Error('deviceId is required in multi-device mode');
        const entry = deviceDriverById(deviceId);
        if (!entry) throw new Error('Unknown device: ' + deviceId);
        return entry.stateSnapshot?.() ?? {};
      }
      if (deviceId !== undefined && deviceId !== null && deviceId !== drivers[0].peripheral.deviceId) {
        throw new Error('Unknown device: ' + deviceId);
      }
      return drivers[0].stateSnapshot?.() ?? {};
    },
    setState: (nextState, deviceId) => {
      if (!deviceMode) throw new Error('Unsupported operation');
      let entry;
      if (devicesMode) {
        if (deviceId === undefined || deviceId === null) throw new Error('deviceId is required in multi-device mode');
        entry = deviceDriverById(deviceId);
        if (!entry) throw new Error('Unknown device: ' + deviceId);
      } else {
        if (deviceId !== undefined && deviceId !== null && deviceId !== drivers[0].peripheral.deviceId) {
          throw new Error('Unknown device: ' + deviceId);
        }
        entry = drivers[0];
      }
      if (typeof entry.setState !== 'function') throw new Error('Unsupported operation');
      return entry.setState(nextState);
    },
    notify: (sessionId, connectionId, value, target, fallbackTarget) => {
      target = target ?? fallbackTarget;
      const peer = peers.get(sessionId);
      const link = peer?.links.get(connectionId);
      if (!link || peer.socket.readyState !== WebSocket.OPEN) throw new Error('Link is not subscribed');
      if (!deviceMode) {
        const info = link.driver.linkInfo(link.linkToken);
        if (!info.subscribed) throw new Error('Link is not subscribed');
      }
      if (!validValue(value, notifyLimit)) throw new Error('Invalid value');
      return link.driver.notifyManual(link.linkToken, { value, target });
    },
    disconnectLink: (sessionId, connectionId) => {
      const peer = peers.get(sessionId);
      const link = peer?.links.get(connectionId);
      if (!link) throw new Error('Link is no longer connected');
      link.driver.disconnect(link.linkToken);
      linkContexts.delete(linkKey(link.driverIndex, link.linkToken));
      peer.links.delete(connectionId);
      peer.send({ kind: 'event', event: 'disconnected', connectionId });
    },
  });

  const close = server.close.bind(server);
  server.close = (callback) => {
    for (const entry of drivers) { try { entry.close?.(); } catch {} }
    for (const { socket } of peers.values()) socket.terminate();
    sockets.close();
    return close(callback);
  };

  sockets.on('connection', (socket, request) => {
    const id = randomUUID();
    const links = new Map();
    const record = (direction, action, frame, requestId) => onActivity({ sessionId: id, direction, action, frame, requestId });
    const send = (fields, action, requestId) => {
      if (socket.readyState !== WebSocket.OPEN) return;
      if (socket.bufferedAmount > limit * 16) { socket.terminate(); return; }
      const frame = { v: 1, ...fields };
      socket.send(JSON.stringify(frame));
      record('out', action ?? frame.event ?? frame.kind, frame, requestId);
    };
    const peer = { id, address: request.socket.remoteAddress, openedAt: Date.now(), scanId: null,
      scanEmitStopped: false, links, send, socket };
    peers.set(id, peer);
    record('system', 'socket.open', { address: peer.address });
    socket.on('error', () => {});
    socket.on('close', (code) => {
      for (const link of links.values()) {
        try { link.driver.disconnect(link.linkToken); } catch {}
        linkContexts.delete(linkKey(link.driverIndex, link.linkToken));
      }
      links.clear();
      peers.delete(id);
      record('system', 'socket.close', { code });
    });
    socket.on('message', (data, binary) => {
      let request;
      try { request = !binary && JSON.parse(data.toString()); } catch {}
      if (request?.v !== 1 || request.kind !== 'request' || typeof request.id !== 'string' ||
          request.id.length > 64 || typeof request.op !== 'string') {
        record('system', 'frame.rejected', {});
        socket.close(1008, 'Invalid BLE bridge frame');
        return;
      }
      const { id, op, scanId, connectionId } = request;
      record('in', op, request);
      const reply = (fields = {}) => send({ kind: 'result', id, ok: true, ...fields }, `${op}.result`);
      // Failure results keep the legacy `error` text and only add `gattStatus` when a
      // runtime GattError carries a valid ATT status (1..255). Success results and
      // plain (non-GATT) errors therefore keep their exact previous shape.
      const fail = (error, gattStatus) => {
        const status = normalizeGattStatus(gattStatus ?? error?.gattStatus);
        return send({ kind: 'result', id, ok: false, error: translate(error?.message ?? String(error)),
          ...(status === undefined ? {} : { gattStatus: status }) }, `${op}.result`);
      };
      const event = (event, fields) => send({ kind: 'event', event, ...fields }, undefined, id);
      if (op === 'scan.start') {
        const filter = normalizeScanFilters(request);
        if (typeof scanId !== 'string' || scanId.length > 64 || filter === null) return fail('Invalid scan');
        peer.scanId = scanId;
        peer.scanEmitStopped = request.emitStopped === true;
        reply();
        // Generic drivers understand the whole filter object (all fields ANDed); the
        // legacy driver keeps receiving the bare serviceUuids array it always did.
        for (const entry of drivers) {
          if (entry.matchesScan(deviceMode ? filter : (request.serviceUuids ?? []))) {
            event('scan.result', { scanId, ...entry.peripheral });
          }
        }
        return;
      }
      if (op === 'scan.stop') {
        const stopped = peer.scanId === scanId;
        const emitStopped = stopped && peer.scanEmitStopped === true;
        if (stopped) { peer.scanId = null; peer.scanEmitStopped = false; }
        reply();
        // Opt-in event only (emitStopped:true on the matching scan.start): old clients
        // that never asked for it keep seeing exactly the old reply-only sequence.
        if (emitStopped) event('scan.stopped', { scanId });
        return;
      }
      if (op === 'connect') {
        // deviceId wins when both identifiers are given; devices are unique by address/deviceId.
        const byDeviceId = drivers.findIndex((entry) => request.deviceId !== undefined &&
          request.deviceId === entry.peripheral.deviceId);
        const targetIndex = byDeviceId !== -1 ? byDeviceId
          : drivers.findIndex((entry) => request.address !== undefined && request.address === entry.peripheral.address);
        const target = drivers[targetIndex];
        if (!target) return fail('Unknown device');
        if (typeof connectionId !== 'string' || connectionId.length > 64 || links.has(connectionId) || links.size >= 16) {
          return fail('Invalid connection');
        }
        let linkToken;
        connecting = { peer, connectionId, driverIndex: targetIndex };
        try { linkToken = target.connect({ deviceId: request.deviceId, address: request.address, connectionId }); }
        catch (error) { return fail(error); }
        finally { connecting = null; }
        links.set(connectionId, { linkToken, driver: target, driverIndex: targetIndex });
        const contextKey = linkKey(targetIndex, linkToken);
        if (!linkContexts.has(contextKey)) linkContexts.set(contextKey, { peer, connectionId });
        return reply(deviceMode ? { maxWriteLength: target.writeLimit ?? 512, mtu: target.mtu ?? null } : {});
      }
      const link = links.get(connectionId);
      if (!link) return fail('Not connected');
      const linkDriver = link.driver;
      if (op === 'disconnect') {
        try { linkDriver.disconnect(link.linkToken); } catch {}
        links.delete(connectionId);
        linkContexts.delete(linkKey(link.driverIndex, link.linkToken));
        return reply();
      }
      try {
        if (op === 'discover') return reply({ services: linkDriver.discover(link.linkToken) });
        if (op === 'read') {
          return reply(linkDriver.read(link.linkToken, { serviceUuid: request.serviceUuid, characteristicUuid: request.characteristicUuid }));
        }
        if (op === 'subscribe') {
          const transaction = linkDriver.prepareSubscribe(link.linkToken, { serviceUuid: request.serviceUuid,
            characteristicUuid: request.characteristicUuid, enabled: request.enabled });
          reply();
          try { linkDriver.commitSubscribe(transaction); } catch (error) {
            record('system', 'behavior.error', { connectionId, reason: translate(error?.message ?? String(error)), phase: 'subscribe' });
          }
          return;
        }
        if (op === 'write') {
          linkDriver.checkWrite?.(link.linkToken, request);
          // Generic devices may advertise an app-level write limit above the legacy 512 B cap.
          // Configured lower limits remain enforced by prepareWrite so its specific error is preserved.
          const wireLimit = deviceMode ? Math.max(512, linkDriver.writeLimit ?? 512) : 512;
          // Generic devices report malformed or oversized base64 as ATT 0x0D; the legacy
          // driver keeps its old untyped error shape.
          if (!validValue(request.value, wireLimit)) return fail('Invalid value', deviceMode ? 0x0D : undefined);
          const transaction = linkDriver.prepareWrite(link.linkToken, { serviceUuid: request.serviceUuid,
            characteristicUuid: request.characteristicUuid, bytes: Buffer.from(request.value, 'base64'),
            withResponse: request.withResponse, requestId: id,
            offset: request.offset ?? 0, final: request.final ?? true });
          reply();
          try { linkDriver.commitWrite(transaction); } catch (error) {
            record('system', 'behavior.error', { connectionId, reason: translate(error?.message ?? String(error)), phase: 'write' });
          }
          return;
        }
        if (op === 'pair' || op === 'descriptor.read' || op === 'descriptor.write' || op === 'indication.ack' || op === 'mtu.request') {
          const method = { pair: 'pair', 'descriptor.read': 'readDescriptor', 'descriptor.write': 'writeDescriptor',
            'indication.ack': 'ackIndication', 'mtu.request': 'requestMtu' }[op];
          if (typeof linkDriver[method] !== 'function') {
            return fail(`Unsupported operation: ${op} (not supported by this driver)`);
          }
          if (op === 'mtu.request') return reply(linkDriver.requestMtu(link.linkToken, request.mtu));
          const fields = { serviceUuid: request.serviceUuid, characteristicUuid: request.characteristicUuid,
            descriptorUuid: request.descriptorUuid, value: request.value, notificationId: request.notificationId };
          if (op === 'pair') { linkDriver.pair(link.linkToken); return reply(); }
          if (op === 'descriptor.read') return reply(linkDriver.readDescriptor(link.linkToken, fields));
          if (op === 'descriptor.write') { linkDriver.writeDescriptor(link.linkToken, fields); return reply(); }
          linkDriver.ackIndication(link.linkToken, fields);
          return reply();
        }
        return fail('Unsupported operation');
      } catch (error) {
        return fail(error);
      }
    });
  });
  return server.listen(port, host);
}

function validValue(encoded, maxBytes = 512) {
  if (typeof encoded !== 'string' || encoded.length > Math.ceil(maxBytes / 3) * 4) return false;
  const value = Buffer.from(encoded, 'base64');
  return value.length <= maxBytes && value.toString('base64') === encoded;
}

// Extended scan.start filters (all supplied fields ANDed; serviceUuids keeps its
// legacy any-of semantics, and an empty list matches everything). Returns null for
// malformed shapes so the WS handler can reply "Invalid scan" without touching state.
export function normalizeScanFilters(request = {}) {
  const serviceUuids = request.serviceUuids ?? [];
  if (!Array.isArray(serviceUuids)) return null;
  const filter = { serviceUuids: [] };
  for (const value of serviceUuids) {
    if (typeof value !== 'string' || !value.trim()) return null;
    try { filter.serviceUuids.push(wireUuid(value)); } catch { return null; }
  }
  if (request.namePrefix !== undefined) {
    if (typeof request.namePrefix !== 'string' || !request.namePrefix.trim() || request.namePrefix.length > 64) return null;
    filter.namePrefix = request.namePrefix;
  }
  if (request.manufacturerData !== undefined) {
    const hex = normalizeScanHex(request.manufacturerData);
    if (hex === null) return null;
    filter.manufacturerData = hex;
  }
  if (request.serviceData !== undefined) {
    if (!Array.isArray(request.serviceData)) return null;
    filter.serviceData = [];
    for (const entry of request.serviceData) {
      if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) return null;
      if (typeof entry.uuid !== 'string' || !entry.uuid.trim()) return null;
      let uuid;
      try { uuid = wireUuid(entry.uuid); } catch { return null; }
      const hex = normalizeScanHex(entry.hex);
      if (hex === null) return null;
      filter.serviceData.push({ uuid, hex });
    }
  }
  if (request.emitStopped !== undefined && typeof request.emitStopped !== 'boolean') return null;
  return filter;
}

function normalizeScanHex(value) {
  if (typeof value !== 'string') return null;
  const hex = value.replace(/\s+/g, '');
  if (!hex.length || hex.length % 2 !== 0 || !/^[\da-f]+$/i.test(hex)) return null;
  return hex.toUpperCase();
}

// GATT status values are one-byte ATT error codes. Anything else (older plain Errors,
// non-integers, zero or out-of-range values) is treated as absent.
export function normalizeGattStatus(status) {
  return isGattStatus(status) ? status : undefined;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const server = startSimulator({ port: Number(process.env.PORT ?? 8765) });
  server.on('listening', () => console.log(`BLE echo simulator: ws://127.0.0.1:${server.address().port}${path}`));
}
