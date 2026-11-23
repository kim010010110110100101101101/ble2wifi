import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createHistory, historyLimit, openHistoryFile } from './history.mjs';

const endpoint = 'ws://127.0.0.1:8765/ble';

function record(history, action, frame = {}, details = {}) {
  history.record({ direction: 'system', action, timestamp: Date.now(), json: JSON.stringify(frame), ...details }, frame);
}

test('history keeps every session in one listener record and pages through matching history', () => {
  const history = createHistory();
  record(history, 'socket.open', {}, { sessionId: 'before-start' });
  assert.equal(history.info().count, 0);
  record(history, 'listener.start', { endpoint, mockTextName: 'Vehicle.txt' });
  record(history, 'read', { id: '1' }, { sessionId: 'session-one', direction: 'in' });
  record(history, 'read.result', { id: '1', value: '' }, { sessionId: 'session-one', direction: 'out' });
  record(history, 'listener.stop', { id: '1' }, { sessionId: 'session-two', direction: 'in' });
  assert.equal(history.list()[0].status, 'listening');
  record(history, 'notification', { value: 'AP8=' }, { sessionId: 'session-two', direction: 'out' });
  record(history, 'mock.hit', { rule: '设备状态' }, { sessionId: 'session-two' });
  record(history, 'listener.stop');
  record(history, 'socket.close', {}, { sessionId: 'after-stop' });

  const [entry] = history.list();
  assert.equal(entry.frameCount, 7);
  assert.equal(entry.status, 'stopped');
  assert.ok(entry.endedAt >= entry.timestamp);
  const { frames } = history.detail(entry.id, 2, 3);
  assert.deepEqual(frames.map(({ action, sessionId, value }) => [action, sessionId, value]), [
    ['read.result', 'session-one', ''], ['listener.stop', 'session-two', undefined], ['notification', 'session-two', 'AP8='],
  ]);
  for (const query of ['00 ff', 'session-two', '设备状态', '127.0.0.1', 'vehicle.txt', 'notification']) {
    assert.ok(history.list(query)[0].matches);
  }
  assert.equal(history.list('after-stop')[0].matches, false);
});

test('frame search returns absolute positions and can continue from newly appended messages', () => {
  const history = createHistory();
  record(history, 'listener.start', { endpoint });
  record(history, 'read.result', { error: 'Distinct error' }, { direction: 'out' });
  record(history, 'listener.stop');
  const [older] = history.list();
  record(history, 'listener.start', { endpoint });
  record(history, 'read.result', { value: 'SGVsbG8=' }, { direction: 'out' });
  for (let index = 0; index < 60; index++) record(history, 'scan.stop');
  record(history, 'notification', { value: 'AP8=', source: 'Distinct error' }, { direction: 'out' });
  const [entry] = history.list();

  assert.deepEqual(history.findFrames(entry.id, 'read.result').matches, [{ index: 1, field: 'action' }]);
  assert.deepEqual(history.findFrames(entry.id, 'hello').matches, [{ index: 1, field: 'text' }]);
  for (const query of ['00 ff', '00ff']) {
    assert.deepEqual(history.findFrames(entry.id, query).matches, [{ index: 62, field: 'hex' }]);
  }
  const { matches, scanned } = history.findFrames(entry.id, 'distinct error');
  assert.deepEqual(matches, [{ index: 62, field: 'json' }]);
  assert.deepEqual(history.findFrames(older.id, 'distinct error').matches, [{ index: 1, field: 'json' }]);
  record(history, 'read.result', { error: 'Distinct error' }, { direction: 'out' });
  assert.deepEqual(history.findFrames(entry.id, 'distinct error', scanned), {
    matches: [{ index: 63, field: 'json' }], scanned: 64,
  });
});

test('history persists bounded entries across restart and serializes a concurrent clear', async (context) => {
  const directory = await mkdtemp(join(tmpdir(), 'ble2wifi-history-'));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const path = join(directory, 'ble-history.json');
  const history = createHistory();
  const warn = (warning) => assert.equal(warning, undefined);
  const file = openHistoryFile(path, history, warn);
  for (let index = 0; index <= historyLimit; index++) {
    record(history, 'listener.start', { endpoint: `${endpoint}/${index}`, mockTextName: 'Vehicle.txt' });
    if (index < historyLimit) record(history, 'listener.stop');
  }
  assert.equal(history.info().count, historyLimit);
  assert.equal(history.list().at(-1).endpoint, `${endpoint}/1`);
  await file.flush();
  const restored = createHistory();
  openHistoryFile(path, restored, warn);
  assert.equal(restored.info().count, historyLimit);
  assert.equal(restored.info().listening, false);
  assert.equal(restored.list()[0].status, 'incomplete');
  assert.equal(restored.list()[0].mockTextName, 'Vehicle.txt');
  assert.equal(restored.list()[1].status, 'stopped');
  const [active] = history.list();
  record(history, 'socket.open', {}, { sessionId: 'session' });
  const firstWrite = file.flush();
  history.clear();
  await Promise.all([firstWrite, file.flush()]);
  assert.equal(history.info().count, 1);
  assert.equal(history.list()[0].id, active.id);
  record(history, 'listener.stop');
  assert.deepEqual(history.detail(active.id).frames.map(({ action }) => action), ['listener.start', 'socket.open', 'listener.stop']);
  history.clear();
  await file.flush();
  const cleared = createHistory();
  openHistoryFile(path, cleared, warn);
  assert.deepEqual(cleared.list(), []);
});

test('history restores request-level records from earlier versions', () => {
  const history = createHistory();
  const legacy = {
    id: 'legacy', sessionId: 'session', timestamp: 100, action: 'write', status: 'pending', requestId: '1',
    frames: [{ direction: 'in', action: 'write', timestamp: 100, json: '{}', value: 'SGVsbG8=' }],
  };
  history.restore([legacy]);
  const [entry] = history.list('hello');
  assert.equal(entry.status, 'incomplete');
  assert.equal(entry.matches, true);
  assert.equal(entry.payload, 'SGVsbG8=');
  assert.deepEqual(history.detail(entry.id).frames, legacy.frames);
  record(history, 'listener.start', { endpoint });
  record(history, 'listener.stop');
  assert.deepEqual(history.list().map(({ status }) => status), ['stopped', 'incomplete']);
});
