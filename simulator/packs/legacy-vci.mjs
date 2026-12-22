// Legacy VCI / Echo driver pack: wraps the existing project protocol/ECU/Thinkcar behavior
// behind the generic driver interface used by server.mjs. This file is the only place
// where the WS server reaches into the legacy project/protocol/thinkcar/ecu modules.
import { randomUUID } from 'node:crypto';
import { createProjectSession, projectDevice, wireUuid } from '../project.mjs';

export const device = {
  deviceId: '1d65cb91-f6ab-441a-891d-dfccc6c53061',
  address: '02:00:00:00:00:01', name: 'BLE2WiFi Echo', rssi: -42,
  serviceUuids: ['0000fff0-0000-1000-8000-00805f9b34fb'],
};
export const echoServiceUuid = device.serviceUuids[0];
export const echoCharacteristicUuid = '0000fff1-0000-1000-8000-00805f9b34fb';
export const echoPrefix = { serviceUuid: echoServiceUuid, characteristicUuid: echoCharacteristicUuid };

const normalize = (value) => { try { return wireUuid(value); } catch { return null; } };
const clone = (value) => structuredClone(value);

// Moves the former bridge.mjs license-specific log decoration into the legacy pack.
// Pure and idempotent: returns a new activity object, never mutates the input.
export function decorateLegacyActivity(activity) {
  if (!activity || activity.action !== 'mock.miss') return activity;
  const frame = activity.frame;
  if (!frame || frame.request?.header !== '55aaf0f8' || frame.request.prefix !== '211802') return activity;
  if (typeof frame.fallback === 'string' && frame.fallback.startsWith('License 校验 21 18 02')) return activity;
  const { length, sequence } = frame.request;
  const sequenceLabel = Number.isInteger(sequence) ? ` · 序号 ${sequence.toString(16).toUpperCase().padStart(2, '0')}` : '';
  return { ...activity, frame: { ...frame, reason: frame.fallback,
    fallback: `License 校验 21 18 02${sequenceLabel} · ${length} B · 无校验应答` } };
}

