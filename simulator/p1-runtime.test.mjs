// Round 3 P1 runtime: MTU/fragmented writes, linkState, descriptor hooks, rule triggers, new values, scan filters.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compileProfile } from './profile.mjs';
import { compileDevice, createDeviceRuntime } from './device.mjs';
import { createManualClock } from './scheduler.mjs';
import { GattError } from './gatt-error.mjs';
import { genericSdkProfile } from './fixtures/generic-sdk-profile.mjs';

const u16 = (short) => '0000' + short.toLowerCase() + '-0000-1000-8000-00805f9b34fb';
const base64 = (bytes) => Buffer.from(bytes).toString('base64');
const hex = (bytes) => Buffer.from(bytes).toString('hex');

function runtimeFor(compiledOrRaw, options = {}) {
  const compiled = compiledOrRaw && compiledOrRaw.kind === 'device' ? compiledOrRaw : compileDevice(compiledOrRaw);
  const clock = options.clock ?? createManualClock();
  const events = [];
  const activities = [];
  const disconnects = [];
  const runtime = createDeviceRuntime(compiled, {
    clock, hooks: options.hooks, randomSeed: options.randomSeed,
    emitNotification: (event) => events.push(event),
    emitDisconnected: (event) => disconnects.push(event),
    onActivity: (event) => activities.push(event),
  });
  return { compiled, runtime, clock, events, activities, disconnects };
}

function expectGattError(fn, status, message) {
  let caught;
  try { fn(); } catch (error) { caught = error; }
  assert.ok(caught instanceof GattError, 'expected GattError, got ' + (caught ? caught.name + ': ' + caught.message : 'no error'));
  assert.equal(caught.gattStatus, status);
  if (message !== undefined) assert.equal(caught.message, message);
  return caught;
}

function getError(fn) {
  try { fn(); } catch (error) { return error; }
  return null;
}

function fragmentProfile(extra = {}) {
  const profile = {
    schemaVersion: 3, id: 'custom.p1-fragments', name: 'P1 Fragments', peripheral: { address: '02:00:00:00:00:c2', chunkSize: 60 },
    options: { mtu: 30, maxWriteLength: 60 },
    gatt: { services: [{ uuid: 'FFF0', characteristics: [
      { uuid: 'FFF1', properties: ['read', 'write', 'writeWithoutResponse', 'notify'], value: '00' },
      { uuid: 'FFF2', properties: ['write', 'notify'], value: '00' },
    ] }] },
    state: { writes: 0, last: 0 },
    behavior: { streams: [], rules: [
      { name: 'merged', characteristic: 'FFF0/FFF1', match: { type: 'any' },
        set: { writes: { add: 1 }, last: { u8: 'payload', offset: 0 } },
        notify: [{ characteristic: 'FFF0/FFF2', value: { payload: true } }] },
    ] },
  };
  return { ...profile, ...extra };
}

test('fragmented writes validate MTU/offset/total and apply merged payload once on final', () => {
  const written = [];
  const h = runtimeFor(fragmentProfile(), { hooks: { onWrite(event) { written.push({ characteristic: event.characteristic, bytes: Buffer.from(event.bytes) }); } } });
  const { runtime, clock, activities } = h;
  const a = runtime.connect({ deviceId: h.compiled.peripheral.deviceId, connectionId: 'a' });
  runtime.commitSubscribe(runtime.prepareSubscribe(a, { serviceUuid: 'FFF0', characteristicUuid: 'FFF2', enabled: true }));
  const write = (token, bytes, offset, final, uuid = 'FFF1') => runtime.prepareWrite(token, {
    serviceUuid: 'FFF0', characteristicUuid: uuid, bytes: Buffer.from(bytes), withResponse: true, offset, final,
  });

  // mtu 30 -> chunkLimit 27 (writeLimit is 60): a single oversized block is rejected before any effect.
  expectGattError(() => write(a, Buffer.alloc(28, 0x10), 0, true), 0x0d, 'Value exceeds MTU payload (27 bytes)');
  assert.equal(written.length, 0);

  // 27 + 27 + 6 = 60 bytes: intermediate blocks have no effects; the final block carries the merged payload.
  const p0 = write(a, Buffer.alloc(27, 0x11), 0, false);
  assert.equal(p0.final, false);
  assert.equal(p0.bytes.length, 27);
  const p1 = write(a, Buffer.alloc(27, 0x22), 27, false);
  assert.equal(p1.final, false);
  const p2 = write(a, Buffer.alloc(6, 0x33), 54, true);
  assert.equal(p2.final, true);
  assert.equal(p2.bytes.length, 60);
  assert.equal(hex(p2.bytes.subarray(0, 2)), '1111');
  assert.equal(hex(p2.bytes.subarray(27, 29)), '2222');
  assert.equal(hex(p2.bytes.subarray(54)), '333333333333');
  assert.equal(written.length, 0, 'intermediate blocks do not run onWrite');
  assert.equal(runtime.stateSnapshot().writes, 0);
  assert.equal(runtime.read(a, { serviceUuid: 'FFF0', characteristicUuid: 'FFF1' }).value, base64([0]));
  runtime.commitWrite(p2);
  clock.advance(0);
  assert.equal(written.length, 1, 'onWrite runs exactly once on final with the merged payload');
  assert.equal(written[0].bytes.length, 60);
  assert.equal(runtime.stateSnapshot().writes, 1);
  assert.equal(runtime.stateSnapshot().last, 0x11, 'rules see the merged payload');
  assert.equal(runtime.read(a, { serviceUuid: 'FFF0', characteristicUuid: 'FFF1' }).value, base64(p2.bytes));
  assert.equal(h.events.length, 1);
  assert.equal(h.events[0].value, base64(p2.bytes));
  assert.equal(Buffer.from(h.events[0].value, 'base64').length, 60);

  // Every block fits, but the merged total > writeLimit (60): the final block fails with 0x0D and clears pending.
  write(a, Buffer.alloc(27, 0x44), 0, false);
  write(a, Buffer.alloc(27, 0x55), 27, false);
  expectGattError(() => write(a, Buffer.alloc(7, 0x66), 54, true), 0x0d, 'Value exceeds write limit (60 bytes)');
  assert.equal(runtime.stateSnapshot().writes, 1, 'failed final never applies the rule');
  // Pending was cleared, so a fresh single block at offset 0 succeeds immediately.
  runtime.commitWrite(write(a, [0x77], 0, true));
  assert.equal(runtime.stateSnapshot().writes, 2);
  assert.equal(runtime.stateSnapshot().last, 0x77);

  // An intermediate block that pushes the cumulative bytes beyond writeLimit is rejected
  // immediately (not only on final), and pending fragments are discarded.
  write(a, Buffer.alloc(27, 0xaa), 0, false);
  write(a, Buffer.alloc(27, 0xbb), 27, false);
  expectGattError(() => write(a, Buffer.alloc(27, 0xcc), 54, false), 0x0d, 'Value exceeds write limit (60 bytes)');
  expectGattError(() => write(a, [0xdd], 54, true), 0x07, 'Invalid offset');
  runtime.commitWrite(write(a, [0xee], 0, true));
  assert.equal(runtime.stateSnapshot().writes, 3);
  assert.equal(runtime.stateSnapshot().last, 0xee);

  // Offset mismatch raises 0x07 'Invalid offset' and clears pending.
  write(a, Buffer.alloc(27, 0x88), 0, false);
  expectGattError(() => write(a, [0x99], 28, true), 0x07, 'Invalid offset');
  expectGattError(() => write(a, [0x99], 27, true), 0x07, 'Invalid offset');
  runtime.commitWrite(write(a, [0x9a], 0, true));
  assert.equal(runtime.stateSnapshot().writes, 4);

  // Invalid offset / final types are rejected without corrupting pending state.
  for (const bad of [-1, 1.5, '0', null]) {
    expectGattError(() => write(a, [1], bad, true), 0x07, 'Invalid offset');
  }
  expectGattError(() => write(a, [1], 0, 'yes'), 0x0d, 'Invalid final');

  // Pending writes accumulate per link + characteristic independently.
  const hookCountBefore = written.length;
  write(a, Buffer.alloc(27, 0xaa), 0, false, 'FFF1');
  write(a, Buffer.alloc(27, 0xbb), 0, false, 'FFF2');
  const fff2Tx = write(a, [0xbc], 27, true, 'FFF2');
  assert.equal(fff2Tx.bytes.length, 28);
  assert.equal(fff2Tx.bytes[0], 0xbb);
  assert.equal(fff2Tx.bytes[27], 0xbc);
  runtime.commitWrite(fff2Tx);
  const fff1Tx = write(a, [0xab], 27, true, 'FFF1');
  assert.equal(fff1Tx.bytes.length, 28);
  assert.equal(fff1Tx.bytes[0], 0xaa);
  runtime.commitWrite(fff1Tx);
  assert.equal(written.length, hookCountBefore + 2);
  assert.equal(written.at(-2).characteristic, 'FFF0/FFF2');
  assert.equal(written.at(-2).bytes.length, 28);
  assert.equal(written.at(-1).characteristic, 'FFF0/FFF1');
  assert.equal(written.at(-1).bytes.length, 28);
  assert.equal(activities.filter((event) => event.action === 'behavior.error').length, 0);

  // Disconnect discards pending fragments: after reconnect offset 27 is no longer valid.
  const b = runtime.connect({ deviceId: h.compiled.peripheral.deviceId, connectionId: 'b' });
  write(b, Buffer.alloc(27, 0xcc), 0, false);
  runtime.disconnect(b);
  const c = runtime.connect({ deviceId: h.compiled.peripheral.deviceId, connectionId: 'c' });
  expectGattError(() => write(c, [0xcd], 27, true), 0x07, 'Invalid offset');
  runtime.commitWrite(write(c, [0xce], 0, true));
  assert.equal(runtime.stateSnapshot().last, 0xce);

  // A smaller writeLimit than mtu-3 clamps chunkLimit: 30 mtu with 10 writeLimit -> chunkLimit 10.
  const clamped = compileDevice(fragmentProfile({ id: 'custom.p1-frag-clamp', options: { mtu: 30, maxWriteLength: 10 } }));
  const cl = runtimeFor(clamped);
  const ct = cl.runtime.connect({ deviceId: clamped.peripheral.deviceId });
  expectGattError(() => cl.runtime.prepareWrite(ct, { serviceUuid: 'FFF0', characteristicUuid: 'FFF1', bytes: Buffer.alloc(11, 1), withResponse: true }), 0x0d, 'Value exceeds MTU payload (10 bytes)');
  assert.equal(cl.runtime.prepareWrite(ct, { serviceUuid: 'FFF0', characteristicUuid: 'FFF1', bytes: Buffer.alloc(10, 1), withResponse: true }).bytes.length, 10);
});

test('fragmented writes consume the characteristic write fault only on offset 0', () => {
  const profile = fragmentProfile({
    id: 'custom.p1-frag-fault',
    gatt: { services: [{ uuid: 'FFF0', characteristics: [
      { uuid: 'FFF1', properties: ['read', 'write', 'notify'], value: '00', faults: { write: { status: 0x0e, times: 1, message: 'First chunk rejected' } } },
    ] }] },
    behavior: { streams: [], rules: [] },
  });
  const h = runtimeFor(profile);
  const t = h.runtime.connect({ deviceId: h.compiled.peripheral.deviceId });
  const write = (bytes, offset, final) => h.runtime.prepareWrite(t, { serviceUuid: 'FFF0', characteristicUuid: 'FFF1', bytes: Buffer.from(bytes), withResponse: true, offset, final });
  // First offset-0 fragment consumes the one-shot fault and does not leave pending bytes behind.
  expectGattError(() => write([1, 2], 0, false), 0x0e, 'First chunk rejected');
  expectGattError(() => write([1, 2], 2, true), 0x07, 'Invalid offset');
  const first = write([1, 2], 0, false);
  assert.equal(first.final, false);
  // The continuation (offset > 0) never consumes the fault again.
  const last = write([3, 4, 5], 2, true);
  assert.equal(last.bytes.length, 5);
  assert.deepEqual(Array.from(last.bytes), [1, 2, 3, 4, 5]);
  h.runtime.commitWrite(last);
  assert.equal(h.runtime.read(t, { serviceUuid: 'FFF0', characteristicUuid: 'FFF1' }).value, base64([1, 2, 3, 4, 5]));
  assert.equal(h.activities.filter((event) => event.action === 'behavior.error').length, 0);
});

