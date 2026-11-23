import { randomUUID, timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';
import { pathToFileURL } from 'node:url';
import { WebSocket, WebSocketServer } from 'ws';
import { createVciReplay } from './vci-replay.mjs';

export const device = {
  deviceId: '1d65cb91-f6ab-441a-891d-dfccc6c53061',
  address: '02:00:00:00:00:01', name: 'BLE2WiFi Echo', rssi: -42,
  serviceUuids: ['0000fff0-0000-1000-8000-00805f9b34fb'],
};
const [service] = device.serviceUuids;
const characteristic = '0000fff1-0000-1000-8000-00805f9b34fb';
const vciWrite = '0000fff2-0000-1000-8000-00805f9b34fb';
const path = '/ble';
const limit = 64 * 1024;
const prefix = { serviceUuid: service, characteristicUuid: characteristic };

const normalize = (value) => typeof value !== 'string' ? null :
  /^[\da-f]{4}$/i.test(value) ? `0000${value.toLowerCase()}-0000-1000-8000-00805f9b34fb` :
  value.toLowerCase();

export function startSimulator({ host = '127.0.0.1', port = 8765, bearerToken, onActivity = () => {}, matchWrite, vci } = {}) {
  if (host !== '127.0.0.1' && !bearerToken) throw new Error('LAN listening requires a Bearer token');
  const peripheral = vci ? { ...device, name: vci.name, address: vci.address ?? device.address } : device;
  const services = [{ uuid: service, characteristics: vci ?
    [{ uuid: characteristic, properties: 18 }, { uuid: vciWrite, properties: 4 }] :
    [{ uuid: characteristic, properties: 30 }] }];
  const authorization = bearerToken ? Buffer.from(`Bearer ${bearerToken}`) : null;
  const server = createServer((_request, response) => response.writeHead(404).end());
  const sockets = new WebSocketServer({ noServer: true, maxPayload: limit });
  const peers = new Map();
  let echo = true;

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

  Object.assign(server, {
    sessions: () => Array.from(peers.values(), ({ id, address, openedAt, links, scanId }) => ({
      id, address, openedAt, scanning: scanId !== null,
      links: Array.from(links, ([id, { subscribed, value }]) => ({ id, subscribed, value })),
    })),
    setEcho: (enabled) => { echo = enabled; },
    notify: (sessionId, connectionId, value) => {
      const peer = peers.get(sessionId);
      const link = peer?.links.get(connectionId);
      if (!link?.subscribed || peer.socket.readyState !== WebSocket.OPEN) throw new Error('Link is not subscribed');
      if (!validValue(value)) throw new Error('Invalid value');
      link.value = value;
      peer.send({ kind: 'event', event: 'notification', connectionId, ...prefix, value });
    },
    disconnectLink: (sessionId, connectionId) => {
      const peer = peers.get(sessionId);
      if (!peer?.links.delete(connectionId)) throw new Error('Link is no longer connected');
      peer.send({ kind: 'event', event: 'disconnected', connectionId });
    },
  });
  const close = server.close.bind(server);
  server.close = (callback) => {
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
    const peer = { id, address: request.socket.remoteAddress, openedAt: Date.now(), scanId: null, links, send, socket };
    peers.set(id, peer);
    record('system', 'socket.open', { address: peer.address });
    socket.on('error', () => {});
    socket.on('close', (code) => {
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
      const fail = (error) => send({ kind: 'result', id, ok: false, error }, `${op}.result`);
      const event = (event, fields) => send({ kind: 'event', event, ...fields }, undefined, id);
      if (op === 'scan.start') {
        const filters = request.serviceUuids ?? [];
        if (typeof scanId !== 'string' || scanId.length > 64 || !Array.isArray(filters)) return fail('Invalid scan');
        peer.scanId = scanId;
        reply();
        if (!filters.length || filters.some((filter) => normalize(filter) === service)) {
          event('scan.result', { scanId, ...peripheral });
        }
        return;
      }
      if (op === 'scan.stop') {
        if (peer.scanId === scanId) peer.scanId = null;
        return reply();
      }
      if (op === 'connect') {
        if (request.deviceId !== peripheral.deviceId && request.address !== peripheral.address) return fail('Unknown device');
        if (typeof connectionId !== 'string' || connectionId.length > 64 || links.has(connectionId) || links.size >= 16) {
          return fail('Invalid connection');
        }
        links.set(connectionId, { value: '', subscribed: false, replay: vci && createVciReplay(vci.trace) });
        return reply();
      }
      const link = links.get(connectionId);
      if (!link) return fail('Not connected');
      if (op === 'disconnect') {
        links.delete(connectionId);
        return reply();
      }
      if (op === 'discover') return reply({ services });
      const target = vci && op === 'write' ? vciWrite : characteristic;
      if (normalize(request.serviceUuid) !== service || normalize(request.characteristicUuid) !== target) {
        return fail('Unknown characteristic');
      }
      if (op === 'read') return reply({ value: link.value });
      if (op === 'subscribe' && typeof request.enabled === 'boolean') {
        link.subscribed = request.enabled;
        return reply();
      }
      if (op === 'write') {
        if (!validValue(request.value)) return fail('Invalid value');
        const bytes = Buffer.from(request.value, 'base64');
        if (link.replay) {
          if (!bytes.length) return fail('Invalid value');
          reply();
          for (const { name, values, line, error } of link.replay(bytes)) {
            if (error) {
              record('system', 'mock.miss', { requestId: id, connectionId, line, fallback: error }, id);
              continue;
            }
            record('system', 'mock.hit', { requestId: id, connectionId, rule: name, noResponse: !values.length }, id);
            for (const value of values) {
              link.value = value;
              if (link.subscribed) event('notification', { connectionId, ...prefix, value });
            }
          }
          return;
        }
        const mock = matchWrite?.(bytes);
        const values = mock?.values ?? [request.value];
        link.value = values.at(-1);
        reply();
        if (mock !== undefined) record('system', mock ? 'mock.hit' : 'mock.miss',
          { requestId: id, connectionId, rule: mock?.name, fallback: mock ? undefined : echo ? 'echo' : 'read-only' }, id);
        if ((mock || echo) && link.subscribed) {
          for (const value of values) event('notification', { connectionId, ...prefix, value });
        }
        return;
      }
      fail('Unsupported operation');
    });
  });
  return server.listen(port, host);
}

function validValue(encoded) {
  if (typeof encoded !== 'string' || encoded.length > 684) return false;
  const value = Buffer.from(encoded, 'base64');
  return value.length <= 512 && value.toString('base64') === encoded;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const server = startSimulator({ port: Number(process.env.PORT ?? 8765) });
  server.on('listening', () => console.log(`BLE echo simulator: ws://127.0.0.1:${server.address().port}${path}`));
}
