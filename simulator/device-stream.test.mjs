import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compileDevice, createDeviceRuntime } from './device.mjs';
import { createManualClock } from './scheduler.mjs';

const u16 = (short) => '0000' + short.toLowerCase() + '-0000-1000-8000-00805f9b34fb';
const b64 = (bytes) => Buffer.from(bytes).toString('base64');
const text64 = (text) => Buffer.from(text, 'utf8').toString('base64');

function compile(input) {
  return compileDevice({ schemaVersion: 3, ...input });
}

function harness(input) {
  const compiled = compile(input);
  const clock = createManualClock();
  const events = [];
  const activities = [];
  const disconnects = [];
  const runtime = createDeviceRuntime(compiled, {
    clock,
    emitNotification: (event) => events.push(event),
    emitDisconnected: (event) => disconnects.push(event),
    onActivity: (event) => activities.push(event),
  });
  const token = runtime.connect({ deviceId: compiled.peripheral.deviceId, connectionId: 'link' });
  const write = (bytes, { advance = 0, serviceUuid = 'FFF0', characteristicUuid = 'FFF1', withResponse = true } = {}) => {
    const transaction = runtime.prepareWrite(token, { serviceUuid, characteristicUuid, bytes: Buffer.from(bytes), withResponse, requestId: 'tx' });
    runtime.commitWrite(transaction);
    if (advance) clock.advance(advance);
  };
  const subscribe = (serviceUuid, characteristicUuid, enabled = true) => {
    runtime.commitSubscribe(runtime.prepareSubscribe(token, { serviceUuid, characteristicUuid, enabled }));
  };
  return { compiled, clock, events, activities, disconnects, runtime, token, write, subscribe };
}

test('streams start on subscribe, emit after ack, repeat, reflect state changes and stop on unsubscribe/disconnect', () => {
  const h = harness({
    id: 'custom.ticks', name: 'Ticks', peripheral: { address: '02:00:00:00:00:a1' },
    state: { count: 1 },
    gatt: { services: [{ uuid: 'FFF0', characteristics: [{ uuid: 'FFF1', properties: ['notify', 'read'], value: '00' }] }] },
    behavior: { streams: [
      { id: 'ticks', characteristic: 'FFF0/FFF1', everyMs: 20, delayMs: 0, start: 'subscribe',
        value: { bytes: [0xaa, { u8: 'state.count' }] } },
    ] },
  });
  h.clock.advance(50);
  assert.equal(h.events.length, 0, 'a subscribe-started stream must not run before subscription');
  h.subscribe('FFF0', 'FFF1');
  assert.equal(h.events.length, 0, 'result-before-event: nothing is emitted synchronously');
  h.clock.advance(0);
  assert.deepEqual(h.events.map((event) => event.value), [b64([0xaa, 1])]);
  h.clock.advance(19);
  assert.equal(h.events.length, 1);
  h.clock.advance(1);
  assert.equal(h.events.length, 2);
  assert.equal(h.events[1].value, b64([0xaa, 1]));
  h.runtime.setState({ count: 5 });
  h.clock.advance(20);
  assert.equal(h.events.length, 3);
  assert.equal(h.events[2].value, b64([0xaa, 5]));
  h.subscribe('FFF0', 'FFF1', false);
  h.clock.advance(100);
  assert.equal(h.events.length, 3, 'unsubscribe stops the subscribe-started stream timer');
  h.subscribe('FFF0', 'FFF1');
  h.clock.advance(0);
  assert.equal(h.events.length, 4);
  assert.equal(h.events[3].value, b64([0xaa, 5]));
  h.runtime.disconnect(h.token);
  h.clock.advance(100);
  assert.equal(h.events.length, 4, 'disconnect cancels stream timers');
});