test('checkWrite evaluates fail rules on the merged final payload only and clears rejected fragments', () => {
  const profile = {
    schemaVersion: 3, id: 'custom.p1-frag-check', name: 'P1 Frag Check', peripheral: { address: '02:00:00:00:00:c3' },
    options: { mtu: 23, maxWriteLength: 64 },
    gatt: { services: [{ uuid: 'FFF0', characteristics: [{ uuid: 'FFF1', properties: ['read', 'write', 'notify'], value: '00' }] }] },
    state: { accepted: 0 },
    behavior: { streams: [], rules: [
      { name: 'reject BAD', characteristic: 'FFF0/FFF1', match: { type: 'text', value: 'BAD' }, fail: { status: 0x05, message: 'Rejected merged' } },
      { name: 'accept BAD!', characteristic: 'FFF0/FFF1', match: { type: 'text', value: 'BAD!' }, set: { accepted: { add: 1 } } },
      { name: 'accept OK', characteristic: 'FFF0/FFF1', match: { type: 'text', value: 'OK' }, set: { accepted: { add: 10 } } },
    ] },
  };
  const h = runtimeFor(profile);
  const { runtime, activities } = h;
  const t = runtime.connect({ deviceId: h.compiled.peripheral.deviceId });
  const check = (text, offset, final) => runtime.checkWrite(t, {
    serviceUuid: 'FFF0', characteristicUuid: 'FFF1', withResponse: true, value: base64(Buffer.from(text)),
    ...(offset === undefined ? {} : { offset }), ...(final === undefined ? {} : { final }),
  });
  const prep = (text, offset = 0, final = true) => {
    const tx = runtime.prepareWrite(t, { serviceUuid: 'FFF0', characteristicUuid: 'FFF1', bytes: Buffer.from(text), withResponse: true, offset, final });
    if (final) runtime.commitWrite(tx);
    return tx;
  };
  const failEvents = () => activities.filter((event) => event.action === 'behavior.fail');

  // A block that would match on its own is ignored while it is only an intermediate fragment.
  assert.equal(check('BAD', 0, false), undefined);
  prep('BAD', 0, false);
  // The merged payload 'BAD!' must not be rejected; the final rule sees it and applies.
  assert.equal(check('!', 3, true), undefined);
  const okTx = prep('!', 3, true);
  assert.equal(okTx.bytes.length, 4);
  assert.equal(okTx.bytes.toString('utf8'), 'BAD!');
  assert.equal(runtime.stateSnapshot().accepted, 1);
  assert.equal(failEvents().length, 0);

  // Merged payload 'BA' + 'D' equals 'BAD': the final checkWrite throws and discards earlier fragments.
  assert.equal(check('BA', 0, false), undefined);
  prep('BA', 0, false);
  expectGattError(() => check('D', 2, true), 0x05, 'Rejected merged');
  assert.equal(failEvents().length, 1);
  assert.equal(failEvents()[0].frame.rule, 'reject BAD');
  assert.equal(failEvents()[0].frame.payloadLength, 3);
  expectGattError(() => runtime.prepareWrite(t, { serviceUuid: 'FFF0', characteristicUuid: 'FFF1', bytes: Buffer.from('D'), withResponse: true, offset: 2, final: true }), 0x07, 'Invalid offset');
  // A fresh standalone write starts cleanly at offset 0.
  assert.equal(check('D', 0, true), undefined);
  runtime.prepareWrite(t, { serviceUuid: 'FFF0', characteristicUuid: 'FFF1', bytes: Buffer.from('D'), withResponse: true, offset: 0, final: true });

  // Single-block regression: matching payload is rejected by checkWrite, while a direct prepare/commit never re-applies fail.
  expectGattError(() => check('BAD'), 0x05, 'Rejected merged');
  const direct = runtime.prepareWrite(t, { serviceUuid: 'FFF0', characteristicUuid: 'FFF1', bytes: Buffer.from('BAD'), withResponse: true });
  assert.equal(runtime.commitWrite(direct), undefined);
  assert.equal(runtime.stateSnapshot().accepted, 1);
  assert.equal(failEvents().length, 2);
  assert.equal(activities.at(-1).action, 'behavior.miss');

  // Intermediate payload matches nothing, merged differs: accepted.
  assert.equal(check('BAD', 0, false), undefined);
  prep('BAD', 0, false);
  assert.equal(check('?', 3, true), undefined);
  prep('?', 3, true);
  assert.equal(runtime.stateSnapshot().accepted, 1);
  assert.equal(check('OK'), undefined);
  prep('OK');
  assert.equal(runtime.stateSnapshot().accepted, 11);

  // checkWrite skips fail evaluation when offset does not match pending; prepareWrite reports 0x07.
  assert.equal(check('zz', 5, true), undefined);
  expectGattError(() => runtime.prepareWrite(t, { serviceUuid: 'FFF0', characteristicUuid: 'FFF1', bytes: Buffer.from('zz'), withResponse: true, offset: 5, final: true }), 0x07, 'Invalid offset');

  // Merged total over writeLimit skips fail evaluation; prepareWrite reports the total-limit error and clears pending.
  for (let i = 0; i < 3; i += 1) {
    assert.equal(check('A'.repeat(20), i * 20, false), undefined);
    prep('A'.repeat(20), i * 20, false);
  }
  assert.equal(check('B'.repeat(5), 60, true), undefined);
  expectGattError(() => prep('B'.repeat(5), 60, true), 0x0d, 'Value exceeds write limit (64 bytes)');
  // Pending was cleared, so a new 64-byte write at offset 0 is valid.
  assert.equal(check('Z'.repeat(20), 0, false), undefined);
  prep('Z'.repeat(20), 0, false);
});

test('linkState compiles, clones per link and stays isolated from device state', () => {
  const base = {
    schemaVersion: 3, id: 'custom.p1-linkstate', name: 'P1 LinkState', peripheral: { address: '02:00:00:00:00:c4' },
    gatt: { services: [{ uuid: 'FFF0', characteristics: [
      { uuid: 'FFF1', properties: ['read', 'write', 'notify'], value: '00', read: { bytes: [{ u8: 'link.cnt' }] } },
      { uuid: 'FFF2', properties: ['read'], value: '00', read: { bytes: [{ u8: 'link.missing' }] } },
      { uuid: 'FFF3', properties: ['read'], value: '00', read: { bytes: [{ u8: 'state.dev' }] } },
    ] }] },
    state: { dev: 1 },
    linkState: { cnt: 2, nested: { x: 1 } },
    behavior: { streams: [], rules: [
      { name: 'bad link target', characteristic: 'FFF0/FFF1', match: { type: 'text', value: 'bad' }, set: { 'link.nope': { add: 1 } } },
      { name: 'bump link', characteristic: 'FFF0/FFF1', match: { type: 'any' }, set: { 'link.cnt': { add: 1 }, dev: { add: 10 } } },
    ] },
  };
  const compiledWith = compileProfile(base);
  assert.deepEqual(compiledWith.linkState, { cnt: 2, nested: { x: 1 } });
  assert.deepEqual(compiledWith.profile.linkState, { cnt: 2, nested: { x: 1 } });
  assert.deepEqual(compiledWith.profile.state, { dev: 1 });
  const plain = compileProfile({ ...base, linkState: undefined });
  assert.deepEqual(plain.linkState, {});
  assert.deepEqual(plain.profile.linkState, {});
  for (const linkState of [null, [], 'x', 5]) {
    assert.throws(() => compileProfile({ ...base, linkState }), /linkState 必须为 JSON 对象/, JSON.stringify(linkState));
  }
  assert.throws(() => compileProfile({ ...base, state: { 'link.x': 1 } }), /state 顶层 key 不能以 link\. 开头/);
  assert.equal(compileProfile({ ...base, state: { link: 1, a: { link: { x: 2 } } } }).state.link, 1);

  const h = runtimeFor(compiledWith);
  const { runtime, activities } = h;
  const a = runtime.connect({ deviceId: compiledWith.peripheral.deviceId, connectionId: 'a' });
  const b = runtime.connect({ deviceId: compiledWith.peripheral.deviceId, connectionId: 'b' });
  const readF = (token, char) => runtime.read(token, { serviceUuid: 'FFF0', characteristicUuid: char });
  const writeF = (token, bytes) => runtime.commitWrite(runtime.prepareWrite(token, { serviceUuid: 'FFF0', characteristicUuid: 'FFF1', bytes: Buffer.from(bytes), withResponse: true }));
  assert.deepEqual(runtime.linkStateSnapshot(a), { cnt: 2, nested: { x: 1 } });
  assert.deepEqual(runtime.linkStateSnapshot(b), { cnt: 2, nested: { x: 1 } });
  // Snapshots are clones; mutating one never leaks into the runtime.
  const snap = runtime.linkStateSnapshot(a);
  snap.cnt = 99; snap.nested.x = 99;
  assert.deepEqual(runtime.linkStateSnapshot(a), { cnt: 2, nested: { x: 1 } });
  assert.equal(readF(a, 'FFF1').value, base64([2]));
  assert.equal(readF(b, 'FFF1').value, base64([2]));

  writeF(a, [0]);
  assert.deepEqual(runtime.linkStateSnapshot(a), { cnt: 3, nested: { x: 1 } });
  assert.deepEqual(runtime.linkStateSnapshot(b), { cnt: 2, nested: { x: 1 } });
  assert.deepEqual(runtime.stateSnapshot(), { dev: 11 }, 'device state is shared and never holds link keys');
  assert.deepEqual(compiledWith.linkState, { cnt: 2, nested: { x: 1 } }, 'compiled template is never mutated');
  assert.equal(readF(a, 'FFF1').value, base64([3]));
  assert.equal(readF(b, 'FFF1').value, base64([2]));
  assert.equal(readF(b, 'FFF3').value, base64([11]));
  const linkChanges = activities.filter((event) => event.action === 'state.change' && event.frame.keys.includes('link.cnt'));
  assert.equal(linkChanges.length, 1);
  assert.deepEqual(linkChanges[0].frame.keys, ['link.cnt', 'dev']);
  assert.equal(activities.some((event) => event.action === 'state.change' && event.frame.stream === undefined && event.frame.keys.join() === 'dev'), false);

  // Missing link source: plain read error (not a GATT error); missing relative link target: rule error, no partial state.
  const missing = getError(() => readF(a, 'FFF2'));
  assert.equal(missing instanceof GattError, false);
  assert.match(missing.message, /linkState 缺少字段 missing/);
  writeF(a, 'bad');
  const error = activities.filter((event) => event.action === 'behavior.error').at(-1);
  assert.match(error.frame.reason, /规则「bad link target」/);
  assert.match(error.frame.reason, /linkState 缺少字段 nope/);
  assert.deepEqual(runtime.linkStateSnapshot(a), { cnt: 3, nested: { x: 1 } });
  assert.deepEqual(runtime.stateSnapshot(), { dev: 11 });

  // setState only touches device state and cannot address link.* keys.
  assert.throws(() => runtime.setState({ 'link.cnt': 9 }), /setState 仅支持设备状态/);
  assert.deepEqual(runtime.linkStateSnapshot(a), { cnt: 3, nested: { x: 1 } });
  assert.deepEqual(runtime.stateSnapshot(), { dev: 11 });

  // Disconnect clears the link (snapshot {}) and reconnecting starts again from the template clone.
  runtime.disconnect(a);
  assert.deepEqual(runtime.linkStateSnapshot(a), {});
  assert.deepEqual(runtime.linkStateSnapshot('missing'), {});
  const c = runtime.connect({ deviceId: compiledWith.peripheral.deviceId, connectionId: 'c' });
  assert.deepEqual(runtime.linkStateSnapshot(c), { cnt: 2, nested: { x: 1 } });
  assert.equal(readF(c, 'FFF1').value, base64([2]));
  assert.deepEqual(runtime.linkStateSnapshot(b), { cnt: 2, nested: { x: 1 } });
});

test('rule trigger validation covers on/characteristic/match/payload/fail constraints', () => {
  const profileBase = {
    schemaVersion: 3, id: 'custom.p1-trigger-validation', name: 'P1 Trigger Validation', peripheral: { address: '02:00:00:00:00:c5' },
    gatt: { services: [{ uuid: 'FFF0', characteristics: [
      { uuid: 'FFF1', properties: ['read', 'write', 'notify'], value: '00' },
      { uuid: 'FFF2', properties: ['write'], value: '00' },
      { uuid: 'FFF3', properties: ['read'], value: '00' },
      { uuid: 'FFF4', properties: ['notify'], value: '00' },
    ] }] },
    state: { x: 1 },
    linkState: { n: 1 },
  };
  const withRules = (rules) => compileProfile({ ...profileBase, behavior: { streams: [], rules } });

  // Valid rules for each trigger; only write rules keep match/characteristic in the normalized shape.
  const compiled = withRules([
    { name: 'w', characteristic: 'FFF0/FFF1', match: { type: 'text', value: 'a' }, set: { y: { u8: 'payload', offset: 0 } }, notify: [{ characteristic: 'FFF0/FFF4', value: { payload: true } }] },
    { name: 'r', on: 'read', characteristic: 'FFF0/FFF1', match: { type: 'any' }, set: { y: { add: 1 }, 'link.r': { now: true, mod: 10 } }, notify: [{ characteristic: 'FFF0/FFF4', value: { bytes: [{ u8: 'state.y' }] } }] },
    { name: 's', on: 'subscribe', characteristic: 'FFF0/FFF4', whenState: 'start', set: { y: 3 } },
    { name: 'c', on: 'connect', set: { y: 4 }, nextState: 'ready' },
    { name: 'd', on: 'disconnect', set: { y: 5 }, delayMs: 0 },
  ]);
  const rules = compiled.profile.behavior.rules;
  assert.equal(rules[0].on, 'write');
  assert.equal(rules[0].characteristic, u16('FFF0') + '/' + u16('FFF1'));
  assert.deepEqual(rules[0].match, { type: 'text', value: 'a' });
  assert.equal(rules[1].on, 'read');
  assert.equal(rules[1].characteristic, u16('FFF0') + '/' + u16('FFF1'));
  assert.equal(Object.hasOwn(rules[1], 'match'), false);
  assert.equal(rules[2].on, 'subscribe');
  assert.equal(rules[2].whenState, 'start');
  assert.equal(rules[3].on, 'connect');
  assert.equal(Object.hasOwn(rules[3], 'characteristic'), false);
  assert.equal(Object.hasOwn(rules[3], 'match'), false);
  assert.equal(rules[3].nextState, 'ready');
  assert.equal(rules[4].on, 'disconnect');
  assert.equal(Object.hasOwn(rules[4], 'characteristic'), false);
  assert.equal(compiled.rules[3].triggerKey, null);
  assert.equal(compiled.rules[3].trigger, null);
  assert.equal(compiled.rules[1].triggerKey, u16('FFF0') + '/' + u16('FFF1'));

  const invalid = [
    [{ on: 'timer', characteristic: 'FFF0/FFF1' }, /on 必须为 write、read、subscribe、connect 或 disconnect/],
    [{ on: 'read' }, /需要 characteristic/],
    [{ on: 'subscribe' }, /需要 characteristic/],
    [{ on: 'read', characteristic: 'FFF0/FFF2' }, /不支持读取/],
    [{ on: 'subscribe', characteristic: 'FFF0/FFF3' }, /不支持通知或指示/],
    [{ on: 'connect', characteristic: 'FFF0/FFF1' }, /不能指定 characteristic/],
    [{ on: 'disconnect', characteristic: 'FFF0/FFF1' }, /不能指定 characteristic/],
    [{ on: 'connect', serviceUuid: 'FFF0', characteristicUuid: 'FFF1' }, /不能指定 characteristic/],
    [{ on: 'read', characteristic: 'FFF0/FFF1', match: { type: 'hex', value: '01' } }, /match 仅 write/],
    [{ on: 'subscribe', characteristic: 'FFF0/FFF4', match: { type: 'text', value: 'x' } }, /match 仅 write/],
    [{ on: 'connect', match: { type: 'json', value: { a: 1 } } }, /match 仅 write/],
    [{ on: 'read', characteristic: 'FFF0/FFF1', set: { y: { u8: 'payload', offset: 0 } } }, /不能引用 payload/],
    [{ on: 'subscribe', characteristic: 'FFF0/FFF4', set: { y: { if: { state: 'x', gte: 1 }, then: { u8: 'payload', offset: 0 }, else: 0 } } }, /不能引用 payload/],
    [{ on: 'read', characteristic: 'FFF0/FFF1', notify: [{ characteristic: 'FFF0/FFF4', value: { payload: true } }] }, /不能引用 payload/],
    [{ on: 'disconnect', notify: [{ characteristic: 'FFF0/FFF4', value: { bytes: [{ u16le: 'payload', offset: 0 }] } }] }, /不能引用 payload/],
    [{ on: 'read', characteristic: 'FFF0/FFF1', fail: { status: 5 } }, /fail 仅支持 on:"write"/],
    [{ on: 'connect', fail: { status: 5 } }, /fail 仅支持 on:"write"/],
    [{ on: 'read', characteristic: 'FFF0/FFF1', set: { '__proto__.polluted': 1 } }, /__proto__|不允许/],
    [{ on: 'read', characteristic: 'FFF0/FFF1', set: { 'a..b': 1 } }, /空段/],
    [{ on: 'read', characteristic: 'FFF0/FFF1', set: { 'link.': 1 } }, /路径|非空/],
    [{ on: 'read', characteristic: 'FFF0/FFF1', set: { 'constructor.x': 1 } }, /constructor|不允许/],
  ];
  for (const [rule, pattern] of invalid) assert.throws(() => withRules([rule]), pattern, JSON.stringify(rule));
  // Stream set keys follow the same path rules.
  assert.throws(() => compileProfile({ ...profileBase, behavior: { streams: [{ id: 's', characteristic: 'FFF0/FFF4', everyMs: 10, value: '00', set: { 'a..b': 1 } }] } }), /空段/);
  assert.equal(compileProfile({ ...profileBase, behavior: { streams: [{ id: 's', characteristic: 'FFF0/FFF4', everyMs: 10, value: '00', set: { 'link.a.b': 1, 'nested.c': 2 } }] } }).streams[0].setEntries.length, 2);
});

