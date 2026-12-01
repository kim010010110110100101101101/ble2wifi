import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compileMock } from './mock.mjs';
import { compileProject, createProjectSession } from './project.mjs';
import { protocolPresets } from './protocol.mjs';

function runtime(config, rules) {
  const settings = compileProject({ protocol: protocolPresets().vciBody, ...config });
  const mock = compileMock(JSON.stringify({ groups: [{ name: 'Acceptance', matchType: 'hex', responseTypes: ['hex'], rules }] }), {
    maxPayloadBytes: settings.codec.requestBodyLimit, maxResponsePayloadBytes: settings.codec.responseBodyLimit,
    maxSourceLength: 8 * 1024 * 1024, allowEmpty: settings.codec.framed,
  });
  const values = [];
  const events = [];
  const session = createProjectSession({ compiled: { ...settings, ...mock }, emit: (value) => values.push(Buffer.from(value, 'base64')),
    activity: (action, fields) => events.push({ action, ...fields }) });
  return { session, values, events, codec: settings.codec };
}

function vci(body, sequence, response = false) {
  const frame = Buffer.concat([Buffer.from(response ? '55aaf8f00000006101' : '55aaf0f80000002101', 'hex'), Buffer.from(body, 'hex'), Buffer.alloc(1)]);
  frame.writeUInt16BE((body.length / 2) + 3, 4);
  frame[6] = sequence;
  frame[frame.length - 1] = frame.subarray(2, -1).reduce((sum, byte) => sum ^ byte, 0);
  return frame;
}

test('receive timeout drops only the partial frame and accepts the next valid frame without advancing the scenario', (context) => {
  context.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1000 });
  const protocol = protocolPresets().vciBody; protocol.receiveTimeoutMs = 50;
  const { session, events, values } = runtime({ protocol, scenario: { mode: 'sequence' } }, [{ name: 'first', request: '01', responses: ['10'] }]);
  context.after(() => session.close());
  const request = vci('01', 7);
  session.write(request.subarray(0, 6));
  context.mock.timers.tick(49);
  assert.equal(events.length, 0);
  context.mock.timers.tick(1);
  assert.equal(events[0].action, 'protocol.error');
  assert.equal(events[0].discardedBytes, 6);
  session.write(request);
  assert.deepEqual(Buffer.concat(values), vci('10', 7, true));
  assert.equal(events.find((entry) => entry.action === 'mock.hit').step, 0);
});

test('silent commands change state without emitting data or consuming a response counter', (context) => {
  const protocol = protocolPresets().vciBody;
  Object.assign(protocol.response.find((field) => field.name === 'sequence'), { source: 'counter', initial: 255 });
  const { session, values, events } = runtime({ protocol, scenario: { mode: 'rules', retry: 'repeat' } }, [
    { name: 'initialize', when: 'start', nextState: 'ready', request: '01', responses: [], noResponse: true },
    { name: 'business', when: 'ready', request: '02', responses: ['20'] },
  ]);
  context.after(() => session.close());
  session.write(vci('02', 1));
  assert.equal(events.at(-1).action, 'mock.miss');
  session.write(vci('01', 2));
  session.write(vci('01', 2));
  assert.equal(values.length, 0);
  assert.equal(events.at(-1).action, 'scenario.retry');
  session.write(vci('02', 3));
  assert.deepEqual(Buffer.concat(values), vci('20', 255, true));
  assert.equal(events.filter((entry) => entry.action === 'mock.hit').length, 2);
});

test('sequence loops reset business state and keep response counters progressing', (context) => {
  const protocol = protocolPresets().vciBody;
  Object.assign(protocol.response.find((field) => field.name === 'sequence'), { source: 'counter', initial: 254 });
  const { session, values, events } = runtime({ protocol, scenario: { mode: 'sequence', loop: true } }, [
    { name: 'first', request: '01', responses: ['10'], when: 'start', nextState: 'ready' },
    { name: 'second', request: '02', responses: ['20'], when: 'ready', nextState: 'done' },
  ]);
  context.after(() => session.close());
  session.write(vci('01', 1));
  session.write(vci('02', 2));
  session.write(vci('02', 3));
  assert.equal(events.at(-1).action, 'mock.miss');
  session.write(vci('01', 4));
  assert.deepEqual(Buffer.concat(values), Buffer.concat([vci('10', 254, true), vci('20', 255, true), vci('10', 0, true)]));
  assert.deepEqual(events.filter((entry) => entry.action === 'mock.hit').map(({ step, state }) => [step, state]), [[0, 'ready'], [1, 'done'], [0, 'ready']]);
});

