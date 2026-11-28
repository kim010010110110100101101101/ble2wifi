import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { rename, writeFile } from 'node:fs/promises';

export const historyLimit = 1000;
const listenerStatuses = ['listening', 'stopped', 'incomplete'];
const requestStatuses = ['success', 'error', 'pending', 'incomplete', 'event'];
const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
const packetLimit = 2 * 65536 + 1024;

function validPacket(packet) {
  if (!packet || typeof packet !== 'object') return false;
  return ['raw', 'header', 'body', 'end'].every((key) => {
    if (typeof packet[key] !== 'string' || packet[key].length > Math.ceil(packetLimit / 3) * 4) return false;
    const bytes = Buffer.from(packet[key], 'base64');
    return bytes.length <= packetLimit && bytes.toString('base64') === packet[key];
  }) && packet.fields && typeof packet.fields === 'object' && !Array.isArray(packet.fields) &&
    Object.values(packet.fields).every(Number.isSafeInteger);
}

function validEntry(entry) {
  if (typeof entry?.id !== 'string' || !Number.isFinite(new Date(entry.timestamp).getTime()) ||
      !Array.isArray(entry.frames) || entry.frames.some((frame) => typeof frame?.json !== 'string' || frame.packet !== undefined && !validPacket(frame.packet))) return false;
  if (entry.type === 'listener') {
    return typeof entry.endpoint === 'string' && listenerStatuses.includes(entry.status) &&
      (entry.mockTextName === undefined || typeof entry.mockTextName === 'string') &&
      (entry.endedAt === undefined || Number.isFinite(new Date(entry.endedAt).getTime()));
  }
  return typeof entry.sessionId === 'string' && typeof entry.action === 'string' && requestStatuses.includes(entry.status) &&
    [entry.connectionId, entry.rule].every((value) => value === undefined || typeof value === 'string');
}

function matchesQuery(entry, query) {
  const matches = (value) => typeof value === 'string' && value.toLowerCase().includes(query);
  if ([entry.endpoint, entry.mockTextName, entry.action, entry.sessionId, entry.connectionId, entry.rule, entry.requestId].some(matches)) return true;
  return entry.frames.some((frame) => {
    if ([frame.action, frame.sessionId, frame.connectionId, frame.rule, frame.requestId].some(matches)) return true;
    if (frame.packet && frameMatch(frame, query, query.replace(/\s/g, ''))) return true;
    if (typeof frame.value !== 'string') return false;
    const bytes = Buffer.from(frame.value, 'base64');
    if (bytes.toString('hex').match(/../g)?.join(' ').includes(query)) return true;
    try { return matches(decoder.decode(bytes)); } catch { return false; }
  });
}

function frameMatch(frame, query, hexQuery) {
  const includes = (value) => typeof value === 'string' && value.toLowerCase().includes(query);
  for (const field of ['action', 'sessionId', 'requestId', 'connectionId', 'rule']) {
    if (includes(frame[field])) return field;
  }
  if (frame.packet) {
    for (const value of [frame.packet.body, frame.packet.raw]) {
      const bytes = Buffer.from(value, 'base64');
      try { if (includes(decoder.decode(bytes))) return 'packet'; } catch {}
      if (hexQuery && bytes.toString('hex').includes(hexQuery)) return 'packet';
    }
    if (includes(JSON.stringify(frame.packet.fields))) return 'packet';
  }
  if (typeof frame.value === 'string') {
    const bytes = Buffer.from(frame.value, 'base64');
    try { if (includes(decoder.decode(bytes))) return 'text'; } catch {}
    if (hexQuery && bytes.toString('hex').includes(hexQuery)) return 'hex';
  }
  if (includes(frame.json)) return 'json';
}