test('linkState and nested device state flow through rules, streams, descriptor reads and hook effects', () => {
  const profile = {
    schemaVersion: 3, id: 'custom.p1-paths', name: 'P1 Paths', peripheral: { address: '02:00:00:00:00:c6' },
    gatt: { services: [{ uuid: 'FFF0', characteristics: [
      { uuid: 'FFF1', properties: ['read', 'write', 'notify'], value: '00',
        read: { bytes: [{ u8: 'link.n.v' }, { u16le: 'state.a.b' }] },
        descriptors: [{ uuid: '2901', value: '00', readable: true, writable: true, read: { bytes: [{ u8: 'link.n.v' }] } }] },
      { uuid: 'FFF2', properties: ['notify'], value: '00' },
      { uuid: 'FFF3', properties: ['read', 'notify'], value: '00', read: { bytes: [{ u16le: 'state.a.c' }, { u16le: 'link.total' }] } },
    ] }] },
    state: { a: { b: 1, c: 0 }, tag: 'init' },
    linkState: { n: { v: 10 }, total: 0 },
    behavior: {
      streams: [
        { id: 'beats', characteristic: 'FFF0/FFF2', everyMs: 10, start: 'subscribe',
          set: { 'link.total': { add: 1 }, 'a.c': { add: 2 } },
          value: { bytes: [{ u16le: 'link.total' }, { u16le: 'state.a.c' }] } },
      ],
      rules: [
        { name: 'bad state relative', characteristic: 'FFF0/FFF1', match: { type: 'text', value: 'err' },
          set: { 'a.b': 99, 'a.missing': { add: 1 } } },
        { name: 'write nested', characteristic: 'FFF0/FFF1', match: { type: 'any' },
          set: { 'a.b': { add: 5 }, 'link.n.v': { add: 2 }, 'link.total': { u16le: 'payload', offset: 0 } },
          notify: [{ characteristic: 'FFF0/FFF2', value: { bytes: [0xaa, { u8: 'state.a.b' }] } }] },
      ],
    },
  };
  const hookLog = [];
  const hooks = {
    onConnect(event) {
      hookLog.push(['connect', event.linkToken, event.state.tag, event.linkState.n.v]);
      return { set: { 'link.connected': true, 'a.hooked': 7 } };
    },
    onWrite(event) {
      hookLog.push(['write', event.characteristic, event.state.a.b, event.linkState.n.v, event.bytes.length]);
      return { set: { 'link.written': true, 'a.written': event.bytes[0] } };
    },
    onSubscribe(event) {
      hookLog.push(['subscribe', event.characteristic, event.enabled, event.linkState.connected]);
      return { set: { 'link.sub': event.enabled ? 'yes' : 'no' } };
    },
  };
  const compiled = compileDevice(profile);
  const h = runtimeFor(compiled, { hooks });
  const { runtime, clock, events, activities } = h;
  const a = runtime.connect({ deviceId: compiled.peripheral.deviceId, connectionId: 'a' });
  const b = runtime.connect({ deviceId: compiled.peripheral.deviceId, connectionId: 'b' });
  clock.advance(0);
  // Connect hook effects write both device state (shared) and linkState (per link); connect rules are not defined here.
  assert.deepEqual(runtime.stateSnapshot(), { a: { b: 1, c: 0, hooked: 7 }, tag: 'init' });
  assert.deepEqual(runtime.linkStateSnapshot(a), { n: { v: 10 }, total: 0, connected: true });
  assert.deepEqual(runtime.linkStateSnapshot(b), { n: { v: 10 }, total: 0, connected: true });
  assert.deepEqual(hookLog[0], ['connect', a, 'init', 10]);

  // Subscribe FFF2 on both links: the stream starts per link; the onSubscribe hook writes linkState only.
  runtime.commitSubscribe(runtime.prepareSubscribe(a, { serviceUuid: 'FFF0', characteristicUuid: 'FFF2', enabled: true }));
  runtime.commitSubscribe(runtime.prepareSubscribe(b, { serviceUuid: 'FFF0', characteristicUuid: 'FFF2', enabled: true }));
  assert.equal(runtime.linkStateSnapshot(a).sub, 'yes');
  assert.equal(runtime.linkStateSnapshot(b).sub, 'yes');
  assert.equal(Object.hasOwn(runtime.stateSnapshot(), 'sub'), false);
  clock.advance(0);
  // First tick on each link: a: total 0->1, b: total 0->1; device a.c is shared and advances twice (0->2->4).
  assert.deepEqual(runtime.linkStateSnapshot(a), { n: { v: 10 }, total: 1, connected: true, sub: 'yes' });
  assert.deepEqual(runtime.linkStateSnapshot(b), { n: { v: 10 }, total: 1, connected: true, sub: 'yes' });
  assert.deepEqual(runtime.stateSnapshot().a, { b: 1, c: 4, hooked: 7 });
  assert.deepEqual(events.map((event) => event.value), [base64([1, 0, 2, 0]), base64([1, 0, 4, 0])]);

  // Nested write: hook (literal effects) runs before rules; the rule sees the updated state/linkState and sets nested paths.
  events.length = 0;
  const tx = runtime.prepareWrite(a, { serviceUuid: 'FFF0', characteristicUuid: 'FFF1', bytes: Buffer.from([0x05, 0x00]), withResponse: true });
  runtime.commitWrite(tx);
  assert.deepEqual(hookLog.at(-1), ['write', 'FFF0/FFF1', 1, 10, 2], 'onWrite runs before rules and carries live state/linkState');
  assert.deepEqual(runtime.stateSnapshot(), { a: { b: 6, c: 4, hooked: 7, written: 5 }, tag: 'init' });
  assert.deepEqual(runtime.linkStateSnapshot(a), { n: { v: 12 }, total: 5, connected: true, sub: 'yes', written: true });
  assert.deepEqual(runtime.linkStateSnapshot(b), { n: { v: 10 }, total: 1, connected: true, sub: 'yes' });
  clock.advance(0);
  assert.ok(events.some((event) => event.value === base64([0xaa, 6])), 'write rule notification sees nested state.a.b');
  assert.deepEqual(events.map((event) => event.value), [base64([0xaa, 6])], 'no stream tick happens before the next 10 ms boundary');

  // Read specs read nested state and linkState independently per link.
  assert.equal(runtime.read(a, { serviceUuid: 'FFF0', characteristicUuid: 'FFF1' }).value, base64([12, 6, 0]));
  assert.equal(runtime.read(b, { serviceUuid: 'FFF0', characteristicUuid: 'FFF1' }).value, base64([10, 6, 0]));
  assert.equal(runtime.readDescriptor(a, { serviceUuid: 'FFF0', characteristicUuid: 'FFF1', descriptorUuid: '2901' }).value, base64([12]));
  assert.equal(runtime.readDescriptor(b, { serviceUuid: 'FFF0', characteristicUuid: 'FFF1', descriptorUuid: '2901' }).value, base64([10]));

  // Stream ticks: a and b advance their own link.total while sharing device a.c.
  events.length = 0;
  clock.advance(10);
  assert.deepEqual(runtime.linkStateSnapshot(a).total, 6);
  assert.deepEqual(runtime.linkStateSnapshot(b).total, 2);
  assert.equal(runtime.stateSnapshot().a.c, 8);
  assert.deepEqual(events.map((event) => event.value), [base64([6, 0, 6, 0]), base64([2, 0, 8, 0])]);
  assert.equal(runtime.read(a, { serviceUuid: 'FFF0', characteristicUuid: 'FFF3' }).value, base64([8, 0, 6, 0]));
  assert.equal(runtime.read(b, { serviceUuid: 'FFF0', characteristicUuid: 'FFF3' }).value, base64([8, 0, 2, 0]));

  // A failing relative rule is atomic for the rule patch: earlier rule keys are rolled back and no partial target is created.
  // (Hook effects run before rules and are not part of the rule transaction, so a.written reflects the hook's 0x65 = 101.)
  const beforeState = runtime.stateSnapshot();
  const beforeA = runtime.linkStateSnapshot(a);
  runtime.commitWrite(runtime.prepareWrite(a, { serviceUuid: 'FFF0', characteristicUuid: 'FFF1', bytes: Buffer.from('err'), withResponse: true }));
  assert.equal(runtime.stateSnapshot().a.b, beforeState.a.b);
  assert.equal(Object.hasOwn(runtime.stateSnapshot().a, 'missing'), false);
  assert.equal(runtime.stateSnapshot().tag, beforeState.tag);
  assert.deepEqual(runtime.linkStateSnapshot(a), beforeA);
  const error = activities.filter((event) => event.action === 'behavior.error').at(-1);
  assert.match(error.frame.reason, /规则「bad state relative」/);
  assert.match(error.frame.reason, /状态缺少字段 a\.missing/);

  // setState supports dot paths atomically and never leaks link.* keys.
  const updated = runtime.setState({ 'a.b': 20, 'deep.x.y': 3 });
  assert.deepEqual(updated, { a: { b: 20, c: 8, hooked: 7, written: 101 }, tag: 'init', deep: { x: { y: 3 } } });
  assert.deepEqual(runtime.stateSnapshot().deep, { x: { y: 3 } });
  assert.deepEqual(runtime.linkStateSnapshot(a).n, { v: 12 });
  assert.equal(activities.filter((event) => event.action === 'state.change' && event.frame.manual).at(-1).frame.keys.join(), 'a.b,deep.x.y');
  assert.throws(() => runtime.setState({ 'link.x': 1 }), /setState 仅支持设备状态/);
  runtime.setState({ a: 5 });
  assert.throws(() => runtime.setState({ 'a.b': 1 }), /中间段 a 不是普通对象/);
  assert.deepEqual(runtime.stateSnapshot(), { a: 5, tag: 'init', deep: { x: { y: 3 } } }, 'failed setState leaves state untouched');
  const badRead = getError(() => runtime.read(a, { serviceUuid: 'FFF0', characteristicUuid: 'FFF3' }));
  assert.match(badRead.message, /状态缺少字段 a\.c/);
  assert.deepEqual(runtime.setState({}), runtime.stateSnapshot());
  assert.equal(activities.filter((event) => event.action === 'behavior.miss' && event.frame.trigger === 'read').length > 0, true);
});

test('descriptor read ValueSpecs evaluate dynamically and keep legacy descriptor shapes unchanged', () => {
  const build = (descriptors) => ({
    schemaVersion: 3, id: 'custom.p1-desc-dynamic', name: 'P1 Descriptor Dynamic', peripheral: { address: '02:00:00:00:00:c7' },
    gatt: { services: [{ uuid: 'FFF0', characteristics: [
      { uuid: 'FFF1', properties: ['read', 'write', 'notify'], value: '00', descriptors },
      { uuid: 'FFF3', properties: ['read'], value: '00', read: { bytes: [{ u8: 'state.level' }] } },
    ] }] },
    state: { level: 5, nested: { deep: 2 } },
    linkState: { cnt: 3 },
    behavior: { streams: [], rules: [
      { name: 'bump', characteristic: 'FFF0/FFF1', match: { type: 'any' }, set: { level: { add: 1 }, 'link.cnt': { add: 1 } } },
    ] },
  });
  const descriptors = [
    { uuid: '2901', value: '41', readable: true, writable: true },
    { uuid: '2903', value: '0000', readable: true, writable: true, read: { bytes: [{ u8: 'state.level' }, { u8: 'link.cnt' }, { u16le: 'state.nested.deep' }] } },
    { uuid: '2904', value: '0000', readable: false, writable: true },
    { uuid: '2905', value: '0000', readable: true, writable: false },
  ];
  const compiled = compileProfile(build(descriptors));
  const profileDescriptors = compiled.profile.gatt.services[0].characteristics[0].descriptors;
  assert.equal(Object.hasOwn(profileDescriptors[0], 'read'), false);
  assert.deepEqual(profileDescriptors[1].read, { bytes: [{ u8: 'state.level' }, { u8: 'link.cnt' }, { u16le: 'state.nested.deep' }] });
  const discoverDescriptor = compiled.services[0].characteristics[0].descriptors[1];
  assert.equal(Object.hasOwn(discoverDescriptor, 'read'), false);
  assert.deepEqual(discoverDescriptor, { uuid: u16('2903'), readable: true, writable: true });

  for (const [read, pattern] of [
    [{ payload: true }, /descriptors\[0\]\.read 不能引用 payload/],
    [{ bytes: [{ u8: 'payload', offset: 0 }] }, /descriptors\[0\]\.read 不能引用 payload/],
    [{ bytes: [256] }, /0–255/],
    [{ text: 5 }, /text 必须是字符串/],
    ['abc', /Hex/],
  ]) {
    assert.throws(() => compileProfile(build([{ uuid: '2901', readable: true, read }])), pattern, JSON.stringify(read));
  }

  const h = runtimeFor(compiled);
  const { runtime } = h;
  const a = runtime.connect({ deviceId: compiled.peripheral.deviceId, connectionId: 'a' });
  const b = runtime.connect({ deviceId: compiled.peripheral.deviceId, connectionId: 'b' });
  const read = (token, uuid) => runtime.readDescriptor(token, { serviceUuid: 'FFF0', characteristicUuid: 'FFF1', descriptorUuid: uuid });
  const write = (token, uuid, text) => runtime.writeDescriptor(token, { serviceUuid: 'FFF0', characteristicUuid: 'FFF1', descriptorUuid: uuid, value: base64(Buffer.from(text)) });

  // No read spec: reads use the current descriptor value (and writes update it).
  assert.equal(read(a, '2901').value, base64([0x41]));
  write(a, '2901', 'New');
  assert.equal(read(a, '2901').value, base64('New'));
  assert.equal(read(b, '2901').value, base64('New'));
  // Read spec: dynamic evaluation with state/linkState, independent of stored values.
  assert.equal(read(a, '2903').value, base64([5, 3, 2, 0]));
  assert.equal(read(b, '2903').value, base64([5, 3, 2, 0]));
  runtime.setState({ level: 9, 'nested.deep': 7 });
  assert.equal(read(a, '2903').value, base64([9, 3, 7, 0]));
  // Writes from link a change shared device state (level) and its own linkState (cnt); link b keeps cnt 3.
  runtime.commitWrite(runtime.prepareWrite(a, { serviceUuid: 'FFF0', characteristicUuid: 'FFF1', bytes: Buffer.from([0]), withResponse: true }));
  assert.equal(read(a, '2903').value, base64([10, 4, 7, 0]));
  assert.equal(read(b, '2903').value, base64([10, 3, 7, 0]));
  // Descriptor permission and validation errors keep their P0 GattError statuses.
  expectGattError(() => read(a, '2904'), 0x02, 'Descriptor is not readable');
  expectGattError(() => write(a, '2905', 'x'), 0x03, 'Descriptor is not writable');
  expectGattError(() => read(a, '2999'), 0x0a, 'Unknown descriptor');
  expectGattError(() => runtime.writeDescriptor(a, { serviceUuid: 'FFF0', characteristicUuid: 'FFF1', descriptorUuid: '2901', value: '%%%' }), 0x0d, 'Invalid descriptor value');
});

