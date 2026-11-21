import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createHistory, historyLimit, openHistoryFile } from './history.mjs';

function request(history, sessionId, requestId) {
  history.record({ sessionId, direction: 'in', action: 'read', timestamp: Date.now(), json: '{}' }, { id: requestId });
}

function reply(history, sessionId, requestId) {
  history.record({ sessionId, direction: 'out', action: 'read.result', timestamp: Date.now(), json: '{}' },
    { kind: 'result', id: requestId, ok: true, value: '' });
}

test('history groups only within a request and session, including reused request IDs', () => {
  const history = createHistory();
  request(history, 'session-one', '1');
  request(history, 'session-two', '1');
  reply(history, 'session-one', '1');
  request(history, 'session-one', '1');
  reply(history, 'session-one', '1');
  const [second, waiting, first] = history.list();
  assert.equal(second.frameCount, 2);
  assert.equal(first.frameCount, 2);
  assert.notEqual(first.id, second.id);
  assert.equal(waiting.status, 'pending');
  assert.equal(waiting.frameCount, 1);
  assert.equal(second.payload, '');
});

test('history persists bounded entries across restart and serializes a concurrent clear', async (context) => {
  const directory = await mkdtemp(join(tmpdir(), 'ble2wifi-history-'));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const path = join(directory, 'ble-history.json');
  const history = createHistory();
  const warn = (warning) => assert.equal(warning, undefined);
  const file = openHistoryFile(path, history, warn);
  for (let index = 0; index <= historyLimit; index++) {
    request(history, 'session', String(index));
    if (index < historyLimit) reply(history, 'session', String(index));
  }
  assert.equal(history.info().count, historyLimit);
  assert.equal(history.list().at(-1).requestId, '1');
  await file.flush();
  const restored = createHistory();
  openHistoryFile(path, restored, warn);
  assert.equal(restored.info().count, historyLimit);
  assert.equal(restored.list()[0].status, 'incomplete');
  assert.equal(restored.list()[1].status, 'success');
  request(history, 'session', 'new');
  const firstWrite = file.flush();
  history.clear();
  await Promise.all([firstWrite, file.flush()]);
  const cleared = createHistory();
  openHistoryFile(path, cleared, warn);
  assert.deepEqual(cleared.list(), []);
});