export function createHistory() {
  const entries = new Map();
  let active;
  let revision = 0;

  function add(entry) {
    entries.set(entry.id, entry);
    if (entries.size > historyLimit) entries.delete(entries.keys().next().value);
    return entry;
  }

  return {
    restore(saved) {
      if (!Array.isArray(saved) || !saved.every(validEntry)) throw new Error('请求历史格式无效');
      entries.clear();
      active = undefined;
      for (const entry of saved.slice(-historyLimit)) {
        const unfinished = entry.status === 'pending' || entry.status === 'listening';
        add({ ...entry, status: unfinished ? 'incomplete' : entry.status });
      }
      revision++;
    },
    record(log, frame, requestId) {
      const { sessionId, direction, action, timestamp, json } = log;
      const listenerEvent = direction === 'system' && !sessionId;
      if (listenerEvent && action === 'listener.start') {
        active = add({
          id: randomUUID(), type: 'listener', timestamp, endpoint: frame.endpoint, mockTextName: frame.mockTextName,
          status: 'listening', frames: [],
        });
      }
      if (!active) return;
      let value;
      if (typeof frame.value === 'string' && frame.value.length <= 684) {
        const bytes = Buffer.from(frame.value, 'base64');
        if (bytes.length <= 512 && bytes.toString('base64') === frame.value) value = frame.value;
      }
      active.frames.push({
        direction, action, timestamp, json, value, sessionId: sessionId ?? undefined,
        packet: validPacket(frame.packet) ? frame.packet : undefined,
        state: typeof frame.state === 'string' ? frame.state.slice(0, 64) : undefined,
        step: Number.isSafeInteger(frame.step) && frame.step >= 0 ? frame.step : undefined,
        requestId: frame.id ?? requestId,
        connectionId: typeof frame.connectionId === 'string' ? frame.connectionId.slice(0, 64) : undefined,
        rule: direction === 'system' && action === 'mock.hit' ? frame.rule : undefined,
      });
      if (listenerEvent && action === 'listener.stop') {
        active.endedAt = timestamp;
        active.status = 'stopped';
        active = undefined;
      }
      revision++;
    },
    info: () => ({ count: entries.size, revision, listening: Boolean(active) }),
    list: (query = '') => Array.from(entries.values(), (entry) => {
      const { frames, ...metadata } = entry;
      return {
        ...metadata, frameCount: frames.length, matches: !query || matchesQuery(entry, query),
        payload: entry.type === 'listener' ? undefined : frames.find(({ value }) => value !== undefined)?.value,
      };
    }).reverse(),
    detail: (id, offset = 0, limit = Infinity) => {
      const entry = entries.get(id);
      return entry && { ...entry, frames: entry.frames.slice(offset, offset + limit) };
    },
    findFrames(id, query, offset = 0) {
      const frames = entries.get(id)?.frames ?? [];
      const matches = [];
      const compact = query.replace(/\s+/g, '');
      const hexQuery = /^(?:[0-9a-f]{2})+$/.test(compact) ? compact : '';
      if (query) {
        for (let index = offset; index < frames.length; index++) {
          const field = frameMatch(frames[index], query, hexQuery);
          if (field) matches.push({ index, field });
        }
      }
      return { matches, scanned: frames.length };
    },
    serialize: () => JSON.stringify(Array.from(entries.values())),
    clear() {
      if (entries.size <= Number(Boolean(active))) return;
      entries.clear();
      if (active) entries.set(active.id, active);
      revision++;
    },
  };
}

export function openHistoryFile(file, history, onWarning) {
  try { history.restore(JSON.parse(readFileSync(file, 'utf8'))); }
  catch (error) { if (error.code !== 'ENOENT') onWarning('无法读取本机请求历史'); }

  let savedRevision = history.info().revision;
  let timer;
  let writing;

  async function flush() {
    clearTimeout(timer);
    timer = undefined;
    if (writing) return writing;
    if (history.info().revision === savedRevision) return;
    const temporary = `${file}.tmp`;
    writing = (async () => {
      try {
        while (history.info().revision !== savedRevision) {
          const { revision } = history.info();
          await writeFile(temporary, history.serialize(), { mode: 0o600 });
          await rename(temporary, file);
          savedRevision = revision;
        }
        onWarning(undefined);
      } catch (error) {
        onWarning('请求历史写入失败，当前记录仍保留在内存');
        throw error;
      } finally { writing = undefined; }
    })();
    return writing;
  }

  return {
    flush,
    schedule() {
      if (timer || writing || history.info().revision === savedRevision) return;
      timer = setTimeout(() => { flush().catch(() => {}); }, 350);
    },
  };
}