test('onDescriptorRead/onDescriptorWrite hooks override values, apply effects atomically and fall back on errors', () => {
  const D2901 = u16('2901');
  const D2903 = u16('2903');
  const profile = {
    schemaVersion: 3, id: 'custom.p1-desc-hooks', name: 'P1 Descriptor Hooks', peripheral: { address: '02:00:00:00:00:c8', chunkSize: 64 },
    gatt: { services: [{ uuid: 'FFF0', characteristics: [
      { uuid: 'FFF1', properties: ['read', 'write', 'notify'], value: '00', descriptors: [
        { uuid: '2901', value: '41', readable: true, writable: true },
        { uuid: '2903', value: '0000', readable: true, writable: true, read: { bytes: [{ u8: 'state.level' }, { u8: 'link.cnt' }] } },
        { uuid: '2904', value: '0000', readable: false, writable: true },
      ] },
      { uuid: 'FFF2', properties: ['notify'], value: '00' },
    ] }] },
    state: { level: 5, mark: 0, written: 0 },
    linkState: { cnt: 3, mark: 0 },
    behavior: { streams: [], rules: [] },
  };
  let readMode = 'override';
  let writeMode = 'effects';
  const readCalls = [];
  const writeCalls = [];
  const hooks = {
    onDescriptorRead(event) {
      readCalls.push({ connectionId: event.connectionId, linkToken: event.linkToken, characteristic: event.characteristic,
        descriptorUuid: event.descriptorUuid, value: event.value, bytes: Buffer.from(event.bytes),
        level: event.state.level, mark: event.state.mark, cnt: event.linkState.cnt, lmark: event.linkState.mark });
      if (event.descriptorUuid !== D2901) return undefined;
      if (readMode === 'override') return { value: Buffer.from('Hook!'), set: { mark: 1, 'link.mark': 2 }, notify: [{ characteristic: 'FFF0/FFF2', value: Buffer.from([0xee]) }] };
      if (readMode === 'raw') return Buffer.from([9, 8]);
      if (readMode === 'badValue') return { value: 123, set: { mark: 99 } };
      if (readMode === 'badEffect') return { value: Buffer.from([7]), set: { mark: 77 }, notify: [{ characteristic: 'FFF0/FFFF', value: '00' }] };
      if (readMode === 'throw') throw new Error('dread boom');
      return undefined;
    },
    onDescriptorWrite(event) {
      writeCalls.push({ connectionId: event.connectionId, linkToken: event.linkToken, characteristic: event.characteristic,
        descriptorUuid: event.descriptorUuid, value: event.value, bytes: Buffer.from(event.bytes),
        level: event.state.level, mark: event.state.mark, cnt: event.linkState.cnt, lmark: event.linkState.mark });
      if (event.descriptorUuid !== D2901) return undefined;
      if (writeMode === 'effects') return { set: { written: 9, 'link.written': 4 }, notify: [{ characteristic: 'FFF0/FFF2', value: Buffer.from([0xdd]) }] };
      if (writeMode === 'badEffect') return { set: { written: 50 }, notify: [{ characteristic: 'FFF0/FFFF', value: '00' }] };
      if (writeMode === 'throw') throw new Error('dwrite boom');
      return undefined;
    },
  };
  const h = runtimeFor(profile, { hooks });
  const { runtime, clock, events, activities } = h;
  const a = runtime.connect({ deviceId: h.compiled.peripheral.deviceId, connectionId: 'a' });
  const b = runtime.connect({ deviceId: h.compiled.peripheral.deviceId, connectionId: 'b' });
  runtime.commitSubscribe(runtime.prepareSubscribe(a, { serviceUuid: 'FFF0', characteristicUuid: 'FFF2', enabled: true }));
  const read = (token, uuid) => runtime.readDescriptor(token, { serviceUuid: 'FFF0', characteristicUuid: 'FFF1', descriptorUuid: uuid });
  const write = (token, uuid, text) => runtime.writeDescriptor(token, { serviceUuid: 'FFF0', characteristicUuid: 'FFF1', descriptorUuid: uuid, value: base64(Buffer.from(text)) });
  const lastError = () => activities.filter((event) => event.action === 'behavior.error').at(-1);

  // Effects-form hook result: value override + state/linkState set + notification, validated and applied atomically.
  assert.equal(read(a, '2901').value, base64('Hook!'));
  assert.deepEqual({ level: readCalls.at(-1).level, mark: readCalls.at(-1).mark, cnt: readCalls.at(-1).cnt, lmark: readCalls.at(-1).lmark }, { level: 5, mark: 0, cnt: 3, lmark: 0 });
  assert.equal(readCalls.at(-1).connectionId, 'a');
  assert.equal(readCalls.at(-1).linkToken, a);
  assert.equal(readCalls.at(-1).characteristic, 'FFF0/FFF1');
  assert.equal(readCalls.at(-1).descriptorUuid, D2901);
  assert.equal(readCalls.at(-1).value, base64([0x41]), 'event.value carries the declarative read value');
  assert.deepEqual(Array.from(readCalls.at(-1).bytes), [0x41]);
  assert.deepEqual(runtime.stateSnapshot(), { level: 5, mark: 1, written: 0 });
  assert.deepEqual(runtime.linkStateSnapshot(a), { cnt: 3, mark: 2 });
  assert.deepEqual(runtime.linkStateSnapshot(b), { cnt: 3, mark: 0 });
  clock.advance(0);
  assert.deepEqual(events.map((event) => event.value), [base64([0xee])]);
  const changeKeys = activities.filter((event) => event.action === 'state.change').at(-1).frame.keys;
  assert.deepEqual(changeKeys, ['mark', 'link.mark']);
  // The value override is cached device-wide like onRead current values, while effects stay on link a only.
  readMode = 'fallback';
  assert.equal(read(b, '2901').value, base64('Hook!'));
  assert.deepEqual(runtime.linkStateSnapshot(b), { cnt: 3, mark: 0 });

  // Raw Buffer result overrides the value without effects.
  readMode = 'raw';
  assert.equal(read(a, '2901').value, base64([9, 8]));

  // Write hook: incoming bytes in the event, stored value updated before effects, notify + set applied.
  writeMode = 'effects';
  events.length = 0;
  assert.deepEqual(write(a, '2901', 'New'), {});
  assert.deepEqual(writeCalls.at(-1), { connectionId: 'a', linkToken: a, characteristic: 'FFF0/FFF1', descriptorUuid: D2901,
    value: base64('New'), bytes: Buffer.from('New'), level: 5, mark: 1, cnt: 3, lmark: 2 });
  assert.deepEqual(runtime.stateSnapshot(), { level: 5, mark: 1, written: 9 });
  assert.deepEqual(runtime.linkStateSnapshot(a), { cnt: 3, mark: 2, written: 4 });
  assert.deepEqual(runtime.linkStateSnapshot(b), { cnt: 3, mark: 0 });
  assert.equal(activities.filter((event) => event.action === 'descriptor.write').at(-1).frame.descriptorUuid, D2901);
  clock.advance(0);
  assert.deepEqual(events.map((event) => event.value), [base64([0xdd])]);
  readMode = 'fallback';
  assert.equal(read(a, '2901').value, base64('New'));

  // Invalid override value: behavior.error + atomic rollback + declarative fallback.
  readMode = 'badValue';
  assert.equal(read(a, '2901').value, base64('New'));
  assert.equal(lastError().frame.hook, 'onDescriptorRead');
  assert.match(lastError().frame.reason, /hook onDescriptorRead\.value/);
  assert.equal(runtime.stateSnapshot().mark, 1);
  // Invalid later effect: value override and earlier set are not applied.
  readMode = 'badEffect';
  assert.equal(read(a, '2901').value, base64('New'));
  assert.equal(lastError().frame.hook, 'onDescriptorRead');
  assert.match(lastError().frame.reason, /hook 通知目标不存在/);
  assert.equal(runtime.stateSnapshot().mark, 1);
  assert.deepEqual(runtime.linkStateSnapshot(a), { cnt: 3, mark: 2, written: 4 });
  // Thrown hook: error recorded, declarative value returned.
  readMode = 'throw';
  assert.equal(read(a, '2901').value, base64('New'));
  assert.equal(lastError().frame.hook, 'onDescriptorRead');
  assert.match(lastError().frame.reason, /dread boom/);

  // Dynamic read spec: event carries the evaluated value; hooks returning undefined do not interfere.
  readMode = 'fallback';
  assert.equal(read(a, '2903').value, base64([5, 3]));
  assert.equal(readCalls.at(-1).descriptorUuid, D2903);
  assert.equal(readCalls.at(-1).value, base64([5, 3]));
  assert.deepEqual(Array.from(readCalls.at(-1).bytes), [5, 3]);

  // Invalid write hook effects: write itself succeeded, effects are atomic and the hook error is recorded.
  writeMode = 'badEffect';
  write(a, '2901', 'Bad');
  assert.equal(lastError().frame.hook, 'onDescriptorWrite');
  assert.match(lastError().frame.reason, /hook 通知目标不存在/);
  assert.equal(runtime.stateSnapshot().written, 9);
  assert.deepEqual(runtime.linkStateSnapshot(a), { cnt: 3, mark: 2, written: 4 });
  readMode = 'fallback';
  assert.equal(read(a, '2901').value, base64('Bad'));
  // Thrown write hook: value still stored, error recorded.
  writeMode = 'throw';
  write(a, '2901', 'Keep');
  assert.equal(lastError().frame.hook, 'onDescriptorWrite');
  assert.match(lastError().frame.reason, /dwrite boom/);
  assert.equal(read(a, '2901').value, base64('Keep'));
  // Non-readable descriptors never reach the read hook.
  writeMode = 'effects';
  const callsBefore = readCalls.length;
  expectGattError(() => read(a, '2904'), 0x02, 'Descriptor is not readable');
  assert.equal(readCalls.length, callsBefore);
  // Readable-but-unwritable descriptors never reach the write hook.
  const writeCallsBefore = writeCalls.length;
  expectGattError(() => runtime.writeDescriptor(a, { serviceUuid: 'FFF0', characteristicUuid: 'FFF1', descriptorUuid: '2999', value: base64([1]) }), 0x0a, 'Unknown descriptor');
  assert.equal(writeCalls.length, writeCallsBefore);
});

test('descriptor faults are consumed before descriptor hooks run', () => {
  const profile = {
    schemaVersion: 3, id: 'custom.p1-desc-fault-hook', name: 'P1 Descriptor Fault Hook', peripheral: { address: '02:00:00:00:00:cb' },
    gatt: { services: [{ uuid: 'FFF0', characteristics: [
      { uuid: 'FFF1', properties: ['read', 'write'], value: '00', faults: {
        descriptorRead: { status: 0x05, times: 1, message: 'Descriptor read blocked' },
        descriptorWrite: { status: 0x0c, times: 1 },
      }, descriptors: [{ uuid: '2901', value: '41', readable: true, writable: true }] },
    ] }] },
    behavior: { streams: [], rules: [] },
  };
  const readCalls = [];
  const writeCalls = [];
  const hooks = {
    onDescriptorRead(event) { readCalls.push(event.value); return undefined; },
    onDescriptorWrite(event) { writeCalls.push(event.value); return undefined; },
  };
  const h = runtimeFor(profile, { hooks });
  const t = h.runtime.connect({ deviceId: h.compiled.peripheral.deviceId });
  const fields = { serviceUuid: 'FFF0', characteristicUuid: 'FFF1', descriptorUuid: '2901' };
  expectGattError(() => h.runtime.readDescriptor(t, fields), 0x05, 'Descriptor read blocked');
  assert.equal(readCalls.length, 0);
  assert.equal(h.runtime.readDescriptor(t, fields).value, base64([0x41]));
  assert.deepEqual(readCalls, [base64([0x41])]);
  expectGattError(() => h.runtime.writeDescriptor(t, { ...fields, value: base64('New') }), 0x0c, 'GATT error 0x0C');
  assert.equal(writeCalls.length, 0);
  assert.equal(h.runtime.readDescriptor(t, fields).value, base64([0x41]), 'rejected descriptor write leaves the value untouched');
  h.runtime.writeDescriptor(t, { ...fields, value: base64('New') });
  assert.deepEqual(writeCalls, [base64('New')]);
  assert.equal(h.runtime.readDescriptor(t, fields).value, base64('New'));
});