test('delayMs delays the first frame, connect streams wait for subscription, manual streams start by rules', () => {
  const h = harness({
    id: 'custom.kinds', name: 'Kinds', peripheral: { address: '02:00:00:00:00:a2' },
    gatt: { services: [{ uuid: 'FFF0', characteristics: [
      { uuid: 'FFF1', properties: ['notify', 'read'], value: '00' },
      { uuid: 'FFF2', properties: ['notify', 'read'], value: '00' },
      { uuid: 'FFF3', properties: ['write'], value: '' },
      { uuid: 'FFF4', properties: ['write'], value: '' },
    ] }] },
    behavior: {
      streams: [
        { id: 'delayed', characteristic: 'FFF0/FFF1', everyMs: 50, delayMs: 10, start: 'subscribe', value: { bytes: [1] } },
        { id: 'connected', characteristic: 'FFF0/FFF2', everyMs: 30, delayMs: 0, start: 'connect', value: { bytes: [2] } },
        { id: 'manual', characteristic: 'FFF0/FFF1', everyMs: 40, delayMs: 5, start: 'manual', value: { bytes: [3] } },
      ],
      rules: [
        { name: 'start manual', characteristic: 'FFF0/FFF3', match: { type: 'any' }, startStreams: ['manual'] },
        { name: 'stop manual', characteristic: 'FFF0/FFF4', match: { type: 'any' }, stopStreams: ['manual'] },
      ],
    },
  });
  // Connect stream: the timer runs from connect, but nothing is delivered before subscribing.
  h.clock.advance(5);
  assert.equal(h.events.length, 0);
  h.subscribe('FFF0', 'FFF2');
  h.clock.advance(24); // t=29: no tick yet (next at t=30)
  assert.equal(h.events.length, 0);
  h.clock.advance(1); // t=30
  assert.deepEqual(h.events.map((event) => event.value), [b64([2])]);
  h.subscribe('FFF0', 'FFF2', false);
  h.clock.advance(30); // t=60: tick updates cached value, no event while unsubscribed
  assert.equal(h.events.length, 1);
  h.subscribe('FFF0', 'FFF2');
  h.clock.advance(30); // t=90
  assert.equal(h.events.length, 2);
  assert.equal(h.events[1].value, b64([2]));
  h.subscribe('FFF0', 'FFF2', false);

  // Delayed subscribe stream: first frame at delayMs, then everyMs.
  h.subscribe('FFF0', 'FFF1');
  h.clock.advance(9); // t=99
  assert.equal(h.events.length, 2);
  h.clock.advance(1); // t=100
  assert.equal(h.events.length, 3);
  assert.equal(h.events[2].value, b64([1]));
  h.clock.advance(49);
  assert.equal(h.events.length, 3);
  h.clock.advance(1);
  assert.equal(h.events.length, 4);
  assert.equal(h.events[3].value, b64([1]));

  // Manual stream starts only via a rule; its first frame waits for delayMs.
  h.write([0x00], { advance: 0, characteristicUuid: 'FFF3' });
  h.clock.advance(4);
  assert.equal(h.events.length, 4);
  h.clock.advance(1);
  assert.equal(h.events.length, 5);
  assert.equal(h.events[4].value, b64([3]));
  h.subscribe('FFF0', 'FFF1', false);
  h.write([0x00], { advance: 0, characteristicUuid: 'FFF4' });
  h.clock.advance(100);
  assert.equal(h.events.filter((event) => event.value === b64([3])).length, 1, 'stopStreams cancels the manual stream');
  assert.ok(h.activities.some((event) => event.action === 'behavior.hit' && event.frame.rule === 'stop manual'));
});

test('rules honor order, hex/text/json matching, whenState/nextState, set-before-notify and delayMs', () => {
  const h = harness({
    id: 'custom.rules', name: 'Rules', peripheral: { address: '02:00:00:00:00:a3' },
    state: { counter: 1 },
    gatt: { services: [{ uuid: 'FFF0', characteristics: [
      { uuid: 'FFF1', properties: ['write'], value: '' },
      { uuid: 'FFF2', properties: ['notify'], value: '00' },
    ] }] },
    behavior: {
      initialState: 'idle',
      streams: [],
      rules: [
        { name: 'arm', characteristic: 'FFF0/FFF1', match: { type: 'text', value: 'arm' }, nextState: 'ready',
          notify: [{ characteristic: 'FFF0/FFF2', value: { text: 'armed' } }] },
        { name: 'set counter', whenState: 'ready', nextState: 'done', characteristic: 'FFF0/FFF1',
          match: { type: 'hex', value: '01 ??' }, set: { counter: { u8: 'payload', offset: 1 } },
          notify: [{ characteristic: 'FFF0/FFF2', value: { bytes: [0xa0, { u8: 'state.counter' }] } }] },
        { name: 'json admin', whenState: 'ready', characteristic: 'FFF0/FFF1',
          match: { type: 'json', value: { cmd: 'status', role: 'admin' } },
          notify: [{ characteristic: 'FFF0/FFF2', value: { text: 'admin-ok' } }] },
        { name: 'delayed', whenState: 'ready', nextState: 'wait', characteristic: 'FFF0/FFF1',
          match: { type: 'text', value: 'delay' }, set: { counter: 7 }, delayMs: 5,
          notify: [{ characteristic: 'FFF0/FFF2', value: { bytes: [0xa2, { u8: 'state.counter' }] }, delayMs: 5 }] },
        { name: 'bad set', characteristic: 'FFF0/FFF1', match: { type: 'text', value: 'bad' },
          set: { counter: { u8: 'payload', offset: 3 } },
          notify: [{ characteristic: 'FFF0/FFF2', value: { bytes: [0xa1] } }] },
        { name: 'bad notify', characteristic: 'FFF0/FFF1', match: { type: 'text', value: 'boom' },
          set: { counter: 99 }, notify: [{ characteristic: 'FFF0/FFF2', value: { bytes: [{ u8: 'payload', offset: 5 }] } }] },
        { name: 'fallback', characteristic: 'FFF0/FFF1', match: { type: 'any' },
          notify: [{ characteristic: 'FFF0/FFF2', value: { text: 'fallback' } }] },
      ],
    },
  });
  h.subscribe('FFF0', 'FFF2');
  const send = (bytes) => {
    const start = h.events.length;
    h.write(bytes);
    h.clock.advance(0);
    return h.events.slice(start).map((event) => event.value);
  };
  // In idle, the state-gated hex rule must not match: fallback wins and state/counter stay unchanged.
  assert.deepEqual(send(Buffer.from('012a', 'hex')), [text64('fallback')]);
  assert.deepEqual(h.runtime.stateSnapshot(), { counter: 1 });

  // Text rule arms the state machine; JSON rule then matches typed top-level fields with extras allowed.
  assert.deepEqual(send(Buffer.from('arm')), [text64('armed')]);
  assert.deepEqual(send(Buffer.from(JSON.stringify({ cmd: 'status', role: 'admin', extra: 1 }))), [text64('admin-ok')]);
  assert.deepEqual(send(Buffer.from(JSON.stringify({ cmd: 'status', role: 'guest' }))), [text64('fallback')]);

  // Delayed rule: state changes immediately and the notification body sees the new state; event waits for the sum of delays.
  const beforeDelay = h.events.length;
  h.write(Buffer.from('delay'));
  assert.deepEqual(h.runtime.stateSnapshot(), { counter: 7 });
  h.clock.advance(9);
  assert.equal(h.events.length, beforeDelay);
  h.clock.advance(1);
  assert.deepEqual(h.events.slice(beforeDelay).map((event) => event.value), [b64([0xa2, 7])]);
  assert.ok(h.activities.some((event) => event.action === 'behavior.hit' && event.frame.rule === 'delayed' && event.frame.state === 'wait'));

  // Arm again so the hex rule can advance the state machine and set the counter from payload.
  assert.deepEqual(send(Buffer.from('arm')), [text64('armed')]);
  assert.deepEqual(send(Buffer.from('012a', 'hex')), [b64([0xa0, 42])]);
  assert.deepEqual(h.runtime.stateSnapshot(), { counter: 42 });
  assert.ok(h.activities.some((event) => event.action === 'behavior.hit' && event.frame.rule === 'set counter' && event.frame.state === 'done'));
  assert.deepEqual(send(Buffer.from('012a', 'hex')), [text64('fallback')], 'after nextState=done the state-gated rule no longer matches');

  // Failures are atomic: no state patch, no notification, behavior.error recorded, and fallback is not tried.
  const errorStart = h.events.length;
  h.write(Buffer.from('bad'));
  h.clock.advance(0);
  assert.equal(h.events.length, errorStart, 'bad set errors before producing any notification');
  assert.deepEqual(h.runtime.stateSnapshot(), { counter: 42 });
  h.write(Buffer.from('boom'));
  h.clock.advance(0);
  assert.equal(h.events.length, errorStart, 'failed notify evaluation rolls back the planned state patch');
  assert.deepEqual(h.runtime.stateSnapshot(), { counter: 42 });
  const errors = h.activities.filter((event) => event.action === 'behavior.error');
  assert.equal(errors.length, 2);
  assert.equal(errors.some((event) => /规则「bad set」/.test(event.frame.reason)), true);
  assert.equal(errors.some((event) => /规则「bad notify」/.test(event.frame.reason)), true);
});

