import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { rename, writeFile } from 'node:fs/promises';

export const historyLimit = 1000;
const statuses = ['success', 'error', 'pending', 'incomplete', 'event'];

export function createHistory() {
  let entries = [];
  let revision = 0;
  const active = new Map();

  return {
    restore(saved) {
      if (!Array.isArray(saved) || saved.some((entry) => typeof entry?.id !== 'string' ||
          typeof entry.sessionId !== 'string' || typeof entry.action !== 'string' ||
          !Number.isFinite(new Date(entry.timestamp).getTime()) || !statuses.includes(entry.status) ||
          !Array.isArray(entry.frames) || entry.frames.some((frame) => typeof frame?.json !== 'string') ||
          [entry.connectionId, entry.rule].some((value) => value !== undefined && typeof value !== 'string'))) {
        throw new Error('请求历史格式无效');
      }
      entries = saved.slice(-historyLimit).map((entry) => ({
        ...entry, status: entry.status === 'pending' ? 'incomplete' : entry.status,
      }));
      revision++;
    },
    record(log, frame, requestId) {
      const { sessionId, direction, action, timestamp, json } = log;
      if (!sessionId) return;
      const id = frame.kind === 'result' ? frame.id : requestId;
      let entry = direction === 'in' || id === undefined ? null : active.get(sessionId);
      if (entry?.requestId !== id) entry = null;
      if (!entry) {
        entry = {
          id: randomUUID(), sessionId, action, timestamp, status: direction === 'in' ? 'pending' : 'event',
          requestId: direction === 'in' ? frame.id : id,
          connectionId: typeof frame.connectionId === 'string' ? frame.connectionId.slice(0, 64) : undefined,
          frames: [],
        };
        entries.push(entry);
        if (direction === 'in') active.set(sessionId, entry);
        if (entries.length > historyLimit) {
          const oldest = entries.shift();
          if (active.get(oldest.sessionId) === oldest) active.delete(oldest.sessionId);
        }
      }
      if (frame.kind === 'result') entry.status = frame.ok ? 'success' : 'error';
      if (action === 'mock.hit') entry.rule = frame.rule;
      if (action === 'mock.miss') entry.fallback = frame.fallback;
      if (action === 'socket.close') {
        const request = active.get(sessionId);
        if (request?.status === 'pending') request.status = 'incomplete';
        active.delete(sessionId);
      }
      let value;
      if (typeof frame.value === 'string' && frame.value.length <= 684) {
        const bytes = Buffer.from(frame.value, 'base64');
        if (bytes.length <= 512 && bytes.toString('base64') === frame.value) value = frame.value;
      }
      entry.frames.push({ direction, action, timestamp, json, value });
      revision++;
    },
    info: () => ({ count: entries.length, revision }),
    list: () => entries.map(({ frames, ...entry }) => {
      const payload = frames.find(({ value }) => value !== undefined)?.value;
      return { ...entry, frameCount: frames.length, payload };
    }).reverse(),
    detail: (id) => entries.find((entry) => entry.id === id),
    serialize: () => JSON.stringify(entries),
    clear: () => { entries.length = 0; active.clear(); revision++; },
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