test('read and subscribe trigger rules run after hooks with per-link state and first-match whenState', () => {
  const profile = {
    schemaVersion: 3, id: 'custom.p1-read-sub-triggers', name: 'P1 Read Sub Triggers', peripheral: { address: '02:00:00:00:00:c9', chunkSize: 64 },
    gatt: { services: [{ uuid: 'FFF0', characteristics: [
      { uuid: 'FFF1', properties: ['read', 'write', 'notify'], value: '00', read: { bytes: [{ u8: 'state.value' }] } },
      { uuid: 'FFF2', properties: ['notify'], value: '00' },
      { uuid: 'FFF3', properties: ['read'], value: '00' },
    ] }] },
    state: { value: 1, reads: 0, subs: 0, hookHits: 0, armed: 0, writeHits: 0 },
    linkState: { r: 0, s: 0 },
    behavior: { streams: [], rules: [
      { name: 'read armed', on: 'read', characteristic: 'FFF0/FFF1', whenState: 'armed', set: { reads: { add: 100 } } },
      { name: 'read normal', on: 'read', characteristic: 'FFF0/FFF1', set: { reads: { add: 1 }, 'link.r': { add: 1 }, value: { add: 1 } },
        notify: [{ characteristic: 'FFF0/FFF2', value: { bytes: [{ u8: 'state.reads' }, { u8: 'state.hookHits' }, { u8: 'state.value' }] } }] },
      { name: 'arm write', characteristic: 'FFF0/FFF1', match: { type: 'hex', value: 'AA' }, nextState: 'armed', set: { armed: 1 } },
      { name: 'write bump', characteristic: 'FFF0/FFF1', match: { type: 'any' }, set: { writeHits: { add: 1 } } },
      { name: 'sub FFF1', on: 'subscribe', characteristic: 'FFF0/FFF1', set: { subs: { add: 10 } } },
      { name: 'sub FFF2', on: 'subscribe', characteristic: 'FFF0/FFF2', set: { subs: { add: 1 }, 'link.s': { add: 1 } } },
    ] },
  };
  const readEvents = [];
  const h = runtimeFor(profile, { hooks: { onRead(event) { readEvents.push({ value: event.state.value, reads: event.state.reads, cnt: event.linkState.r }); return { set: { hookHits: 5 } }; } } });
  const { runtime, clock, events, activities } = h;
  const a = runtime.connect({ deviceId: h.compiled.peripheral.deviceId, connectionId: 'a' });
  const b = runtime.connect({ deviceId: h.compiled.peripheral.deviceId, connectionId: 'b' });
  // Subscribe to FFF2 first so later read-rule notifications are queued to link a.
  runtime.commitSubscribe(runtime.prepareSubscribe(a, { serviceUuid: 'FFF0', characteristicUuid: 'FFF2', enabled: true }));
  assert.equal(runtime.stateSnapshot().subs, 1);
  assert.deepEqual(runtime.linkStateSnapshot(a), { r: 0, s: 1 });
  assert.deepEqual(runtime.linkStateSnapshot(b), { r: 0, s: 0 });
  const readF1 = (token) => runtime.read(token, { serviceUuid: 'FFF0', characteristicUuid: 'FFF1' }).value;

  // Read 1: returned value is computed before the read rules; hook effects (hookHits=5) are visible to the read rule.
  assert.equal(readF1(a), base64([1]));
  assert.deepEqual(readEvents.at(-1), { value: 1, reads: 0, cnt: 0 });
  assert.deepEqual(runtime.stateSnapshot(), { value: 2, reads: 1, subs: 1, hookHits: 5, armed: 0, writeHits: 0 });
  assert.deepEqual(runtime.linkStateSnapshot(a), { r: 1, s: 1 });
  assert.deepEqual(runtime.linkStateSnapshot(b), { r: 0, s: 0 });
  clock.advance(0);
  assert.deepEqual(events.map((event) => event.value), [base64([1, 5, 2])]);

  // Read 2 sees state written by read rule 1 (value 2) and updates it to 3 for the next read.
  assert.equal(readF1(a), base64([2]));
  assert.deepEqual(runtime.stateSnapshot(), { value: 3, reads: 2, subs: 1, hookHits: 5, armed: 0, writeHits: 0 });
  assert.deepEqual(runtime.linkStateSnapshot(a), { r: 2, s: 1 });
  clock.advance(0);
  assert.deepEqual(events.map((event) => event.value), [base64([1, 5, 2]), base64([2, 5, 3])]);

  // Writing does not trigger read rules; it can arm a whenState for the next read.
  runtime.commitWrite(runtime.prepareWrite(a, { serviceUuid: 'FFF0', characteristicUuid: 'FFF1', bytes: Buffer.from([0xaa]), withResponse: true }));
  assert.deepEqual(runtime.stateSnapshot(), { value: 3, reads: 2, subs: 1, hookHits: 5, armed: 1, writeHits: 0 });
  assert.equal(readF1(a), base64([3]));
  assert.equal(runtime.stateSnapshot().reads, 102);
  assert.equal(readF1(b), base64([3]));
  // behaviorState is per link: b is still in 'start', so it runs the normal read rule with its own linkState counter.
  assert.equal(runtime.stateSnapshot().reads, 103);
  assert.equal(runtime.stateSnapshot().value, 4);
  assert.equal(runtime.stateSnapshot().armed, 1);
  assert.deepEqual(runtime.linkStateSnapshot(b), { r: 1, s: 0 });
  assert.deepEqual(runtime.linkStateSnapshot(a), { r: 2, s: 1 });
  clock.advance(0);
  assert.equal(events.length, 2, 'the armed read rule produces no notification and b is not subscribed to FFF2');
  const hits = activities.filter((event) => event.action === 'behavior.hit');
  assert.deepEqual(hits.filter((event) => event.frame.trigger === 'read').map((event) => event.frame.rule), ['read normal', 'read normal', 'read armed', 'read normal']);
  assert.ok(hits.filter((event) => event.frame.trigger === 'read').every((event) => event.frame.characteristic === 'FFF0/FFF1'));

  // A write on FFF1 runs only write rules (arm write preempts write bump), never read rules.
  runtime.commitWrite(runtime.prepareWrite(a, { serviceUuid: 'FFF0', characteristicUuid: 'FFF1', bytes: Buffer.from([1]), withResponse: true }));
  assert.equal(runtime.stateSnapshot().writeHits, 1);

  // Reads of a characteristic without read rules still log behavior.miss and trigger nothing.
  const readsBefore = runtime.stateSnapshot().reads;
  assert.equal(runtime.read(a, { serviceUuid: 'FFF0', characteristicUuid: 'FFF3' }).value, base64([0]));
  assert.equal(runtime.stateSnapshot().reads, readsBefore);
  assert.ok(activities.some((event) => event.action === 'behavior.miss' && event.frame.trigger === 'read' && event.frame.characteristic === 'FFF0/FFF3'));

  // Subscribe rules fire only for enabled=true; unsubscribe still commits but never triggers.
  const subsBefore = runtime.stateSnapshot().subs;
  runtime.commitSubscribe(runtime.prepareSubscribe(a, { serviceUuid: 'FFF0', characteristicUuid: 'FFF1', enabled: true }));
  assert.equal(runtime.stateSnapshot().subs, subsBefore + 10);
  const subscribeHitsBefore = activities.filter((event) => event.action === 'behavior.hit' && event.frame.trigger === 'subscribe' && event.frame.rule === 'sub FFF1').length;
  assert.equal(subscribeHitsBefore, 1);
  runtime.commitSubscribe(runtime.prepareSubscribe(a, { serviceUuid: 'FFF0', characteristicUuid: 'FFF1', enabled: false }));
  assert.equal(runtime.stateSnapshot().subs, subsBefore + 10);
  assert.equal(activities.filter((event) => event.action === 'behavior.hit' && event.frame.trigger === 'subscribe' && event.frame.rule === 'sub FFF1').length, subscribeHitsBefore);
  assert.equal(activities.filter((event) => event.action === 'behavior.hit' && event.frame.trigger === 'subscribe' && event.frame.rule === 'sub FFF2').length, 1);
  clock.advance(0);
  assert.equal(events.length, 2);
});

test('connect and disconnect rules run synchronously, ignore recursive disconnect and cooperate with hooks', () => {
  const profile = {
    schemaVersion: 3, id: 'custom.p1-connect-disconnect', name: 'P1 Connect Disconnect', peripheral: { address: '02:00:00:00:00:ca', chunkSize: 64 },
    gatt: { services: [{ uuid: 'FFF0', characteristics: [
      { uuid: 'FFF1', properties: ['read', 'write', 'notify'], value: '00', read: { bytes: [{ u8: 'state.connects' }, { u8: 'state.disconnects' }, { u8: 'link.cnt' }, { u8: 'link.dv' }] } },
      { uuid: 'FFF2', properties: ['write'], value: '00' },
    ] }] },
    state: { phase: 'init', connects: 0, disconnects: 0, hookOrder: 'none', writes: 0 },
    linkState: { cnt: 0, dv: 0, hookSeen: 0 },
    behavior: { streams: [
      { id: 'manual-beat', characteristic: 'FFF0/FFF1', everyMs: 10, start: 'manual', value: { bytes: [{ u8: 'link.cnt' }] } },
    ], rules: [
      { name: 'connect rule', on: 'connect', set: { phase: 'connected', connects: { add: 1 }, 'link.cnt': { add: 5 } },
        notify: [{ characteristic: 'FFF0/FFF1', value: 'CC' }], startStreams: ['manual-beat'] },
      { name: 'disconnect rule', on: 'disconnect', set: { phase: 'disconnected', disconnects: { add: 1 }, 'link.dv': 9 },
        notify: [{ characteristic: 'FFF0/FFF1', value: 'DD' }], startStreams: ['manual-beat'], disconnect: true },
      { name: 'disconnect second', on: 'disconnect', set: { disconnects: { add: 100 } } },
      { name: 'write disconnect', characteristic: 'FFF0/FFF2', match: { type: 'hex', value: 'DD' }, set: { writes: { add: 1 } }, disconnect: true },
      { name: 'write tick', characteristic: 'FFF0/FFF2', match: { type: 'any' }, set: { writes: { add: 1 } } },
    ] },
  };
  const hookLog = [];
  const hooks = {
    onConnect(event) {
      hookLog.push(['connect', event.linkToken, event.state.phase, event.state.connects, event.linkState.cnt, event.linkState.hookSeen, event.state.hookOrder]);
      return { set: { hookOrder: 'after-connect', 'link.hookSeen': 1 } };
    },
    onDisconnect(event) {
      hookLog.push(['disconnect', event.linkToken, event.state.phase, event.state.disconnects, event.linkState.dv, event.linkState.hookSeen, event.state.hookOrder]);
      return { set: { hookOrder: 'after-disconnect' } };
    },
  };
  const h = runtimeFor(profile, { hooks });
  const { runtime, clock, events, activities } = h;
  const hits = (trigger) => activities.filter((event) => event.action === 'behavior.hit' && event.frame.trigger === trigger);
  const errors = () => activities.filter((event) => event.action === 'behavior.error');

  // Connect rule runs synchronously during connect(), before the onConnect hook timer fires.
  const a = runtime.connect({ deviceId: h.compiled.peripheral.deviceId, connectionId: 'a' });
  assert.equal(runtime.stateSnapshot().phase, 'connected');
  assert.equal(runtime.stateSnapshot().connects, 1);
  assert.equal(runtime.stateSnapshot().hookOrder, 'none');
  assert.deepEqual(runtime.linkStateSnapshot(a), { cnt: 5, dv: 0, hookSeen: 0 });
  assert.equal(hookLog.length, 0, 'onConnect hook waits for its 0 ms timer');
  assert.equal(hits('connect').length, 1);
  assert.equal(hits('connect')[0].frame.rule, 'connect rule');
  assert.equal(events.length, 0);
  // Subscribing to FFF1 lets the stream started by the connect rule deliver notifications.
  runtime.commitSubscribe(runtime.prepareSubscribe(a, { serviceUuid: 'FFF0', characteristicUuid: 'FFF1', enabled: true }));
  clock.advance(0);
  assert.deepEqual(hookLog[0], ['connect', a, 'connected', 1, 5, 0, 'none']);
  assert.equal(runtime.stateSnapshot().hookOrder, 'after-connect');
  assert.deepEqual(runtime.linkStateSnapshot(a), { cnt: 5, dv: 0, hookSeen: 1 });
  assert.deepEqual(events.map((event) => event.value), [base64([5])], 'connect-rule stream tick runs at time 0');
  clock.advance(10);
  assert.deepEqual(events.map((event) => event.value), [base64([5]), base64([5])]);

  // Disconnect rule runs before cleanup and before onDisconnect; its disconnect effect is ignored (no recursion).
  // onDisconnect is a notification-only legacy hook (its return value is not applied as effects).
  runtime.disconnect(a);
  assert.equal(runtime.stateSnapshot().phase, 'disconnected');
  assert.equal(runtime.stateSnapshot().disconnects, 1);
  assert.equal(runtime.stateSnapshot().hookOrder, 'after-connect');
  assert.deepEqual(hookLog[1], ['disconnect', a, 'disconnected', 1, 9, 1, 'after-connect']);
  assert.deepEqual(runtime.linkStateSnapshot(a), {});
  assert.equal(hits('disconnect').length, 1);
  assert.equal(hits('disconnect')[0].frame.rule, 'disconnect rule');
  assert.equal(errors().length, 0);
  // The disconnect rule's notify/startStreams effects do not leak after cleanup.
  const eventCount = events.length;
  clock.advance(100);
  assert.equal(events.length, eventCount);
  runtime.disconnect(a);
  assert.equal(hits('disconnect').length, 1, 'disconnecting an already-closed link does not trigger again');

  // Rule-triggered disconnect: the write rule schedules cleanup, which then runs the disconnect rules.
  const b = runtime.connect({ deviceId: h.compiled.peripheral.deviceId, connectionId: 'b' });
  assert.equal(runtime.stateSnapshot().connects, 2);
  clock.advance(0);
  assert.deepEqual(hookLog[2].slice(0, 7), ['connect', b, 'connected', 2, 5, 0, 'after-connect']);
  assert.equal(runtime.stateSnapshot().hookOrder, 'after-connect');
  assert.deepEqual(runtime.linkStateSnapshot(b), { cnt: 5, dv: 0, hookSeen: 1 });
  runtime.commitWrite(runtime.prepareWrite(b, { serviceUuid: 'FFF0', characteristicUuid: 'FFF2', bytes: Buffer.from([0xdd]), withResponse: true }));
  assert.equal(runtime.stateSnapshot().writes, 1);
  assert.equal(runtime.stateSnapshot().phase, 'connected', 'disconnect effect is applied on the next timer tick');
  assert.equal(runtime.linkStateSnapshot(b).cnt, 5);
  clock.advance(0);
  assert.equal(runtime.stateSnapshot().phase, 'disconnected');
  assert.equal(runtime.stateSnapshot().disconnects, 2);
  assert.deepEqual(hookLog[3], ['disconnect', b, 'disconnected', 2, 9, 1, 'after-connect']);
  assert.equal(runtime.stateSnapshot().hookOrder, 'after-connect');
  assert.deepEqual(runtime.linkStateSnapshot(b), {});
  assert.equal(hits('write').filter((event) => event.frame.rule === 'write disconnect').length, 1);
  assert.equal(hits('write').filter((event) => event.frame.rule === 'write tick').length, 0);
  assert.equal(hits('disconnect').length, 2);
  assert.equal(errors().length, 0);
  clock.advance(1000);
  assert.equal(hits('disconnect').length, 2);

  // close() cleans up remaining links through the same disconnect-trigger path.
  const c = runtime.connect({ deviceId: h.compiled.peripheral.deviceId, connectionId: 'c' });
  assert.equal(runtime.stateSnapshot().connects, 3);
  runtime.close();
  assert.equal(runtime.stateSnapshot().disconnects, 3);
  assert.equal(runtime.stateSnapshot().phase, 'disconnected');
  assert.deepEqual(hookLog[4], ['disconnect', c, 'disconnected', 3, 9, 0, 'after-connect']);
  assert.equal(runtime.stateSnapshot().hookOrder, 'after-connect');
  assert.deepEqual(runtime.linkStateSnapshot(c), {});
  assert.equal(hits('disconnect').length, 3);
  assert.equal(errors().length, 0);
});