const values = (events) => events.map((event) => event.value);

test('notification queue chunks values, spaces chunks and drops unsent data on unsubscribe', () => {
  const h = harness({
    id: 'custom.chunks', name: 'Chunks', peripheral: { address: '02:00:00:00:00:a4', chunkSize: 2, notificationIntervalMs: 10 },
    gatt: { services: [{ uuid: 'FFF0', characteristics: [
      { uuid: 'FFF1', properties: ['read', 'notify'], value: '' },
      { uuid: 'FFF2', properties: ['write'], value: '' },
    ] }] },
    behavior: { streams: [], rules: [
      { name: 'echo', characteristic: 'FFF0/FFF2', match: { type: 'any' }, notify: [{ characteristic: 'FFF0/FFF1', value: { payload: true } }] },
    ] },
  });
  h.subscribe('FFF0', 'FFF1');
  h.write([1, 2, 3, 4, 5], { characteristicUuid: 'FFF2' });
  assert.equal(h.events.length, 0, 'chunks flush asynchronously after the write acknowledgment');
  h.clock.advance(0);
  assert.deepEqual(values(h.events), [b64([1, 2])]);
  h.clock.advance(9);
  assert.equal(h.events.length, 1);
  h.clock.advance(1);
  assert.deepEqual(values(h.events), [b64([1, 2]), b64([3, 4])]);
  h.clock.advance(10);
  assert.deepEqual(values(h.events), [b64([1, 2]), b64([3, 4]), b64([5])]);
  assert.equal(h.runtime.read(h.token, { serviceUuid: 'FFF0', characteristicUuid: 'FFF1' }).value, b64([1, 2, 3, 4, 5]));

  // Unsubscribe after the first chunk: the remaining chunk is dropped and never delivered later.
  h.write([6, 7, 8, 9], { characteristicUuid: 'FFF2' });
  h.clock.advance(0);
  assert.equal(h.events.length, 4);
  assert.equal(h.events[3].value, b64([6, 7]));
  h.subscribe('FFF0', 'FFF1', false);
  h.clock.advance(100);
  assert.equal(h.events.length, 4, 'queued chunks of the unsubscribed characteristic are removed');
  assert.equal(h.runtime.read(h.token, { serviceUuid: 'FFF0', characteristicUuid: 'FFF1' }).value, b64([6, 7, 8, 9]));
  assert.throws(() => h.runtime.notifyManual(h.token, { value: b64([9]) }), /Link is not subscribed/);

  // A new subscription receives only new data; manual notifications use the same chunking queue.
  h.subscribe('FFF0', 'FFF1');
  h.clock.advance(50);
  assert.equal(h.events.length, 4);
  h.runtime.notifyManual(h.token, { value: b64([0x10, 0x11, 0x12, 0x13]), target: { serviceUuid: 'FFF0', characteristicUuid: 'FFF1' } });
  h.clock.advance(0);
  assert.equal(h.events.length, 5);
  assert.equal(h.events[4].value, b64([0x10, 0x11]));
  h.clock.advance(10);
  assert.equal(h.events.length, 6);
  assert.equal(h.events[5].value, b64([0x12, 0x13]));
});