test('manual notifications require copied request fields, and failed preparation leaves state and counters intact', (context) => {
  const { session, values, events } = runtime({ scenario: { mode: 'sequence' } }, [{ name: 'first', request: '01', responses: ['10'] }]);
  context.after(() => session.close());
  assert.throws(() => session.notify(Buffer.from([0x99])), /缺少请求字段/);
  assert.equal(values.length, 0);
  session.write(vci('01', 11));
  session.notify(Buffer.from([0x99]));
  assert.deepEqual(Buffer.concat(values), Buffer.concat([vci('10', 11, true), vci('99', 11, true)]));
  assert.equal(events.filter((entry) => entry.action === 'mock.hit').length, 1);
});

test('idle response counters allow independent manual notifications before any request', (context) => {
  const protocol = protocolPresets().vci;
  Object.assign(protocol.response[2], { source: 'counter', initial: 255 });
  const { session, codec, values } = runtime({ protocol }, []);
  context.after(() => session.close());
  session.notify(Buffer.from('610110', 'hex'));
  session.notify(Buffer.from('610120', 'hex'));
  const packets = codec.createDecoder('response').feed(Buffer.concat(values));
  assert.deepEqual(packets.map(({ packet }) => packet.fields.sequence), [255, 0]);
  assert.deepEqual(packets.map(({ packet }) => packet.body.toString('hex')), ['610110', '610120']);
});

test('each automatic answer samples the group delay once before its first frame', (context) => {
  context.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1000 });
  let sample = 0;
  const random = context.mock.method(Math, 'random', () => sample);
  const { session, values } = runtime({
    project: { responseDelayMinMs: 20, responseDelayMaxMs: 50 },
    scenario: { retry: 'repeat' },
  }, [{ name: 'first', request: '01', responses: ['10', '20'], delayMs: 5 }]);
  context.after(() => session.close());

  const request = vci('01', 3);
  const replies = [vci('10', 3, true), vci('20', 3, true)];
  session.write(request);
  context.mock.timers.tick(24);
  assert.deepEqual(values, []);
  context.mock.timers.tick(1);
  assert.deepEqual(values, replies);
  assert.equal(random.mock.callCount(), 1);

  sample = 0.999;
  session.write(request);
  context.mock.timers.tick(49);
  assert.deepEqual(values, replies);
  context.mock.timers.tick(1);
  assert.deepEqual(values, [...replies, ...replies]);
  assert.equal(random.mock.callCount(), 2);

  session.notify(Buffer.from('30', 'hex'));
  assert.deepEqual(values.at(-1), vci('30', 3, true));
  assert.equal(random.mock.callCount(), 2);
});

test('queued notification bytes are bounded, overflow is atomic, and closing cancels all scheduled work', (context) => {
  context.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1000 });
  const protocol = protocolPresets().raw; protocol.maxFrameLength = 65536;
  const { session, values, events } = runtime({ protocol, project: { chunkSize: 512, notificationIntervalMs: 60000 } }, [
    { name: 'business', request: '01', responses: ['AB'.repeat(1024)], nextState: 'ready' },
  ]);
  const large = Buffer.alloc(65536, 0x77);
  for (let index = 0; index < 16; index++) session.notify(large);
  assert.equal(Buffer.concat(values).length, 512);
  assert.throws(() => session.notify(Buffer.alloc(513)), /1 MiB/);
  session.write(Buffer.from([1]));
  assert.equal(events.at(-1).action, 'protocol.error');
  assert.ok(!events.some((entry) => entry.action === 'mock.hit'));
  session.close();
  session.close();
  context.mock.timers.tick(1000000);
  session.write(Buffer.from([1]));
  assert.equal(Buffer.concat(values).length, 512);
  assert.throws(() => session.notify(Buffer.from([1])), /no longer connected/);
});

test('late event-loop execution still preserves fragment spacing and response order', (context) => {
  context.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1000 });
  const { session, values } = runtime({ project: { chunkSize: 2, notificationIntervalMs: 10 } }, [
    { name: 'first', request: '01', responses: ['10', '20'], delayMs: 5 },
  ]);
  context.after(() => session.close());
  session.write(vci('01', 3));
  context.mock.timers.tick(1000);
  assert.equal(values.length, 1);
  context.mock.timers.tick(9);
  assert.equal(values.length, 1);
  context.mock.timers.tick(1);
  assert.equal(values.length, 2);
  for (let index = 0; index < 20; index++) context.mock.timers.tick(10);
  assert.deepEqual(Buffer.concat(values), Buffer.concat([vci('10', 3, true), vci('20', 3, true)]));
});