test('new value syntax uses scheduler now, deterministic random, if/bits/signed/float and $relative inside rules', () => {
  const profile = {
    schemaVersion: 3, id: 'custom.p1-values-runtime', name: 'P1 Values Runtime', peripheral: { address: '02:00:00:00:00:cc', chunkSize: 64 },
    gatt: { services: [{ uuid: 'FFF0', characteristics: [
      { uuid: 'FFF1', properties: ['write', 'notify'], value: '00' },
      { uuid: 'FFF2', properties: ['read'], value: '00', read: { bytes: [
        { i16le: 'state.signed' }, { f32le: 'state.floatValue' }, { u16le: 'state.tick' }, { u8: 'state.roll' },
        { u8: 'state.meets' }, { u8: 'state.bitsValue' }, { u8: 'state.counter' }, { u8: 'link.lastBits' },
      ] } },
      { uuid: 'FFF3', properties: ['notify'], value: '00' },
    ] }] },
    state: { signed: 0, floatValue: 0, tick: 0, roll: 0, meets: 0, bitsValue: 0, counter: 0, raw: 0x1234, level: 5 },
    linkState: { n: 2, lastBits: 0 },
    options: { randomSeed: 99 },
    behavior: { streams: [], rules: [
      { name: 'lower n', characteristic: 'FFF0/FFF1', match: { type: 'text', value: 'else' }, set: { 'link.n': 1 } },
      { name: 'bad bits source', characteristic: 'FFF0/FFF1', match: { type: 'text', value: 'boom' },
        set: { bad: { bits: 'state.missing', width: 4 }, counter: 99 } },
      { name: 'values rule', characteristic: 'FFF0/FFF1', match: { type: 'any' },
        set: {
          signed: { i16le: 'payload', offset: 1 },
          floatValue: { f32le: 'payload', offset: 3 },
          tick: { now: true, offset: 10, mod: 100 },
          roll: { random: { min: 10, max: 20 } },
          meets: { if: { link: 'n', gte: 2 }, then: 1, else: 0 },
          bitsValue: { bits: 'state.raw', bitOffset: 4, width: 4 },
          counter: { $relative: { add: 3, mod: 7 } },
          'link.lastBits': { bits: 'payload', offset: 1, width: 4 },
          'link.parity': { if: { state: 'raw', equals: 0x1234 }, then: 'even', else: 'odd' },
        },
        notify: [{ characteristic: 'FFF0/FFF3', value: { bytes: [
          { u8: 'state.counter' }, { u8: 'state.meets' }, { u8: 'state.tick' }, { u8: 'state.roll' },
          { u8: 'state.bitsValue' }, { u8: 'link.lastBits' }, { i16le: 'state.signed' }, { u16le: 'state.signed' },
        ] } }] },
    ] },
  };
  const compiled = compileDevice(profile);
  const clock = createManualClock(1000);
  const h = runtimeFor(compiled, { clock });
  const { runtime, activities, events } = h;
  const a = runtime.connect({ deviceId: compiled.peripheral.deviceId });
  runtime.commitSubscribe(runtime.prepareSubscribe(a, { serviceUuid: 'FFF0', characteristicUuid: 'FFF3', enabled: true }));
  const payload = Buffer.from([0x01, 0x34, 0x12, 0x00, 0x00, 0x80, 0x3f]);
  const write = (bytes) => runtime.commitWrite(runtime.prepareWrite(a, { serviceUuid: 'FFF0', characteristicUuid: 'FFF1', bytes: Buffer.from(bytes), withResponse: true }));

  write(payload);
  clock.advance(0);
  let state = runtime.stateSnapshot();
  assert.equal(state.signed, 0x1234);
  assert.equal(state.floatValue, 1);
  assert.equal(state.tick, 10, '(1000 + 10) mod 100');
  assert.ok(Number.isInteger(state.roll) && state.roll >= 10 && state.roll <= 20);
  assert.equal(state.meets, 1, 'if link.n >= 2 from the linkState source');
  assert.equal(state.bitsValue, 3, '(0x1234 >> 4) & 0xF');
  assert.equal(state.counter, 3, '$relative add 3 mod 7');
  assert.deepEqual(runtime.linkStateSnapshot(a), { n: 2, lastBits: 4, parity: 'even' });
  const expectedRead = Buffer.from([0x34, 0x12, 0, 0, 0x80, 0x3f, 10, 0, state.roll, 1, 3, 3, 4]);
  assert.equal(runtime.read(a, { serviceUuid: 'FFF0', characteristicUuid: 'FFF2' }).value, base64(expectedRead), 'read spec decodes signed/float/new sources');
  assert.deepEqual(events.map((event) => event.value), [base64(Buffer.from([3, 1, 10, state.roll, 3, 4, 0x34, 0x12, 0x34, 0x12]))]);
  const firstRoll = state.roll;

  // Clock advances drive now; random advances deterministically; counter wraps modulo 7; if takes the else branch after link.n changes.
  events.length = 0;
  clock.advance(7);
  write(payload);
  clock.advance(0);
  state = runtime.stateSnapshot();
  assert.equal(state.tick, 17, '(1007 + 10) mod 100');
  assert.equal(state.counter, 6);
  assert.equal(state.meets, 1);
  assert.ok(state.roll >= 10 && state.roll <= 20);
  assert.equal(runtime.linkStateSnapshot(a).lastBits, 4);
  assert.deepEqual(events.map((event) => event.value), [base64(Buffer.from([6, 1, 17, state.roll, 3, 4, 0x34, 0x12, 0x34, 0x12]))]);
  const secondRoll = state.roll;
  assert.notEqual(firstRoll, secondRoll, 'successive random draws differ');

  write(Buffer.from('else'));
  assert.equal(runtime.linkStateSnapshot(a).n, 1);
  clock.advance(100);
  write(payload);
  state = runtime.stateSnapshot();
  assert.equal(state.meets, 0, 'if link.n >= 2 is false after link.n became 1');
  assert.equal(state.counter, 2, '(6 + 3) mod 7');
  assert.equal(state.tick, 17, '(1107 + 10) mod 100');
  assert.equal(runtime.linkStateSnapshot(a).parity, 'even');
  assert.equal(runtime.read(a, { serviceUuid: 'FFF0', characteristicUuid: 'FFF2' }).value,
    base64(Buffer.from([0x34, 0x12, 0, 0, 0x80, 0x3f, 17, 0, state.roll, 0, 3, 2, 4])));

  // Evaluation errors are not swallowed: the failing rule logs behavior.error and leaves state untouched.
  const before = runtime.stateSnapshot();
  const linkBefore = runtime.linkStateSnapshot(a);
  write(Buffer.from('boom'));
  assert.deepEqual(runtime.stateSnapshot(), before);
  assert.deepEqual(runtime.linkStateSnapshot(a), linkBefore);
  const error = activities.filter((event) => event.action === 'behavior.error').at(-1);
  assert.equal(error.frame.rule, 'bad bits source');
  assert.equal(error.frame.trigger, 'write');
  assert.match(error.frame.reason, /规则「bad bits source」/);
  assert.match(error.frame.reason, /状态缺少字段 missing/);
  assert.equal(Object.hasOwn(runtime.stateSnapshot(), 'bad'), false);
});

test('stream now follows the manual clock and random values are reproducible per runtime seed', () => {
  const streamProfile = {
    schemaVersion: 3, id: 'custom.p1-now-stream', name: 'P1 Now Stream', peripheral: { address: '02:00:00:00:00:cd', chunkSize: 64 },
    gatt: { services: [{ uuid: 'FFF0', characteristics: [
      { uuid: 'FFF1', properties: ['read', 'notify'], value: '00', read: { bytes: [{ u16le: 'state.t' }] } },
    ] }] },
    state: { t: 0 },
    behavior: { streams: [
      { id: 'clock-stream', characteristic: 'FFF0/FFF1', everyMs: 10, start: 'subscribe', set: { t: { now: true, mod: 1000 } }, value: { bytes: [{ u16le: 'state.t' }] } },
    ], rules: [] },
  };
  const compiled = compileDevice(streamProfile);
  const clock = createManualClock(1000);
  const h = runtimeFor(compiled, { clock });
  const t = h.runtime.connect({ deviceId: compiled.peripheral.deviceId });
  h.runtime.commitSubscribe(h.runtime.prepareSubscribe(t, { serviceUuid: 'FFF0', characteristicUuid: 'FFF1', enabled: true }));
  h.clock.advance(0);
  assert.equal(h.runtime.read(t, { serviceUuid: 'FFF0', characteristicUuid: 'FFF1' }).value, base64([0, 0]));
  h.clock.advance(10);
  assert.equal(h.runtime.read(t, { serviceUuid: 'FFF0', characteristicUuid: 'FFF1' }).value, base64([10, 0]));
  h.clock.advance(25);
  // Clock 1010 -> 1035 fires the 1020 and 1030 ticks only; the 1040 tick is still pending.
  assert.equal(h.runtime.read(t, { serviceUuid: 'FFF0', characteristicUuid: 'FFF1' }).value, base64([30, 0]));
  assert.deepEqual(h.events.map((event) => event.value), [base64([0, 0]), base64([10, 0]), base64([20, 0]), base64([30, 0])]);

  const randomProfile = {
    schemaVersion: 3, id: 'custom.p1-random', name: 'P1 Random', peripheral: { address: '02:00:00:00:00:ce' },
    gatt: { services: [{ uuid: 'FFF0', characteristics: [
      { uuid: 'FFF1', properties: ['read', 'write'], value: '00', read: { bytes: [{ u8: 'state.roll' }] } },
    ] }] },
    state: { roll: 0, count: 0 },
    options: { randomSeed: 11 },
    behavior: { streams: [], rules: [
      { name: 'roll', characteristic: 'FFF0/FFF1', match: { type: 'any' }, set: { roll: { random: { min: 0, max: 255 } }, count: { add: 1 } } },
    ] },
  };
  const rollSequence = (profile, hostOptions, count = 6) => {
    const runtime = runtimeFor(profile, hostOptions).runtime;
    const token = runtime.connect({ deviceId: compileDevice(profile).peripheral.deviceId });
    const values = [];
    for (let i = 0; i < count; i += 1) {
      runtime.commitWrite(runtime.prepareWrite(token, { serviceUuid: 'FFF0', characteristicUuid: 'FFF1', bytes: Buffer.from([i]), withResponse: true }));
      values.push(Buffer.from(runtime.read(token, { serviceUuid: 'FFF0', characteristicUuid: 'FFF1' }).value, 'base64')[0]);
    }
    return values;
  };
  const profileSeed = rollSequence(randomProfile, undefined);
  assert.equal(profileSeed.length, 6);
  assert.deepEqual(rollSequence(randomProfile, undefined), profileSeed, 'same profile seed and runtime seed reproduce the sequence');
  assert.deepEqual(rollSequence(randomProfile, { randomSeed: 123 }), rollSequence(randomProfile, { randomSeed: 123 }), 'hostOptions.randomSeed overrides and reproduces');
  assert.deepEqual(rollSequence(randomProfile, { randomSeed: 'abc' }), rollSequence(randomProfile, { randomSeed: 'abc' }), 'string seeds are accepted and reproducible');
  const host123 = rollSequence(randomProfile, { randomSeed: 123 });
  assert.notDeepEqual(host123, profileSeed, 'host seed takes precedence over options.randomSeed');
  assert.notDeepEqual(rollSequence(randomProfile, { randomSeed: 124 }), host123, 'different seeds produce different sequences');
  assert.notDeepEqual(rollSequence(randomProfile, { randomSeed: 'abcd' }), rollSequence(randomProfile, { randomSeed: 'abc' }), 'string seeds distinguish values');
  const otherProfileSeed = rollSequence({ ...randomProfile, options: { randomSeed: 12 } }, undefined);
  assert.notDeepEqual(otherProfileSeed, profileSeed, 'different profile options.randomSeed values differ');
  const noSeedProfile = { ...randomProfile, options: undefined };
  assert.deepEqual(rollSequence(noSeedProfile, {}), rollSequence(noSeedProfile, {}), 'default seed is fixed');
  // Invalid seeds are rejected loudly at runtime creation.
  assert.throws(() => runtimeFor(randomProfile, { randomSeed: {} }), /randomSeed 必须为数字或字符串/);
});