test('rule-triggered disconnect flushes immediate notifications first and cleans streams and links', () => {
  const h = harness({
    id: 'custom.bye', name: 'Bye', peripheral: { address: '02:00:00:00:00:a5' },
    gatt: { services: [{ uuid: 'FFF0', characteristics: [
      { uuid: 'FFF1', properties: ['write'], value: '' },
      { uuid: 'FFF2', properties: ['notify', 'read'], value: '00' },
    ] }] },
    behavior: {
      streams: [{ id: 'tick', characteristic: 'FFF0/FFF2', everyMs: 20, delayMs: 0, start: 'subscribe', value: { bytes: [9] } }],
      rules: [{ name: 'bye', characteristic: 'FFF0/FFF1', match: { type: 'text', value: 'bye' },
        notify: [{ characteristic: 'FFF0/FFF2', value: { text: 'bye' } }], disconnect: true }],
    },
  });
  h.subscribe('FFF0', 'FFF2');
  h.clock.advance(0);
  assert.deepEqual(values(h.events), [b64([9])]);
  const baseline = h.events.length;
  h.write(Buffer.from('bye'));
  assert.equal(h.events.length, baseline);
  assert.equal(h.disconnects.length, 0, 'disconnect waits for the current rule effects to be queued');
  h.clock.advance(0);
  assert.deepEqual(values(h.events.slice(baseline)), [text64('bye')]);
  assert.equal(h.disconnects.length, 1);
  assert.equal(typeof h.disconnects[0].linkToken, 'string');
  assert.throws(() => h.runtime.discover(h.token), /Not connected/);
  h.clock.advance(100);
  assert.equal(h.events.length, baseline + 1, 'stream and queue timers stop with the link');
  assert.throws(() => h.runtime.notifyManual(h.token, { value: b64([1]) }), /Not connected/);
});

test('indicationAck gates indicate-only notifications until acknowledged; default indication chunks without ack fields', () => {
  const acked = harness({
    id: 'custom.ack', name: 'Ack', peripheral: { address: '02:00:00:00:00:a6', chunkSize: 1 },
    options: { indicationAck: true },
    gatt: { services: [{ uuid: 'FFF0', characteristics: [{ uuid: 'FFF1', properties: ['indicate'], value: '00' }] }] },
    behavior: { streams: [], rules: [] },
  });
  acked.subscribe('FFF0', 'FFF1');
  acked.runtime.notifyManual(acked.token, { value: b64([1]), target: { serviceUuid: 'FFF0', characteristicUuid: 'FFF1' } });
  acked.runtime.notifyManual(acked.token, { value: b64([2]), target: { serviceUuid: 'FFF0', characteristicUuid: 'FFF1' } });
  assert.equal(acked.events.length, 0);
  acked.clock.advance(0);
  assert.equal(acked.events.length, 1);
  assert.equal(acked.events[0].value, b64([1]));
  assert.equal(acked.events[0].ackRequired, true);
  assert.equal(acked.events[0].notificationId, 'ind-1');
  acked.clock.advance(100);
  assert.equal(acked.events.length, 1, 'second indication waits for the acknowledgement');
  assert.throws(() => acked.runtime.ackIndication(acked.token, { serviceUuid: 'FFF0', characteristicUuid: 'FFF1', notificationId: 'ind-2' }), /does not match/);
  assert.equal(acked.events.length, 1);
  acked.runtime.ackIndication(acked.token, { serviceUuid: 'FFF0', characteristicUuid: 'FFF1', notificationId: 'ind-1' });
  assert.equal(acked.events.length, 1, 'ack only schedules the next flush');
  acked.clock.advance(0);
  assert.equal(acked.events.length, 2);
  assert.equal(acked.events[1].value, b64([2]));
  assert.equal(acked.events[1].notificationId, 'ind-2');
  assert.throws(() => acked.runtime.ackIndication(acked.token, { serviceUuid: 'FFF0', characteristicUuid: 'FFF1' }), /requires notificationId/);
  assert.equal(acked.events.length, 2);
  acked.runtime.ackIndication(acked.token, { serviceUuid: 'FFF0', characteristicUuid: 'FFF1', notificationId: 'ind-2' });
  acked.clock.advance(0);
  assert.equal(acked.events.length, 2);
  assert.throws(() => acked.runtime.ackIndication(acked.token, { serviceUuid: 'FFF0', characteristicUuid: 'FFF1', notificationId: 'ind-2' }), /No pending indication/);

  const plain = harness({
    id: 'custom.plain-indicate', name: 'Plain Indicate', peripheral: { address: '02:00:00:00:00:a7', chunkSize: 1 },
    gatt: { services: [{ uuid: 'FFF0', characteristics: [{ uuid: 'FFF1', properties: ['indicate'], value: '00' }] }] },
    behavior: { streams: [], rules: [] },
  });
  plain.subscribe('FFF0', 'FFF1');
  plain.runtime.notifyManual(plain.token, { value: b64([7, 8]), target: { serviceUuid: 'FFF0', characteristicUuid: 'FFF1' } });
  plain.clock.advance(0);
  assert.deepEqual(values(plain.events), [b64([7]), b64([8])]);
  assert.equal(plain.events.every((event) => event.ackRequired === undefined && event.notificationId === undefined), true);
});