// createLegacyDriver({ project, matchWrite, echo, emitNotification, emitDisconnected, onActivity })
// - project: compiled project (compileProject(...) + mock matcher) or undefined for Echo
// - matchWrite(bytes): optional raw echo matcher (from the electron bridge)
// - echo: initial echo flag; server.setEcho(enabled) forwards to driver.setEcho(enabled)
export function createLegacyDriver({
  project: compiled,
  matchWrite,
  echo = true,
  emitNotification = () => {},
  emitDisconnected = () => {},
  onActivity = () => {},
} = {}) {
  const project = compiled?.project;
  const rx = project ? { serviceUuid: project.serviceUuid, characteristicUuid: project.notifyCharacteristicUuid } : echoPrefix;
  const tx = project?.writeCharacteristicUuid ?? echoCharacteristicUuid;
  const peripheral = project ? projectDevice(project) : device;
  const services = project
    ? [{ uuid: project.serviceUuid, characteristics:
        project.writeCharacteristicUuid === project.notifyCharacteristicUuid
          ? [{ uuid: tx, properties: 18 | project.writeProperties }]
          : [{ uuid: project.notifyCharacteristicUuid, properties: 18 }, { uuid: tx, properties: project.writeProperties }] }]
    : [{ uuid: echoServiceUuid, characteristics: [{ uuid: echoCharacteristicUuid, properties: 30 }] }];
  const links = new Map();
  let echoEnabled = echo !== false;
  let closed = false;

  const report = (link, action, frame, requestId) => onActivity({
    action, frame, requestId, linkToken: link?.token, connectionId: link?.connectionId,
  });
  const linkFor = (linkToken) => links.get(linkToken);
  const assertConnected = (link) => { if (!link) throw new Error('Not connected'); return link; };
  const matchesRead = (serviceUuid, characteristicUuid) =>
    normalize(serviceUuid) === rx.serviceUuid && normalize(characteristicUuid) === rx.characteristicUuid;
  const matchesWrite = (serviceUuid, characteristicUuid) =>
    normalize(serviceUuid) === rx.serviceUuid && normalize(characteristicUuid) === tx;

  const driver = {
    kind: 'legacy',
    peripheral,
    matchesScan(filters) {
      if (!Array.isArray(filters) || !filters.length) return true;
      return filters.some((filter) => normalize(filter) === rx.serviceUuid);
    },
    connect({ deviceId, address, connectionId } = {}) {
      if (deviceId !== peripheral.deviceId && address !== peripheral.address) throw new Error('Unknown device');
      const token = randomUUID();
      const link = { token, connectionId, value: '', subscribed: false, runtime: null };
      links.set(token, link);
      if (compiled) {
        link.runtime = createProjectSession({ compiled, activity: (action, frame) => report(link, action, frame),
          emit: (value) => {
            link.value = value;
            if (link.subscribed) emitNotification({ linkToken: token, connectionId,
              serviceUuid: rx.serviceUuid, characteristicUuid: rx.characteristicUuid, value });
          } });
      }
      return token;
    },
    disconnect(linkToken) {
      const link = links.get(linkToken);
      if (!link) return;
      links.delete(linkToken);
      link.runtime?.close();
    },
    linkInfo(linkToken) {
      const link = links.get(linkToken);
      if (!link) return { subscribed: false, value: '' };
      return { subscribed: link.subscribed, value: link.value,
        subscriptions: link.subscribed ? [{ serviceUuid: rx.serviceUuid, characteristicUuid: rx.characteristicUuid }] : [] };
    },
    discover(linkToken) {
      assertConnected(linkFor(linkToken));
      return clone(services);
    },
    read(linkToken, { serviceUuid, characteristicUuid } = {}) {
      const link = assertConnected(linkFor(linkToken));
      if (!matchesRead(serviceUuid, characteristicUuid)) throw new Error('Unknown characteristic');
      return { value: link.value };
    },
    checkWrite(linkToken, { serviceUuid, characteristicUuid } = {}) {
      assertConnected(linkFor(linkToken));
      if (!matchesWrite(serviceUuid, characteristicUuid)) throw new Error('Unknown characteristic');
    },
    prepareWrite(linkToken, { serviceUuid, characteristicUuid, bytes, withResponse, requestId } = {}) {
      assertConnected(linkFor(linkToken));
      if (!matchesWrite(serviceUuid, characteristicUuid)) throw new Error('Unknown characteristic');
      if (project) {
        if (typeof withResponse !== 'boolean' || !(project.writeProperties & (withResponse ? 8 : 4))) {
          throw new Error('Unsupported write type');
        }
        return { linkToken, requestId, mode: 'project', bytes };
      }
      const mock = matchWrite?.(bytes);
      return { linkToken, requestId, mode: 'echo', value: bytes.toString('base64'), mock };
    },
    commitWrite(transaction) {
      const { linkToken, requestId } = transaction;
      const link = links.get(linkToken);
      if (!link || closed) return;
      if (transaction.mode === 'project') { link.runtime.write(transaction.bytes); return; }
      const values = transaction.mock?.values ?? [transaction.value];
      link.value = values.at(-1);
      if (transaction.mock !== undefined) {
        report(link, transaction.mock ? 'mock.hit' : 'mock.miss', { requestId, connectionId: link.connectionId,
          rule: transaction.mock?.name, fallback: transaction.mock ? undefined : echoEnabled ? 'echo' : 'read-only' }, requestId);
      }
      if ((transaction.mock || echoEnabled) && link.subscribed) {
        for (const value of values) emitNotification({ linkToken, connectionId: link.connectionId,
          serviceUuid: rx.serviceUuid, characteristicUuid: rx.characteristicUuid, value, requestId });
      }
    },
    prepareSubscribe(linkToken, { serviceUuid, characteristicUuid, enabled } = {}) {
      assertConnected(linkFor(linkToken));
      if (!matchesRead(serviceUuid, characteristicUuid)) throw new Error('Unknown characteristic');
      if (typeof enabled !== 'boolean') throw new Error('Unsupported operation');
      return { linkToken, enabled };
    },
    commitSubscribe(transaction) {
      const link = links.get(transaction.linkToken);
      if (link && !closed) link.subscribed = transaction.enabled;
    },
    notifyManual(linkToken, { value } = {}) {
      const link = links.get(linkToken);
      if (!link || !link.subscribed) throw new Error('Link is not subscribed');
      if (link.runtime) { link.runtime.notify(Buffer.from(value, 'base64')); return; }
      link.value = value;
      emitNotification({ linkToken, connectionId: link.connectionId, serviceUuid: rx.serviceUuid,
        characteristicUuid: rx.characteristicUuid, value });
    },
    setEcho(enabled) { echoEnabled = enabled !== false; },
    close() {
      closed = true;
      for (const link of links.values()) { try { link.runtime?.close(); } catch {} }
      links.clear();
    },
  };
  return driver;
}