test('matchesScan supports legacy serviceUuids arrays and AND-combined object filters', () => {
  const profile = {
    schemaVersion: 3, id: 'custom.p1-scan', name: 'P1 Scan', peripheral: {
      address: '02:00:00:00:00:cf', name: 'Alpha-Sensor-7', manufacturerData: 'AB CD 01 02',
      serviceData: [{ uuid: '180F', hex: '56' }, { uuid: 'FFF0', hex: '01 02' }],
    },
    gatt: { services: [
      { uuid: 'FFF0', characteristics: [{ uuid: 'FFF1', properties: ['read'], value: '00' }] },
      { uuid: '180F', characteristics: [{ uuid: '2A19', properties: ['read'], value: '56' }] },
    ] },
  };
  const { runtime } = runtimeFor(profile);

  // Legacy call shape: array of service UUID filters (any-of, empty = no filter).
  assert.equal(runtime.matchesScan(), true);
  assert.equal(runtime.matchesScan(null), true);
  assert.equal(runtime.matchesScan([]), true);
  assert.equal(runtime.matchesScan(['FFF0']), true);
  assert.equal(runtime.matchesScan(['180F']), true);
  assert.equal(runtime.matchesScan(['1234', 'FFF0']), true);
  assert.equal(runtime.matchesScan(['1234']), false);
  assert.equal(runtime.matchesScan(['FFFF']), false);
  assert.equal(runtime.matchesScan(['not-a-uuid']), false);

  // Object filters; missing/empty fields do not filter, all present fields are ANDed.
  assert.equal(runtime.matchesScan({}), true);
  assert.equal(runtime.matchesScan({ serviceUuids: [] }), true);
  assert.equal(runtime.matchesScan({ serviceUuids: ['180F'] }), true);
  assert.equal(runtime.matchesScan({ serviceUuids: ['1234', 'FFF0'] }), true);
  assert.equal(runtime.matchesScan({ serviceUuids: ['1234'] }), false);

  assert.equal(runtime.matchesScan({ namePrefix: 'Alpha' }), true);
  assert.equal(runtime.matchesScan({ namePrefix: 'Alpha-Sensor-7' }), true);
  assert.equal(runtime.matchesScan({ namePrefix: 'alpha' }), false);
  assert.equal(runtime.matchesScan({ namePrefix: 'Alpha-Sensor-8' }), false);

  assert.equal(runtime.matchesScan({ manufacturerData: 'AB' }), true);
  assert.equal(runtime.matchesScan({ manufacturerData: 'ABCD' }), true);
  assert.equal(runtime.matchesScan({ manufacturerData: 'ABCD0102' }), true);
  assert.equal(runtime.matchesScan({ manufacturerData: 'ab cd 01 02' }), true, 'case and spaces are normalized');
  assert.equal(runtime.matchesScan({ manufacturerData: 'ABCD010203' }), false);
  assert.equal(runtime.matchesScan({ manufacturerData: 'AC' }), false);
  assert.equal(runtime.matchesScan({ manufacturerData: 'CD' }), false);
  assert.equal(runtime.matchesScan({ manufacturerData: 'AB CD 00' }), false);

  assert.equal(runtime.matchesScan({ serviceData: [{ uuid: '180F', hex: '56' }] }), true);
  assert.equal(runtime.matchesScan({ serviceData: [{ uuid: '180F', hex: '57' }] }), false);
  assert.equal(runtime.matchesScan({ serviceData: [{ uuid: 'FFF0', hex: '0102' }] }), true);
  assert.equal(runtime.matchesScan({ serviceData: [{ uuid: 'FFF0', hex: '01 02' }] }), true);
  assert.equal(runtime.matchesScan({ serviceData: [{ uuid: '180F', hex: '56' }, { uuid: 'FFF0', hex: '0102' }] }), true);
  assert.equal(runtime.matchesScan({ serviceData: [{ uuid: '180F', hex: '56' }, { uuid: 'FFF0', hex: '0103' }] }), false);
  assert.equal(runtime.matchesScan({ serviceData: [{ uuid: '180E', hex: '56' }] }), false);
  assert.equal(runtime.matchesScan({ serviceData: [] }), true);

  const all = { serviceUuids: ['180F'], namePrefix: 'Alpha', manufacturerData: 'ABCD', serviceData: [{ uuid: 'FFF0', hex: '0102' }] };
  assert.equal(runtime.matchesScan(all), true);
  assert.equal(runtime.matchesScan({ ...all, namePrefix: 'Beta' }), false);
  assert.equal(runtime.matchesScan({ ...all, serviceUuids: ['1234'] }), false);
  assert.equal(runtime.matchesScan({ ...all, manufacturerData: 'FFFF' }), false);
  assert.equal(runtime.matchesScan({ ...all, serviceData: [{ uuid: 'FFF0', hex: 'FFFF' }] }), false);

  // Generic SDK fixture with the server-normalized filter shape (full lower-case UUIDs + upper-case HEX).
  const fixture = compileDevice(genericSdkProfile);
  const fr = runtimeFor(fixture).runtime;
  const full = (short) => u16(short);
  assert.equal(fr.matchesScan({ serviceUuids: [full('180D')], namePrefix: 'BLE2WiFi', manufacturerData: '3412A1',
    serviceData: [{ uuid: full('180F'), hex: '56' }, { uuid: full('FFF0'), hex: '01' }] }), true);
  assert.equal(fr.matchesScan({ serviceUuids: [full('1234'), full('5678')] }), false);
  assert.equal(fr.matchesScan({ namePrefix: 'BLE2WiFi Generic' }), true);
  assert.equal(fr.matchesScan({ namePrefix: 'BLE2WiFi Generic SDK ' }), false);
  assert.equal(fr.matchesScan({ manufacturerData: '3412A1B2' }), true);
  assert.equal(fr.matchesScan({ manufacturerData: '3412A1B3' }), false);
  assert.equal(fr.matchesScan({ serviceData: [{ uuid: full('180F'), hex: '56' }] }), true);
  assert.equal(fr.matchesScan({ serviceData: [{ uuid: full('180F'), hex: '55' }] }), false);

  // Profiles without advertising extras never match manufacturerData/serviceData filters.
  const plain = runtimeFor({ schemaVersion: 3, id: 'custom.p1-scan-plain', name: 'Plain',
    peripheral: { address: '02:00:00:00:00:d0', name: 'Plain' },
    gatt: { services: [{ uuid: 'FFF0', characteristics: [{ uuid: 'FFF1', properties: ['read'], value: '00' }] }] } }).runtime;
  assert.equal(plain.matchesScan({ serviceUuids: ['FFF0'] }), true);
  assert.equal(plain.matchesScan({ namePrefix: 'Plain' }), true);
  assert.equal(plain.matchesScan({ manufacturerData: 'AB' }), false);
  assert.equal(plain.matchesScan({ serviceData: [{ uuid: '180F', hex: '56' }] }), false);
});

test('hook nested set patches are dry-run on clones so conflicts are atomic and never leak notifications or values', () => {
  const profile = {
    schemaVersion: 3, id: 'custom.p1-hook-atomic', name: 'P1 Hook Atomic', peripheral: { address: '02:00:00:00:00:d2', chunkSize: 64 },
    gatt: { services: [{ uuid: 'FFF0', characteristics: [
      { uuid: 'FFF1', properties: ['read', 'write', 'notify'], value: '00', read: { bytes: [{ u8: 'state.value' }] },
        descriptors: [{ uuid: '2901', value: '41', readable: true, writable: true }] },
      { uuid: 'FFF2', properties: ['notify'], value: '00' },
    ] }] },
    state: { keep: 1, a: 5, obj: { keep: 0 }, value: 42 },
    linkState: { keepL: 1, la: 5, nested: { x: 1 } },
    behavior: { streams: [], rules: [] },
  };
  let writeMode = 'nested';
  let readMode = 'nested';
  let descriptorReadMode = 'nested';
  let descriptorWriteMode = 'nested';
  const hooks = {
    onWrite() {
      if (writeMode === 'conflictState') return { set: { keep: 2, 'a.b': 3 }, notify: [{ characteristic: 'FFF0/FFF2', value: Buffer.from([0xee]) }] };
      if (writeMode === 'conflictLink') return { set: { 'link.keepL': 2, 'link.la.b': 3 } };
      if (writeMode === 'nested') return { set: { 'obj.keep': 9, 'obj.deep.y': 7, 'link.nested.z': 8 } };
      return undefined;
    },
    onRead() {
      if (readMode === 'conflictState') return { set: { keep: 20, 'a.b': 30 } };
      if (readMode === 'conflictLink') return { set: { 'link.keepL': 20, 'link.la.b': 30 } };
      if (readMode === 'nested') return { value: Buffer.from([0x55]), set: { 'obj.fromRead': 1, 'link.fromRead': 2 } };
      return undefined;
    },
    onDescriptorRead() {
      if (descriptorReadMode === 'conflictState') return { value: Buffer.from([0x77]), set: { keep: 2, 'a.b': 3 }, notify: [{ characteristic: 'FFF0/FFF2', value: Buffer.from([0xef]) }] };
      if (descriptorReadMode === 'conflictLink') return { value: Buffer.from([0x77]), set: { 'link.keepL': 2, 'link.la.b': 3 } };
      if (descriptorReadMode === 'nested') return { value: Buffer.from([0x66]), set: { 'obj.fromDesc': 3, 'link.fromDesc': 4 } };
      return undefined;
    },
    onDescriptorWrite() {
      if (descriptorWriteMode === 'conflictState') return { set: { keep: 2, 'a.b': 3 }, notify: [{ characteristic: 'FFF0/FFF2', value: Buffer.from([0xed]) }] };
      if (descriptorWriteMode === 'nested') return { set: { 'obj.fromWriteDesc': 5, 'link.fromWriteDesc': 6 } };
      return undefined;
    },
  };
  const h = runtimeFor(profile, { hooks });
  const { runtime, clock, events, activities } = h;
  const a = runtime.connect({ deviceId: h.compiled.peripheral.deviceId });
  runtime.commitSubscribe(runtime.prepareSubscribe(a, { serviceUuid: 'FFF0', characteristicUuid: 'FFF2', enabled: true }));
  const readF1 = () => runtime.read(a, { serviceUuid: 'FFF0', characteristicUuid: 'FFF1' }).value;
  const writeF1 = () => runtime.commitWrite(runtime.prepareWrite(a, { serviceUuid: 'FFF0', characteristicUuid: 'FFF1', bytes: Buffer.from([1]), withResponse: true }));
  const fields = { serviceUuid: 'FFF0', characteristicUuid: 'FFF1', descriptorUuid: '2901' };
  const lastError = () => activities.filter((event) => event.action === 'behavior.error').at(-1);
  const errorCount = () => activities.filter((event) => event.action === 'behavior.error').length;
  const baseState = { keep: 1, a: 5, obj: { keep: 0 }, value: 42 };
  const baseLink = { keepL: 1, la: 5, nested: { x: 1 } };

  // onWrite conflict: the earlier key (keep:2) must not be written before the conflicting 'a.b' path throws.
  writeMode = 'conflictState';
  writeF1();
  clock.advance(0);
  assert.equal(errorCount(), 1);
  assert.equal(lastError().frame.hook, 'onWrite');
  assert.match(lastError().frame.reason, /hook set 路径不可写/);
  assert.match(lastError().frame.reason, /不是普通对象/);
  assert.deepEqual(runtime.stateSnapshot(), baseState);
  assert.deepEqual(runtime.linkStateSnapshot(a), baseLink);
  assert.equal(events.length, 0, 'notify in the rejected effects object is never queued');
  assert.equal(activities.some((event) => event.action === 'state.change'), false);

  // onWrite linkState conflict: earlier 'link.keepL' must not be written before 'link.la.b' throws.
  writeMode = 'conflictLink';
  writeF1();
  clock.advance(0);
  assert.equal(errorCount(), 2);
  assert.equal(lastError().frame.hook, 'onWrite');
  assert.match(lastError().frame.reason, /hook set 路径不可写/);
  assert.deepEqual(runtime.stateSnapshot(), baseState);
  assert.deepEqual(runtime.linkStateSnapshot(a), baseLink);
  assert.equal(events.length, 0);

  // Normal nested set across state and linkState still succeeds.
  writeMode = 'nested';
  writeF1();
  assert.equal(errorCount(), 2);
  assert.deepEqual(runtime.stateSnapshot(), { keep: 1, a: 5, obj: { keep: 9, deep: { y: 7 } }, value: 42 });
  assert.deepEqual(runtime.linkStateSnapshot(a), { keepL: 1, la: 5, nested: { x: 1, z: 8 } });
  assert.deepEqual(activities.filter((event) => event.action === 'state.change').at(-1).frame.keys, ['obj.keep', 'obj.deep.y', 'link.nested.z']);

  // onRead conflict: prepare fails before setCurrent/value override; declarative read is returned.
  const stateAfterWrite = runtime.stateSnapshot();
  const linkAfterWrite = runtime.linkStateSnapshot(a);
  readMode = 'conflictState';
  assert.equal(readF1(), base64([42]));
  assert.equal(errorCount(), 3);
  assert.equal(lastError().frame.hook, 'onRead');
  assert.match(lastError().frame.reason, /hook set 路径不可写/);
  assert.deepEqual(runtime.stateSnapshot(), stateAfterWrite);
  assert.deepEqual(runtime.linkStateSnapshot(a), linkAfterWrite);
  readMode = 'conflictLink';
  assert.equal(readF1(), base64([42]));
  assert.equal(errorCount(), 4);
  assert.equal(lastError().frame.hook, 'onRead');
  assert.deepEqual(runtime.stateSnapshot(), stateAfterWrite);
  assert.deepEqual(runtime.linkStateSnapshot(a), linkAfterWrite);

  // onRead normal nested set + value override.
  readMode = 'nested';
  assert.equal(readF1(), base64([0x55]));
  assert.equal(errorCount(), 4);
  assert.equal(runtime.stateSnapshot().obj.fromRead, 1);
  assert.equal(runtime.linkStateSnapshot(a).fromRead, 2);

  // onDescriptorRead conflict: no descriptor value override, no descriptor cache write, no notification, declarative fallback.
  events.length = 0;
  const stateBeforeDesc = runtime.stateSnapshot();
  const linkBeforeDesc = runtime.linkStateSnapshot(a);
  descriptorReadMode = 'conflictState';
  assert.equal(runtime.readDescriptor(a, fields).value, base64([0x41]));
  assert.equal(errorCount(), 5);
  assert.equal(lastError().frame.hook, 'onDescriptorRead');
  assert.match(lastError().frame.reason, /hook set 路径不可写/);
  assert.deepEqual(runtime.stateSnapshot(), stateBeforeDesc);
  assert.deepEqual(runtime.linkStateSnapshot(a), linkBeforeDesc);
  clock.advance(0);
  assert.equal(events.length, 0, 'descriptor-read conflict never queues its notify');
  descriptorReadMode = 'conflictLink';
  assert.equal(runtime.readDescriptor(a, fields).value, base64([0x41]));
  assert.equal(errorCount(), 6);
  assert.equal(lastError().frame.hook, 'onDescriptorRead');
  assert.deepEqual(runtime.stateSnapshot(), stateBeforeDesc);
  assert.deepEqual(runtime.linkStateSnapshot(a), linkBeforeDesc);
  // Normal nested descriptor read hook: override + nested sets succeed and the override is cached.
  descriptorReadMode = 'nested';
  assert.equal(runtime.readDescriptor(a, fields).value, base64([0x66]));
  assert.equal(errorCount(), 6);
  assert.equal(runtime.stateSnapshot().obj.fromDesc, 3);
  assert.equal(runtime.linkStateSnapshot(a).fromDesc, 4);
  descriptorReadMode = 'fallback';
  assert.equal(runtime.readDescriptor(a, fields).value, base64([0x66]), 'successful read override is cached like onRead');

  // onDescriptorWrite shares the same prepared-effects validation: conflicting patch is rejected atomically,
  // the written descriptor value itself is stored, and notifications from the bad effects object never fire.
  const stateBeforeDescWrite = runtime.stateSnapshot();
  const linkBeforeDescWrite = runtime.linkStateSnapshot(a);
  descriptorWriteMode = 'conflictState';
  runtime.writeDescriptor(a, { ...fields, value: base64('Z') });
  assert.equal(errorCount(), 7);
  assert.equal(lastError().frame.hook, 'onDescriptorWrite');
  assert.match(lastError().frame.reason, /hook set 路径不可写/);
  assert.deepEqual(runtime.stateSnapshot(), stateBeforeDescWrite);
  assert.deepEqual(runtime.linkStateSnapshot(a), linkBeforeDescWrite);
  clock.advance(0);
  assert.equal(events.length, 0);
  descriptorReadMode = 'fallback';
  assert.equal(runtime.readDescriptor(a, fields).value, base64('Z'), 'descriptor write value is stored even when its hook effects fail');
  // Normal nested descriptor write hook succeeds.
  descriptorWriteMode = 'nested';
  runtime.writeDescriptor(a, { ...fields, value: base64('Y') });
  assert.equal(errorCount(), 7);
  assert.equal(runtime.stateSnapshot().obj.fromWriteDesc, 5);
  assert.equal(runtime.linkStateSnapshot(a).fromWriteDesc, 6);
  assert.deepEqual(activities.filter((event) => event.action === 'state.change').at(-1).frame.keys, ['obj.fromWriteDesc', 'link.fromWriteDesc']);
});