test('unsubscribe cancels delayed notifications so resubscribe does not receive stale data', () => {
  const h = harness({
    id: 'custom.delay-cancel', name: 'Delay Cancel', peripheral: { address: '02:00:00:00:00:a8' },
    gatt: { services: [{ uuid: 'FFF0', characteristics: [
      { uuid: 'FFF1', properties: ['notify', 'read'], value: '00' },
      { uuid: 'FFF2', properties: ['write'], value: '' },
    ] }] },
    behavior: { streams: [], rules: [
      { name: 'later', characteristic: 'FFF0/FFF2', match: { type: 'text', value: 'later' },
        notify: [{ characteristic: 'FFF0/FFF1', value: { text: 'stale' }, delayMs: 50 }] },
    ] },
  });
  h.subscribe('FFF0', 'FFF1');
  h.write(Buffer.from('later'), { characteristicUuid: 'FFF2' }); // schedule for t=50
  h.clock.advance(10); // t=10
  assert.equal(h.events.length, 0);
  h.subscribe('FFF0', 'FFF1', false); // cancel the delayed notification timer for this characteristic
  h.subscribe('FFF0', 'FFF1'); // resubscribe before the original due time
  h.clock.advance(100);
  assert.equal(h.events.length, 0, 'a stale delayed notification must not fire after resubscribe');
  h.write(Buffer.from('later'), { characteristicUuid: 'FFF2' });
  h.clock.advance(49);
  assert.equal(h.events.length, 0);
  h.clock.advance(1);
  assert.equal(h.events.length, 1);
  assert.equal(h.events[0].value, text64('stale'));
});

test('unsubscribing an unacknowledged indication and stopping a pending stream release queued notifications', () => {
  // Case A: pending indicate ack on FFF1 blocks queued FFF2; unsubscribing FFF1 releases FFF2.
  const h = harness({
    id: 'custom.ack-release', name: 'Ack Release', peripheral: { address: '02:00:00:00:00:a9' },
    options: { indicationAck: true },
    gatt: { services: [{ uuid: 'FFF0', characteristics: [
      { uuid: 'FFF1', properties: ['indicate'], value: '00' },
      { uuid: 'FFF2', properties: ['notify'], value: '00' },
    ] }] },
    behavior: { streams: [], rules: [] },
  });
  h.subscribe('FFF0', 'FFF1');
  h.subscribe('FFF0', 'FFF2');
  h.runtime.notifyManual(h.token, { value: b64([1]), target: { serviceUuid: 'FFF0', characteristicUuid: 'FFF1' } });
  h.runtime.notifyManual(h.token, { value: b64([2]), target: { serviceUuid: 'FFF0', characteristicUuid: 'FFF2' } });
  h.clock.advance(0);
  assert.equal(h.events.length, 1);
  assert.equal(h.events[0].notificationId, 'ind-1');
  assert.equal(h.events[0].ackRequired, true);
  h.clock.advance(100);
  assert.equal(h.events.length, 1);
  h.subscribe('FFF0', 'FFF1', false);
  h.clock.advance(0);
  assert.equal(h.events.length, 2);
  assert.equal(h.events[1].value, b64([2]));
  assert.equal(h.events[1].ackRequired, undefined);

  // Case B: a stream's pending indication ack is cleared when a rule stops that stream.
  const s = harness({
    id: 'custom.ack-stream-release', name: 'Ack Stream Release', peripheral: { address: '02:00:00:00:00:aa' },
    options: { indicationAck: true },
    gatt: { services: [{ uuid: 'FFF0', characteristics: [
      { uuid: 'FFF1', properties: ['indicate'], value: '00' },
      { uuid: 'FFF2', properties: ['notify'], value: '00' },
      { uuid: 'FFF3', properties: ['write'], value: '' },
      { uuid: 'FFF4', properties: ['write'], value: '' },
    ] }] },
    behavior: {
      streams: [{ id: 'pulse', characteristic: 'FFF0/FFF1', everyMs: 1000, delayMs: 0, start: 'subscribe', value: { bytes: [1] } }],
      rules: [
        { name: 'queue notify', characteristic: 'FFF0/FFF3', match: { type: 'any' }, notify: [{ characteristic: 'FFF0/FFF2', value: { bytes: [2] } }] },
        { name: 'stop pulse', characteristic: 'FFF0/FFF4', match: { type: 'any' }, stopStreams: ['pulse'] },
      ],
    },
  });
  s.subscribe('FFF0', 'FFF1');
  s.subscribe('FFF0', 'FFF2');
  s.clock.advance(0); // pulse tick sends its first indication and waits for ack
  assert.equal(s.events.length, 1);
  assert.equal(s.events[0].ackRequired, true);
  s.write([0], { characteristicUuid: 'FFF3' }); // rule queue notification for FFF2
  s.clock.advance(0);
  assert.equal(s.events.length, 1, 'pending indication ack blocks the queued FFF2 notification');
  s.write([0], { characteristicUuid: 'FFF4' }); // stops pulse, clearing its pending ack
  s.clock.advance(0);
  assert.equal(s.events.length, 2);
  assert.equal(s.events[1].value, b64([2]));
  assert.equal(s.events[1].ackRequired, undefined);
});

test('stream once and per-tick set evaluate from pre-tick state, wrap modulo and stop after one tick', () => {
  const h = harness({
    id: 'custom.stream-once-set', name: 'Stream Once Set', peripheral: { address: '02:00:00:00:00:b0' },
    state: { count: 0, wrap: 4, snapshot: 0, seen: 0, level: 1 },
    gatt: { services: [{ uuid: 'FFF0', characteristics: [
      { uuid: 'FFF1', properties: ['notify', 'read'], value: '00' },
      { uuid: 'FFF2', properties: ['notify', 'read'], value: '00' },
    ] }] },
    behavior: { streams: [
      { id: 'once-counter', characteristic: 'FFF0/FFF1', everyMs: 10, delayMs: 0, start: 'subscribe', once: true,
        set: { count: { add: 1, mod: 3 }, snapshot: { state: 'count' } },
        value: { bytes: [{ u8: 'state.count' }] } },
      { id: 'repeat-wrap', characteristic: 'FFF0/FFF2', everyMs: 10, delayMs: 0, start: 'subscribe',
        set: { wrap: { add: 1, mod: 3 }, seen: { state: 'wrap' } },
        value: { bytes: [{ u8: 'state.wrap' }] } },
    ] },
  });
  assert.equal(h.compiled.profile.behavior.streams[0].once, true);
  assert.deepEqual(h.compiled.profile.behavior.streams[0].set,
    { count: { add: 1, mod: 3 }, snapshot: { state: 'count' } });
  h.subscribe('FFF0', 'FFF1');
  h.subscribe('FFF0', 'FFF2');
  assert.equal(h.events.length, 0);
  h.clock.advance(0);
  assert.deepEqual(values(h.events), [b64([1]), b64([2])]);
  assert.deepEqual(h.runtime.stateSnapshot(), { count: 1, wrap: 2, snapshot: 0, seen: 4, level: 1 });
  const changes = h.activities.filter((event) => event.action === 'state.change');
  assert.equal(changes.some((event) => event.frame.stream === 'once-counter' && event.frame.keys.includes('count')), true);
  assert.equal(changes.some((event) => event.frame.stream === 'repeat-wrap' && event.frame.keys.includes('wrap')), true);

  h.clock.advance(10);
  assert.deepEqual(values(h.events), [b64([1]), b64([2]), b64([0])]);
  assert.deepEqual(h.runtime.stateSnapshot(), { count: 1, wrap: 0, snapshot: 0, seen: 2, level: 1 });
  h.clock.advance(20);
  assert.deepEqual(values(h.events), [b64([1]), b64([2]), b64([0]), b64([1]), b64([2])]);
  assert.deepEqual(h.runtime.stateSnapshot(), { count: 1, wrap: 2, snapshot: 0, seen: 1, level: 1 });
  h.clock.advance(1000);
  assert.equal(h.events.filter((event) => event.characteristicUuid === u16('FFF1')).length, 1, 'once stream sends exactly one notification');
  assert.equal(h.runtime.stateSnapshot().count, 1, 'once stream does not tick again');
  assert.equal(h.runtime.stateSnapshot().snapshot, 0, 'set used pre-tick state for every key');
});

test('stream set values are visible to reads, rules and state; battery drain clamps at min', () => {
  const h = harness({
    id: 'custom.stream-set-visible', name: 'Stream Set Visible', peripheral: { address: '02:00:00:00:00:b2' },
    state: { battery: 2, ticks: 0, alarm: 0 },
    gatt: { services: [{ uuid: 'FFF0', characteristics: [
      { uuid: 'FFF1', properties: ['read', 'notify'], value: '00', read: { bytes: [{ u8: 'state.battery' }] } },
      { uuid: 'FFF2', properties: ['notify', 'read'], value: '00', read: { bytes: [{ u8: 'state.battery' }] } },
      { uuid: 'FFF3', properties: ['write'], value: '' },
    ] }] },
    behavior: {
      streams: [{ id: 'drain', characteristic: 'FFF0/FFF1', everyMs: 100, delayMs: 0, start: 'subscribe',
        set: { battery: { add: -1, min: 0 }, ticks: { add: 1 } },
        value: { bytes: [{ u8: 'state.battery' }] } }],
      rules: [{ name: 'bump', characteristic: 'FFF0/FFF3', match: { type: 'text', value: 'bump' },
        set: { battery: { add: 1, max: 4 }, alarm: { add: 1 } },
        notify: [{ characteristic: 'FFF0/FFF2', value: { bytes: [0x55, { u8: 'state.battery' }] } }] }],
    },
  });
  const readBattery = () => h.runtime.read(h.token, { serviceUuid: 'FFF0', characteristicUuid: 'FFF1' }).value;
  h.subscribe('FFF0', 'FFF1');
  h.subscribe('FFF0', 'FFF2');
  h.clock.advance(0);
  assert.deepEqual(h.runtime.stateSnapshot(), { battery: 1, ticks: 1, alarm: 0 });
  assert.equal(readBattery(), b64([1]));
  assert.equal(h.events.at(-1).value, b64([1]));
  assert.equal(h.activities.some((event) => event.action === 'state.change'
    && event.frame.stream === 'drain' && event.frame.keys.includes('battery')), true);

  h.write(Buffer.from('bump'), { characteristicUuid: 'FFF3' });
  h.clock.advance(0);
  assert.deepEqual(h.runtime.stateSnapshot(), { battery: 2, ticks: 1, alarm: 1 }, 'rule relative set sees the state written by the stream tick');
  assert.equal(readBattery(), b64([2]));
  assert.equal(h.events.at(-1).value, b64([0x55, 2]));
  assert.equal(h.events.at(-1).characteristicUuid, u16('FFF2'));

  for (let i = 0; i < 4; i += 1) h.clock.advance(100);
  assert.deepEqual(h.runtime.stateSnapshot(), { battery: 0, ticks: 5, alarm: 1 });
  assert.equal(readBattery(), b64([0]));
  assert.deepEqual(values(h.events.filter((event) => event.characteristicUuid === u16('FFF1'))),
    [b64([1]), b64([1]), b64([0]), b64([0]), b64([0])], 'drain clamps at min 0 and never goes negative');
});