test('checkWrite validation order, first-match fail semantics and prepareWrite priorities hold across the server pipeline', () => {
  const profile = {
    schemaVersion: 3, id: 'custom.p1-check-order', name: 'P1 Check Order', peripheral: { address: '02:00:00:00:00:d3' },
    options: { mtu: 23, maxWriteLength: 40, pairing: 'required' },
    gatt: { services: [{ uuid: 'FFF0', characteristics: [
      { uuid: 'FFF1', properties: ['write'], value: '00' },
      { uuid: 'FFF2', properties: ['read'], value: '00' },
    ] }] },
    state: { hits: 0 },
    behavior: { streams: [], rules: [
      { name: 'reject BAD', characteristic: 'FFF0/FFF1', match: { type: 'text', value: 'BAD' }, fail: { status: 0x05, message: 'Rejected BAD' } },
      { name: 'catch-all', characteristic: 'FFF0/FFF1', match: { type: 'any' }, set: { hits: { add: 1 } } },
      { name: 'shadowed reject CC', characteristic: 'FFF0/FFF1', match: { type: 'text', value: 'CC' }, fail: { status: 0x03, message: 'Shadowed CC' } },
    ] },
  };
  // Mirrors simulator/server.mjs generic write branch: checkWrite -> validValue -> prepareWrite -> commitWrite.
  const validValue = (encoded, maxBytes) => {
    if (typeof encoded !== 'string' || encoded.length > Math.ceil(maxBytes / 3) * 4) return false;
    const value = Buffer.from(encoded, 'base64');
    return value.length <= maxBytes && value.toString('base64') === encoded;
  };
  const serverWrite = (runtime, token, request) => {
    try { runtime.checkWrite(token, request); }
    catch (error) { return { phase: 'checkWrite', error: error.message, gattStatus: error.gattStatus }; }
    const wireLimit = Math.max(512, runtime.writeLimit ?? 512);
    if (!validValue(request.value, wireLimit)) return { phase: 'validValue', error: 'Invalid value', gattStatus: 0x0d };
    try {
      const transaction = runtime.prepareWrite(token, {
        serviceUuid: request.serviceUuid, characteristicUuid: request.characteristicUuid,
        bytes: Buffer.from(request.value, 'base64'), withResponse: request.withResponse,
        offset: request.offset ?? 0, final: request.final ?? true,
      });
      runtime.commitWrite(transaction);
      return { phase: 'ok' };
    } catch (error) { return { phase: 'prepareWrite', error: error.message, gattStatus: error.gattStatus }; }
  };
  const b64 = (text) => base64(Buffer.from(text));
  const req = (value, extra = {}) => ({ serviceUuid: 'FFF0', characteristicUuid: 'FFF1', withResponse: true, value, ...extra });

  const h = runtimeFor(profile);
  const { runtime, activities } = h;
  const token = runtime.connect({ deviceId: h.compiled.peripheral.deviceId });
  const failEvents = () => activities.filter((event) => event.action === 'behavior.fail');

  // 1) checkWrite runs before the server's validValue. Malformed base64 makes checkWrite step aside,
  //    so 'Invalid value' (0x0D) wins over unpaired/unknown-characteristic/write-type errors.
  assert.deepEqual(serverWrite(runtime, token, req('%%%', { characteristicUuid: 'FFFF' })), { phase: 'validValue', error: 'Invalid value', gattStatus: 0x0d });
  assert.deepEqual(serverWrite(runtime, token, req('%%%', { withResponse: false })), { phase: 'validValue', error: 'Invalid value', gattStatus: 0x0d });

  // 2) With decodable base64, checkWrite orders: paired (0x05) -> characteristic (0x0A) -> write type (0x03) ...
  assert.deepEqual(serverWrite(runtime, token, req(b64([1]), { characteristicUuid: 'FFFF' })), { phase: 'checkWrite', error: 'Link is not paired', gattStatus: 0x05 });
  runtime.pair(token);
  assert.deepEqual(serverWrite(runtime, token, req(b64([1]), { characteristicUuid: 'FFFF' })), { phase: 'checkWrite', error: 'Unknown characteristic', gattStatus: 0x0a });
  // Unknown characteristic wins over wrong write type and over oversized payloads.
  assert.deepEqual(serverWrite(runtime, token, req(base64(Buffer.alloc(21, 1)), { characteristicUuid: 'FFFF', withResponse: false })), { phase: 'checkWrite', error: 'Unknown characteristic', gattStatus: 0x0a });
  // Write type wins over size and over any fail rule.
  assert.deepEqual(serverWrite(runtime, token, req(base64(Buffer.alloc(21, 1)), { characteristicUuid: 'FFF2' })), { phase: 'checkWrite', error: 'Unsupported write type', gattStatus: 0x03 });

  // 3) Offset/final validity is reported by prepareWrite (checkWrite defers so 0x07/0x0D stay authoritative).
  assert.deepEqual(serverWrite(runtime, token, req(b64('BAD'), { offset: -1 })), { phase: 'prepareWrite', error: 'Invalid offset', gattStatus: 0x07 });
  assert.deepEqual(serverWrite(runtime, token, req(b64('BAD'), { final: 'yes' })), { phase: 'prepareWrite', error: 'Invalid final', gattStatus: 0x0d });
  assert.deepEqual(serverWrite(runtime, token, req(b64('BAD'), { offset: 3 })), { phase: 'prepareWrite', error: 'Invalid offset', gattStatus: 0x07 });
  assert.equal(failEvents().length, 0);

  // 4) Size and total limits also win over fail rules (0x0D from prepareWrite).
  assert.deepEqual(serverWrite(runtime, token, req(base64(Buffer.alloc(21, 1)))), { phase: 'prepareWrite', error: 'Value exceeds MTU payload (20 bytes)', gattStatus: 0x0d });
  assert.equal(failEvents().length, 0);

  // 5) A valid single block reaches the first matching rule: fail rejects at checkWrite, before the acknowledgement.
  assert.deepEqual(serverWrite(runtime, token, req(b64('BAD'))), { phase: 'checkWrite', error: 'Rejected BAD', gattStatus: 0x05 });
  assert.equal(failEvents().length, 1);
  assert.equal(failEvents()[0].frame.rule, 'reject BAD');

  // 6) First-match order: catch-all precedes the CC fail rule, so CC is accepted and the catch-all runs (fail never jumps ahead).
  assert.deepEqual(serverWrite(runtime, token, req(b64('CC'))), { phase: 'ok' });
  assert.equal(runtime.stateSnapshot().hits, 1);
  assert.equal(failEvents().length, 1);
  assert.equal(failEvents().some((event) => event.frame.rule === 'shadowed reject CC'), false);
  assert.deepEqual(serverWrite(runtime, token, req(b64('OK'))), { phase: 'ok' });
  assert.equal(runtime.stateSnapshot().hits, 2);

  // 7) Fail rules see the merged payload only on the final fragment; a rejected final clears pending.
  assert.deepEqual(serverWrite(runtime, token, req(b64('BA'), { offset: 0, final: false })), { phase: 'ok' });
  assert.deepEqual(serverWrite(runtime, token, req(b64('D'), { offset: 2, final: true })), { phase: 'checkWrite', error: 'Rejected BAD', gattStatus: 0x05 });
  assert.equal(failEvents().length, 2);
  assert.equal(runtime.stateSnapshot().hits, 2);
  // Pending was cleared: a fresh write starts at offset 0 and succeeds.
  assert.deepEqual(serverWrite(runtime, token, req(b64('OK'))), { phase: 'ok' });
  assert.equal(runtime.stateSnapshot().hits, 3);
  // A merged payload that no longer equals BAD goes through the catch-all.
  assert.deepEqual(serverWrite(runtime, token, req(b64('BA'), { offset: 0, final: false })), { phase: 'ok' });
  assert.deepEqual(serverWrite(runtime, token, req(b64('D!'), { offset: 2, final: true })), { phase: 'ok' });
  assert.equal(runtime.stateSnapshot().hits, 4);
  assert.equal(failEvents().length, 2);

  // 8) Prepare-write priorities against a fail-any rule: selector/offset/final/MTU/total validations all win over fail.
  const priorityProfile = {
    schemaVersion: 3, id: 'custom.p1-check-priority', name: 'P1 Check Priority', peripheral: { address: '02:00:00:00:00:d4' },
    options: { mtu: 23, maxWriteLength: 40 },
    gatt: { services: [{ uuid: 'FFF0', characteristics: [{ uuid: 'FFF1', properties: ['write'], value: '00' }] }] },
    state: { hits: 0 },
    behavior: { streams: [], rules: [
      { name: 'reject all', characteristic: 'FFF0/FFF1', match: { type: 'any' }, fail: { status: 0x05, message: 'Rejected all' } },
      { name: 'never reached', characteristic: 'FFF0/FFF1', match: { type: 'any' }, set: { hits: { add: 100 } } },
    ] },
  };
  const ph = runtimeFor(priorityProfile);
  const pr = ph.runtime;
  const pt = pr.connect({ deviceId: ph.compiled.peripheral.deviceId });
  const pfails = () => ph.activities.filter((event) => event.action === 'behavior.fail');
  // Baseline: valid write hits the fail rule in checkWrite.
  assert.deepEqual(serverWrite(pr, pt, req(b64([1]))), { phase: 'checkWrite', error: 'Rejected all', gattStatus: 0x05 });
  assert.equal(pfails().length, 1);
  // Malformed base64 -> server validValue 0x0D.
  assert.deepEqual(serverWrite(pr, pt, req('%%%')), { phase: 'validValue', error: 'Invalid value', gattStatus: 0x0d });
  // Oversized block -> MTU payload 0x0D (not fail).
  assert.deepEqual(serverWrite(pr, pt, req(base64(Buffer.alloc(21, 1)))), { phase: 'prepareWrite', error: 'Value exceeds MTU payload (20 bytes)', gattStatus: 0x0d });
  // Offset mismatch and invalid final -> 0x07 / 0x0D (not fail).
  assert.deepEqual(serverWrite(pr, pt, req(b64([1]), { offset: 5 })), { phase: 'prepareWrite', error: 'Invalid offset', gattStatus: 0x07 });
  assert.deepEqual(serverWrite(pr, pt, req(b64([1]), { final: 1 })), { phase: 'prepareWrite', error: 'Invalid final', gattStatus: 0x0d });
  assert.equal(pfails().length, 1);
  // Intermediate fragments never evaluate fail rules, even when the fail rule matches any payload.
  assert.deepEqual(serverWrite(pr, pt, req(base64(Buffer.alloc(20, 1)), { offset: 0, final: false })), { phase: 'ok' });
  assert.deepEqual(serverWrite(pr, pt, req(base64(Buffer.alloc(20, 1)), { offset: 20, final: false })), { phase: 'ok' });
  assert.equal(pfails().length, 1);
  // Final block pushes the merged total to 41 > writeLimit 40: the write-limit error wins over fail and discards pending.
  assert.deepEqual(serverWrite(pr, pt, req(base64([1]), { offset: 40, final: true })), { phase: 'prepareWrite', error: 'Value exceeds write limit (40 bytes)', gattStatus: 0x0d });
  assert.equal(pfails().length, 1);
  // Pending was cleared; a valid 40-byte fragmented write reaches checkWrite with the merged payload and is rejected there.
  assert.deepEqual(serverWrite(pr, pt, req(base64(Buffer.alloc(20, 1)), { offset: 0, final: false })), { phase: 'ok' });
  assert.deepEqual(serverWrite(pr, pt, req(base64(Buffer.alloc(20, 2)), { offset: 20, final: true })), { phase: 'checkWrite', error: 'Rejected all', gattStatus: 0x05 });
  assert.equal(pfails().length, 2);
  // A direct prepare/commit (bypassing checkWrite) never applies fail rules nor falls through to the later normal rule.
  pr.commitWrite(pr.prepareWrite(pt, { serviceUuid: 'FFF0', characteristicUuid: 'FFF1', bytes: Buffer.from([9]), withResponse: true }));
  assert.equal(pr.stateSnapshot().hits, 0);
  assert.equal(pfails().length, 2);
  assert.equal(ph.activities.at(-1).action, 'behavior.miss');
});