test('stream set/value evaluation failures are atomic, record behavior.error and stop the stream', () => {
  const base = (id, address, state, stream) => harness({
    id, name: 'Stream Failure', peripheral: { address },
    state,
    gatt: { services: [{ uuid: 'FFF0', characteristics: [
      { uuid: 'FFF1', properties: ['read', 'notify'], value: '00', read: { bytes: [{ u8: 'state.count' }] } },
    ] }] },
    behavior: { streams: [{ id: 'broken', characteristic: 'FFF0/FFF1', everyMs: 10, delayMs: 0, start: 'subscribe', ...stream }] },
  });
  const readCount = (h) => h.runtime.read(h.token, { serviceUuid: 'FFF0', characteristicUuid: 'FFF1' }).value;

  const missing = base('custom.stream-set-missing', '02:00:00:00:00:b3', { count: 1 },
    { set: { count: { add: 1 }, missing: { add: 1 } }, value: { bytes: [{ u8: 'state.count' }] } });
  missing.subscribe('FFF0', 'FFF1');
  missing.clock.advance(100);
  assert.equal(missing.events.length, 0);
  assert.deepEqual(missing.runtime.stateSnapshot(), { count: 1 });
  assert.equal(readCount(missing), b64([1]));
  const missingErrors = missing.activities.filter((event) => event.action === 'behavior.error');
  assert.equal(missingErrors.length, 1);
  assert.equal(missingErrors[0].frame.stream, 'broken');
  assert.match(missingErrors[0].frame.reason, /状态缺少字段 missing/);
  assert.equal(missing.activities.some((event) => event.action === 'state.change'), false);

  const badValue = base('custom.stream-value-bad', '02:00:00:00:00:b4', { count: 1, text: 'x' },
    { set: { count: { add: 1 } }, value: { bytes: [{ u8: 'state.text' }] } });
  badValue.subscribe('FFF0', 'FFF1');
  badValue.clock.advance(100);
  assert.equal(badValue.events.length, 0);
  assert.deepEqual(badValue.runtime.stateSnapshot(), { count: 1, text: 'x' }, 'failed value evaluation rolls back the set patch');
  assert.equal(readCount(badValue), b64([1]));
  const valueErrors = badValue.activities.filter((event) => event.action === 'behavior.error');
  assert.equal(valueErrors.length, 1);
  assert.equal(valueErrors[0].frame.stream, 'broken');
  assert.match(valueErrors[0].frame.reason, /流「broken」/);
  assert.equal(badValue.activities.some((event) => event.action === 'state.change'), false);

  const badCurrent = base('custom.stream-current-bad', '02:00:00:00:00:b5', { count: 'x' },
    { set: { count: { add: 1 } }, value: { bytes: [{ u8: 'state.count' }] } });
  badCurrent.subscribe('FFF0', 'FFF1');
  badCurrent.clock.advance(100);
  assert.equal(badCurrent.events.length, 0);
  assert.deepEqual(badCurrent.runtime.stateSnapshot(), { count: 'x' });
  const currentErrors = badCurrent.activities.filter((event) => event.action === 'behavior.error');
  assert.equal(currentErrors.length, 1);
  assert.match(currentErrors[0].frame.reason, /current 必须为整数/);
  assert.equal(badCurrent.activities.some((event) => event.action === 'state.change'), false);

  // A failed tick never schedules a retry (each broken stream reports exactly one error even after long time).
  missing.clock.advance(1000);
  badValue.clock.advance(1000);
  badCurrent.clock.advance(1000);
  assert.equal(missing.activities.filter((event) => event.action === 'behavior.error').length, 1);
  assert.equal(badValue.activities.filter((event) => event.action === 'behavior.error').length, 1);
  assert.equal(badCurrent.activities.filter((event) => event.action === 'behavior.error').length, 1);
});

test('once stream timers and set side effects are cleaned across unsubscribe, disconnect and reconnect', () => {
  const h = harness({
    id: 'custom.stream-once-cleanup', name: 'Once Cleanup', peripheral: { address: '02:00:00:00:00:b6' },
    state: { count: 0 },
    gatt: { services: [{ uuid: 'FFF0', characteristics: [
      { uuid: 'FFF1', properties: ['read', 'notify'], value: '00' },
    ] }] },
    behavior: { streams: [{ id: 'once', characteristic: 'FFF0/FFF1', everyMs: 100, delayMs: 50, start: 'subscribe', once: true,
      set: { count: { add: 1 } }, value: { bytes: [{ u8: 'state.count' }] } }] },
  });
  h.subscribe('FFF0', 'FFF1');
  h.clock.advance(25);
  h.subscribe('FFF0', 'FFF1', false);
  h.clock.advance(100);
  assert.equal(h.events.length, 0, 'unsubscribe cancels a pending once timer');
  assert.equal(h.runtime.stateSnapshot().count, 0);

  h.subscribe('FFF0', 'FFF1');
  h.clock.advance(50);
  assert.deepEqual(values(h.events), [b64([1])]);
  assert.equal(h.runtime.stateSnapshot().count, 1);
  h.clock.advance(200);
  assert.equal(h.events.length, 1, 'once must not reschedule after its first tick');
  assert.equal(h.runtime.stateSnapshot().count, 1);

  h.subscribe('FFF0', 'FFF1', false);
  h.subscribe('FFF0', 'FFF1');
  h.clock.advance(25);
  h.runtime.disconnect(h.token);
  assert.throws(() => h.runtime.discover(h.token), /Not connected/);
  h.clock.advance(200);
  assert.equal(h.events.length, 1, 'disconnect cancels a pending once timer');
  assert.equal(h.runtime.stateSnapshot().count, 1, 'cleanup preserves the shared device state');

  const token2 = h.runtime.connect({ deviceId: h.compiled.peripheral.deviceId, connectionId: 'link2' });
  h.runtime.commitSubscribe(h.runtime.prepareSubscribe(token2, { serviceUuid: 'FFF0', characteristicUuid: 'FFF1', enabled: true }));
  h.clock.advance(50);
  assert.deepEqual(values(h.events), [b64([1]), b64([2])], 'a new link/subscription starts the once stream again');
  assert.equal(h.runtime.stateSnapshot().count, 2);
  assert.equal(h.runtime.read(token2, { serviceUuid: 'FFF0', characteristicUuid: 'FFF1' }).value, b64([2]));
});

test('stream once/set shapes are validated and omitted from normalized output when not configured', () => {
  const shapes = compile({
    id: 'custom.stream-shapes', name: 'Stream Shapes', peripheral: { address: '02:00:00:00:00:b7' },
    gatt: { services: [{ uuid: 'FFF0', characteristics: [
      { uuid: 'FFF1', properties: ['notify'], value: '00' },
      { uuid: 'FFF2', properties: ['notify'], value: '00' },
      { uuid: 'FFF3', properties: ['notify'], value: '00' },
    ] }] },
    behavior: { streams: [
      { id: 'plain', characteristic: 'FFF0/FFF1', everyMs: 10, value: '00' },
      { id: 'once-only', characteristic: 'FFF0/FFF2', everyMs: 10, once: true, value: '00' },
      { id: 'set-only', characteristic: 'FFF0/FFF3', everyMs: 10, set: { count: { add: 1, mod: 3 } }, value: '00' },
      { id: 'once-false-empty-set', characteristic: 'FFF0/FFF1', everyMs: 10, once: false, set: {}, value: '00' },
    ] },
  });
  const [plain, onceOnly, setOnly, empty] = shapes.profile.behavior.streams;
  assert.equal(Object.hasOwn(plain, 'once'), false);
  assert.equal(Object.hasOwn(plain, 'set'), false);
  assert.equal(onceOnly.once, true);
  assert.equal(Object.hasOwn(onceOnly, 'set'), false);
  assert.deepEqual(setOnly.set, { count: { add: 1, mod: 3 } });
  assert.equal(Object.hasOwn(setOnly, 'once'), false);
  assert.equal(Object.hasOwn(empty, 'once'), false);
  assert.equal(Object.hasOwn(empty, 'set'), false);

  const withStream = (extra) => compile({
    id: 'custom.stream-bad', name: 'Stream Bad', peripheral: { address: '02:00:00:00:00:b8' },
    gatt: { services: [{ uuid: 'FFF0', characteristics: [{ uuid: 'FFF1', properties: ['notify'], value: '00' }] }] },
    behavior: { streams: [{ id: 's', characteristic: 'FFF0/FFF1', everyMs: 10, value: '00', ...extra }] },
  });
  assert.throws(() => withStream({ once: 'yes' }), /once/);
  assert.throws(() => withStream({ set: [] }), /set 必须为对象/);
  assert.throws(() => withStream({ set: { count: { add: 1, mod: 0 } } }), /mod.*正整数/);
  assert.throws(() => withStream({ set: { count: { add: 1, mod: 2, min: 0 } } }), /mod.*min/);
  assert.throws(() => withStream({ set: { count: { add: '1' } } }), /add.*整数/);
  assert.throws(() => withStream({ set: { count: { add: 1, u8: 'state.count' } } }), /不支持的属性/);
  assert.throws(() => withStream({ set: { count: { u8: 'payload', offset: 0 } } }), /payload/);
  assert.equal(withStream({ set: { count: { add: 1 } } }).streams[0].setEntries.length, 1);
});
