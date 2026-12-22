// DeviceProfile v3 JSON Schema validation tests (ajv 8, devDependency only).
// Run with: npm test  (node --test discovers every *.test.mjs file in simulator/)
//
// Covers: built-in demo packs, genericSdkProfile, the simple profile used by
// device.test.mjs, a P1 DSL kitchen-sink profile and a table of invalid
// profiles that the schema must reject. Cross-reference and cross-field checks
// that JSON Schema cannot express stay with compileProfile (profile.mjs).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import Ajv2020 from 'ajv/dist/2020.js';
import { compileProfile } from './profile.mjs';
import { listBuiltinProfiles } from './packs.mjs';
import { genericSdkProfile } from './fixtures/generic-sdk-profile.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const schema = JSON.parse(await readFile(join(here, 'device-profile-v3.schema.json'), 'utf8'));
const ajv = new Ajv2020({ allErrors: true, strict: false });
const validate = ajv.compile(schema);

const NUMERIC_OPS = [
  'u8', 'u16le', 'u16be', 'u32le', 'u32be',
  'i8', 'i16le', 'i16be', 'i32le', 'i32be',
  'f32le', 'f32be', 'f64le', 'f64be',
];

function assertValid(label, profile) {
  if (!validate(profile)) {
    assert.fail(label + ' should validate against device-profile-v3.schema.json: ' +
      JSON.stringify(validate.errors?.slice(0, 8), null, 2));
  }
}

function assertInvalid(label, profile, pathFragment) {
  if (validate(profile)) assert.fail(label + ' should be rejected by the schema');
  if (pathFragment) {
    const errors = validate.errors ?? [];
    assert.ok(errors.some((error) => error.instancePath.includes(pathFragment)),
      label + ' should fail under ' + pathFragment + ', got ' + JSON.stringify(errors, null, 2));
  }
}

// Mirrors minimal()/simpleProfile() in simulator/device.test.mjs (lines 15-55):
// the typical hand-written profiles a profile author starts from.
function minimalProfile() {
  return {
    schemaVersion: 3,
    id: 'custom.minimal',
    name: '最小设备',
    peripheral: { address: '02:00:00:00:00:90', name: 'Min-90' },
    gatt: { services: [{ uuid: 'FFF0', characteristics: [{ uuid: 'FFF1', properties: ['read', 'write', 'notify'] }] }] },
  };
}

function simpleProfile() {
  return {
    schemaVersion: 3, id: 'custom.simple', name: '简单设备', peripheral: { address: '02:00:00:00:00:91' },
    gatt: { services: [
      { uuid: 'FFF0', characteristics: [
        { uuid: 'FFF1', properties: ['read', 'write', 'writeWithoutResponse', 'notify'], value: 'AA', read: { bytes: [{ u8: 'state.value' }] } },
        { uuid: 'FFF2', properties: ['write', 'writeWithoutResponse'], value: '00' },
      ] },
      { uuid: '180F', characteristics: [{ uuid: '2A19', properties: ['read', 'notify'], value: '55', read: { bytes: [{ u8: 'state.battery' }] } }] },
    ] },
    state: { value: 7, battery: 85 },
    behavior: { streams: [], rules: [] },
  };
}

// Round 3 P1 syntax coverage: numeric types + bits + if/then/else + now/random
// + $relative (both forms) + nested state/link paths + linkState + descriptor
// read + faults + fail + rules.on for all five triggers + notify payload.
function p1FeatureProfile() {
  return {
    schemaVersion: 3,
    id: 'fixture.p1-kitchen-sink',
    name: 'P1 DSL Kitchen Sink',
    description: 'Round 3 P1 schema coverage: numeric types, bits, if/then/else, now, random, $relative, linkState, descriptor read, triggers and faults.',
    category: 'fixture',
    peripheral: {
      deviceId: 'a1b2c3d4-0000-4000-8000-000000000016',
      address: '02:00:00:00:00:16',
      name: 'P1-Sink',
      rssi: -50,
      chunkSize: 20,
      notificationIntervalMs: 5,
      manufacturerData: 'A1 B2',
      serviceData: [{ uuid: 'FFF0', hex: '01' }],
      txPower: 3,
      appearance: 0x0340,
    },
    options: { pairing: 'required', indicationAck: true, mtu: 247, maxWriteLength: 1024, randomSeed: 12345 },
    linkState: { seq: 0, session: { attempts: 0 }, label: 'link' },
    state: {
      count: 0,
      masked: 0,
      signed: -5,
      temperature: 21.5,
      flag: true,
      stamp: 0,
      selfRef: 0,
      linkCopy: 0,
      nested: { level: 2, label: 'ready' },
    },
    gatt: {
      services: [
        {
          uuid: 'FFF0',
          characteristics: [
            {
              uuid: 'FFF1',
              properties: ['read', 'write', 'writeWithoutResponse', 'notify', 'indicate'],
              value: { bytes: [
                0x5a,
                { u8: 'state.count' }, { u16le: 'state.count' }, { u16be: 'state.count' }, { u32le: 'state.count' }, { u32be: 'state.count' },
                { i8: 'state.signed' }, { i16le: 'state.signed' }, { i16be: 'state.signed' }, { i32le: 'state.signed' }, { i32be: 'state.signed' },
                { f32le: 'state.temperature' }, { f32be: 'state.temperature' }, { f64le: 'state.temperature' }, { f64be: 'state.temperature' },
                { bytes: [{ u8: 'state.count' }] },
                { ascii: 'state.nested.label' },
              ] },
              read: { bytes: [{ u16le: 'state.nested.level' }, { i16be: 'state.signed' }, { ascii: 'state.nested.label' }] },
              faults: {
                read: 0x02,
                write: { status: 0x0c, times: 1, message: 'Write fault' },
                subscribe: { status: 0x05, times: 2 },
                descriptorRead: 0x85,
                descriptorWrite: { status: 0x03, message: 'Descriptor write forbidden' },
              },
              descriptors: [
                { uuid: '2901', value: { text: 'P1 Level' }, read: { bytes: [{ u8: 'state.nested.level' }] }, readable: true, writable: true },
                { uuid: '2904', value: { bytes: [{ u16le: 'state.count' }] }, readable: true, writable: false },
              ],
            },
            {
              uuid: 'FFF2',
              properties: ['read', 'notify'],
              value: { bytes: [0x00, { i8: 'state.signed' }] },
              read: { bytes: [{ u8: 'state.count' }, { u16le: 'state.nested.level' }, { u32be: 'state.count' }, { ascii: 'state.nested.label' }] },
            },
          ],
        },
      ],
    },
    behavior: {
      initialState: 'idle',
      streams: [
        {
          id: 'p1-tick',
          characteristic: 'FFF0/FFF2',
          everyMs: 25,
          delayMs: 10,
          start: 'subscribe',
          once: true,
          set: {
            'nested.level': { $relative: { add: 1, mod: 8 } },
            'link.seq': { $relative: { add: 1 } },
            'link.session.attempts': { add: 1, min: 0, max: 5 },
            signed: { if: { state: 'nested.level', gte: 4 }, then: -1, else: { i8: 'state.signed' } },
            flag: { if: { link: 'session.attempts', equals: 0 }, then: true, else: false },
            temperature: { random: { min: 10, max: 30 } },
            stamp: { now: true, offset: 0, mod: 1000 },
            count: { bits: 'state.nested.level', bitOffset: 0, width: 4 },
            selfRef: { state: 'nested.level' },
            linkCopy: { link: 'seq' },
          },
          value: { bytes: [{ u8: 'link.seq' }, { i16be: 'state.nested.level' }, { f32le: 'state.temperature' }] },
        },
        {
          id: 'manual-boot',
          serviceUuid: 'FFF0',
          characteristicUuid: 'FFF2',
          everyMs: 1000,
          start: 'manual',
          value: { text: 'boot' },
        },
      ],
      rules: [
        {
          name: 'p1 write rule',
          on: 'write',
          characteristic: 'FFF0/FFF1',
          match: { type: 'hex', value: '01 ?? **' },
          whenState: 'idle',
          nextState: 'running',
          set: {
            count: { $relative: { add: 1, mod: 256 } },
            'nested.label': { ascii: 'payload', offset: 2, length: 3 },
            signed: { i8: 'payload', offset: 1 },
            'link.session.attempts': { $relative: { add: 1, min: 0 } },
            masked: { bits: 'payload', offset: 0, bitOffset: 0, width: 4 },
            selfRef: { state: 'nested.level' },
            linkCopy: { link: 'seq' },
          },
          notify: [
            { characteristic: 'FFF0/FFF2', value: { bytes: [{ u8: 'state.count' }, { u8: 'link.seq' }] } },
            { serviceUuid: 'FFF0', characteristicUuid: 'FFF2', value: { payload: true }, delayMs: 5 },
          ],
          delayMs: 0,
          startStreams: ['p1-tick'],
          stopStreams: 'manual-boot',
          disconnect: false,
        },
        { name: 'p1 read rule', on: 'read', characteristic: 'FFF0/FFF2',
          set: { 'nested.level': { bits: 'state.nested.level', bitOffset: 0, width: 4 }, 'link.lastRead': { now: true, mod: 1000 } } },
        { name: 'p1 subscribe rule', on: 'subscribe', characteristic: 'FFF0/FFF2', startStreams: ['p1-tick'] },
        { name: 'p1 connect rule', on: 'connect', set: { 'link.seq': 0 } },
        { name: 'p1 disconnect rule', on: 'disconnect', set: { 'link.session.attempts': 0 } },
        { name: 'p1 fail rule', on: 'write', characteristic: 'FFF0/FFF1', match: { type: 'text', value: 'DENY' }, fail: { status: 0x05, message: 'Rejected by device' } },
        { name: 'p1 json rule', on: 'write', characteristic: 'FFF0/FFF1', when: 'running', nextState: 'idle',
          match: { type: 'json', value: { op: 'reset', level: 1 } }, set: { count: 0 } },
        { name: 'p1 any rule', on: 'write', characteristic: 'FFF0/FFF1', match: { type: 'any' },
          set: { masked: { bits: 'payload', offset: 0, bitOffset: 0, width: 4 } } },
      ],
    },
  };
}

// Mixed valid forms: when alias, characteristic pair object on rules, single
// notify object, string startStreams, connect/disconnect without characteristic.
function p1AliasProfile() {
  return {
    schemaVersion: 3,
    id: 'custom.p1-alias',
    name: 'P1 Alias Forms',
    peripheral: { address: '02:00:00:00:00:92' },
    linkState: { flag: 1 },
    state: { value: 0 },
    gatt: { services: [{ uuid: 'FFF0', characteristics: [
      { uuid: 'FFF1', properties: ['read', 'write', 'notify'], value: '00' },
      { uuid: 'FFF2', properties: ['write'], value: '00' },
    ] }] },
    behavior: {
      streams: [
        { id: 's1', serviceUuid: 'FFF0', characteristicUuid: 'FFF1', everyMs: 50, start: 'connect', once: true,
          value: { bytes: [{ u8: 'link.flag' }] } },
      ],
      rules: [
        { name: 'when alias', when: 'start', characteristic: 'FFF0/FFF2', match: { type: 'any' },
          set: { value: { $relative: { add: 1 } } }, notify: { characteristic: 'FFF0/FFF1', value: { bytes: [{ u8: 'state.value' }] } },
          startStreams: 's1' },
        { name: 'pair object rule', serviceUuid: 'FFF0', characteristicUuid: 'FFF2', on: 'write', match: { type: 'text', value: 'PING' },
          notify: { serviceUuid: 'FFF0', characteristicUuid: 'FFF1', value: { text: 'PONG' } } },
        { name: 'read rule', on: 'read', characteristic: 'FFF0/FFF1' },
        { name: 'connect rule', on: 'connect', set: { value: 0 } },
        { name: 'disconnect rule', on: 'disconnect' },
      ],
    },
  };
}

test('DeviceProfile v3 schema is JSON Schema 2020-12 and compiles with ajv 8', () => {
  assert.equal(schema.$schema, 'https://json-schema.org/draft/2020-12/schema');
  assert.equal(schema.properties.schemaVersion.const, 3);
  assert.equal(schema.type, 'object');
  assert.equal(typeof validate, 'function');
  assert.equal(schema.$defs.valueSpec !== undefined, true);
  assert.equal(schema.$defs.scalarSpec !== undefined, true);
});

test('built-in demo packs validate: raw profiles and compileProfile() output', () => {
  const profiles = listBuiltinProfiles();
  assert.equal(profiles.length, 2);
  assert.deepEqual(profiles.map((profile) => profile.id), ['demo.heart-rate-band', 'demo.uart-echo']);
  for (const raw of profiles) {
    assertValid('raw built-in ' + raw.id, raw);
    assertValid('compiled built-in ' + raw.id, compileProfile(raw).profile);
  }
});

test('genericSdkProfile validates: raw profile and compileProfile() output', () => {
  assertValid('genericSdkProfile (raw)', genericSdkProfile);
  assertValid('genericSdkProfile (compiled)', compileProfile(genericSdkProfile).profile);
  assert.equal(genericSdkProfile.peripheral.manufacturerData, '3412A1B2');
});

test('device.test.mjs minimal/simple profiles validate: raw and compiled', () => {
  for (const [label, factory] of [['minimal', minimalProfile], ['simple', simpleProfile]]) {
    const raw = factory();
    assertValid(label + ' profile (raw)', raw);
    assertValid(label + ' profile (compiled)', compileProfile(raw).profile);
  }
  assertValid('simple profile with P1 linkState', { ...simpleProfile(), linkState: { retries: 0 } });
});

test('P1 DSL kitchen-sink profile validates and exercises all new syntax', () => {
  const profile = p1FeatureProfile();
  assertValid('P1 kitchen-sink profile', profile);

  const text = JSON.stringify(profile);
  for (const op of NUMERIC_OPS) assert.ok(text.includes('"' + op + '"'), 'coverage missing numeric op ' + op);
  for (const keyword of ['bits', 'if', 'then', 'else', 'now', 'random', '$relative', 'linkState', 'faults', 'fail']) {
    assert.ok(text.includes('"' + keyword + '"'), 'coverage missing P1 keyword ' + keyword);
  }
  assert.deepEqual(
    [...new Set(profile.behavior.rules.map((rule) => rule.on ?? 'write'))].sort(),
    ['connect', 'disconnect', 'read', 'subscribe', 'write']);
  const badRead = profile.behavior.rules.filter((rule) => rule.on === 'read' || rule.on === 'subscribe');
  assert.equal(badRead.every((rule) => typeof rule.characteristic === 'string'), true);
  for (const rule of profile.behavior.rules.filter((rule) => rule.on === 'connect' || rule.on === 'disconnect')) {
    assert.equal('characteristic' in rule, false);
  }

  const alias = p1AliasProfile();
  assertValid('P1 alias/legacy forms profile', alias);
  assertValid('P1 alias/legacy forms profile (compiled)', compileProfile(alias).profile);
  assertValid('P1 kitchen-sink profile (compiled)', compileProfile(profile).profile);
});

test('schema rejects structurally invalid DeviceProfile v3 documents', () => {
  const base = simpleProfile();
  assertValid('simple profile baseline', base);
  const char = (profile) => profile.gatt.services[0].characteristics[0];
  const rule = (patch) => {
    const profile = structuredClone(base);
    profile.behavior.rules.push({ name: 'invalid rule', characteristic: 'FFF0/FFF1', ...patch });
    return profile;
  };
  const stream = (patch) => {
    const profile = structuredClone(base);
    profile.behavior.streams.push({ id: 'invalid stream', characteristic: 'FFF0/FFF1', everyMs: 10, value: '00', ...patch });
    return profile;
  };

  const missingVersion = structuredClone(base);
  delete missingVersion.schemaVersion;
  assertInvalid('missing schemaVersion', missingVersion);
  assert.ok(validate.errors.some((error) => error.keyword === 'required' && error.params.missingProperty === 'schemaVersion'));

  const missingName = structuredClone(base);
  delete missingName.name;
  assertInvalid('missing name', missingName);

  assertInvalid('schemaVersion 2', { ...structuredClone(base), schemaVersion: 2 }, '/schemaVersion');
  assertInvalid('id with uppercase/spaces', { ...structuredClone(base), id: 'Bad ID' }, '/id');
  assertInvalid('empty name', { ...structuredClone(base), name: '' }, '/name');
  assertInvalid('state array', { ...structuredClone(base), state: [] }, '/state');
  assertInvalid('state top-level link. key reserved for linkState', (() => { const p = structuredClone(base); p.state = { 'link.x': 1 }; return p; })(), '/state');
  assertInvalid('linkState array', { ...structuredClone(base), linkState: [] }, '/linkState');
  assertInvalid('unknown top-level property', { ...structuredClone(base), extraField: true });

  const mtu = structuredClone(base); mtu.options = { mtu: 22 };
  assertInvalid('options.mtu below 23', mtu, '/options/mtu');
  const writeLength = structuredClone(base); writeLength.options = { maxWriteLength: 8193 };
  assertInvalid('options.maxWriteLength above 8192', writeLength, '/options/maxWriteLength');
  const pairing = structuredClone(base); pairing.options = { pairing: 'optional' };
  assertInvalid('options.pairing unknown', pairing, '/options/pairing');

  const noAddress = structuredClone(base); delete noAddress.peripheral.address;
  assertInvalid('peripheral missing address', noAddress, '/peripheral');
  const badAddress = structuredClone(base); badAddress.peripheral.address = '02:00:00:00:00';
  assertInvalid('bad MAC address', badAddress, '/peripheral/address');
  const rssi = structuredClone(base); rssi.peripheral.rssi = 21;
  assertInvalid('peripheral.rssi out of range', rssi, '/peripheral/rssi');
  const chunk = structuredClone(base); chunk.peripheral.chunkSize = 0;
  assertInvalid('peripheral.chunkSize 0', chunk, '/peripheral/chunkSize');
  const appearance = structuredClone(base); appearance.peripheral.appearance = 65536;
  assertInvalid('peripheral.appearance out of range', appearance, '/peripheral/appearance');
  const serviceData = structuredClone(base); serviceData.peripheral.serviceData = [{ uuid: '180F' }];
  assertInvalid('serviceData item missing hex', serviceData, '/peripheral/serviceData/0');

  assertInvalid('characteristic properties empty', (() => { const p = structuredClone(base); char(p).properties = []; return p; })(), '/characteristics/0/properties');
  assertInvalid('characteristic unknown property', (() => { const p = structuredClone(base); char(p).properties = ['read', 'fast']; return p; })(), '/characteristics/0/properties');
  assertInvalid('characteristic duplicate property', (() => { const p = structuredClone(base); char(p).properties = ['read', 'read']; return p; })(), '/characteristics/0/properties');
  assertInvalid('characteristic missing properties', (() => { const p = structuredClone(base); delete char(p).properties; return p; })(), '/characteristics/0');

  assertInvalid('fault status 0', (() => { const p = structuredClone(base); char(p).faults = { read: 0 }; return p; })(), '/faults/read');
  assertInvalid('fault status 256', (() => { const p = structuredClone(base); char(p).faults = { write: 256 }; return p; })(), '/faults/write');
  assertInvalid('fault object status 300', (() => { const p = structuredClone(base); char(p).faults = { subscribe: { status: 300 } }; return p; })(), '/faults/subscribe');
  assertInvalid('fault times 0', (() => { const p = structuredClone(base); char(p).faults = { read: { status: 2, times: 0 } }; return p; })(), '/faults/read');
  assertInvalid('fault unknown field', (() => { const p = structuredClone(base); char(p).faults = { read: { status: 2, extra: true } }; return p; })(), '/faults/read');
  assertInvalid('fault unknown action', (() => { const p = structuredClone(base); char(p).faults = { explode: 2 }; return p; })(), '/faults');
  assertInvalid('descriptor missing uuid', (() => { const p = structuredClone(base); char(p).descriptors = [{ value: '00' }]; return p; })(), '/descriptors/0');
  assertInvalid('descriptor readable not boolean', (() => { const p = structuredClone(base); char(p).descriptors = [{ uuid: '2901', readable: 'yes' }]; return p; })(), '/descriptors/0/readable');

  assertInvalid('rule on unknown trigger', rule({ on: 'timer' }), '/behavior/rules/0/on');
  assertInvalid('rule fail status 0', rule({ fail: { status: 0 } }), '/behavior/rules/0/fail/status');
  assertInvalid('rule fail empty message', rule({ fail: { status: 5, message: '   ' } }), '/behavior/rules/0/fail/message');
  assertInvalid('rule match hex garbage', rule({ match: { type: 'hex', value: 'zz' } }), '/behavior/rules/0/match');
  assertInvalid('rule match json empty', rule({ match: { type: 'json', value: {} } }), '/behavior/rules/0/match');
  assertInvalid('rule match unknown type', rule({ match: { type: 'regex', value: '.*' } }), '/behavior/rules/0/match');
  assertInvalid('rule notify missing value', rule({ notify: [{ characteristic: 'FFF0/FFF1' }] }), '/behavior/rules/0/notify');

  assertInvalid('stream everyMs 0', stream({ everyMs: 0 }), '/behavior/streams/0/everyMs');
  assertInvalid('stream unknown start', stream({ start: 'timer' }), '/behavior/streams/0/start');
  assertInvalid('stream missing characteristic', (() => { const p = structuredClone(base); p.behavior.streams.push({ id: 's', everyMs: 10, value: '00' }); return p; })(), '/behavior/streams/0');
  assertInvalid('stream value invalid', stream({ value: { bytes: [{ q8: 'state.value' }] } }), '/behavior/streams/0/value');

  assertInvalid('characteristic value hex garbage', (() => { const p = structuredClone(base); char(p).value = 'zz'; return p; })(), '/characteristics/0/value');
  assertInvalid('characteristic value bytes 256', (() => { const p = structuredClone(base); char(p).value = { bytes: [256] }; return p; })(), '/characteristics/0/value');
  assertInvalid('characteristic value payload without offset', (() => { const p = structuredClone(base); char(p).value = { bytes: [{ u8: 'payload' }] }; return p; })(), '/characteristics/0/value');
  assertInvalid('characteristic value payload false', (() => { const p = structuredClone(base); char(p).value = { payload: false }; return p; })(), '/characteristics/0/value');
  assertInvalid('descriptor read wrong type', (() => { const p = structuredClone(base); char(p).descriptors = [{ uuid: '2901', read: 5 }]; return p; })(), '/descriptors/0/read');
});

test('schema rejects invalid P1 expressions (relative arithmetic, bits, if, now, random)', () => {
  const withSet = (spec) => {
    const profile = simpleProfile();
    profile.behavior.rules.push({ name: 'set rule', characteristic: 'FFF0/FFF1', set: { value: spec } });
    return profile;
  };
  const setPath = '/behavior/rules/0/set/value';

  assertValid('valid legacy relative set', withSet({ add: 1, mod: 256 }));
  assertValid('valid $relative set', withSet({ $relative: { add: 1, min: 0, max: 10 } }));
  assertValid('valid bits set', withSet({ bits: 'state.value', bitOffset: 0, width: 4 }));
  assertValid('valid if/then/else set', withSet({ if: { state: 'value', equals: 1 }, then: 2, else: 3 }));
  assertValid('valid now set', withSet({ now: true, offset: 0, mod: 1000 }));
  assertValid('valid random set', withSet({ random: { min: 0, max: 5 } }));

  const invalidSets = [
    ['relative add not integer', { add: '1' }],
    ['relative add non-integer number', { add: 1.5 }],
    ['relative mod 0', { add: 1, mod: 0 }],
    ['relative mod with min', { add: 1, mod: 2, min: 0 }],
    ['relative $relative add non-integer', { $relative: { add: 1.5 } }],
    ['relative $relative unknown field', { $relative: { add: 1, extra: 2 } }],
    ['relative $relative not object', { $relative: 5 }],
    ['relative $relative plus legacy add', { $relative: { add: 1 }, add: 2 }],
    ['relative add beyond safe integer', { add: 1, max: 9007199254740992 }],
    ['numeric payload missing offset', { u8: 'payload' }],
    ['numeric state with offset', { i8: 'state.value', offset: 0 }],
    ['numeric unknown source', { u8: 'bogus' }],
    ['numeric two ops', { u8: 'state.value', u16le: 'state.value' }],
    ['bits width 0', { bits: 'state.value', width: 0 }],
    ['bits width 33', { bits: 'state.value', width: 33 }],
    ['bits bitOffset 8', { bits: 'state.value', width: 4, bitOffset: 8 }],
    ['bits payload missing offset', { bits: 'payload', width: 4 }],
    ['bits state with offset', { bits: 'state.value', width: 4, offset: 0 }],
    ['bits invalid source', { bits: 'bogus', width: 4 }],
    ['bits prototype path', { bits: 'state.__proto__', width: 4 }],
    ['if missing else', { if: { state: 'value', equals: 1 }, then: 1 }],
    ['if missing then', { if: { state: 'value', equals: 1 }, else: 1 }],
    ['if missing comparison', { if: { state: 'value' }, then: 1, else: 2 }],
    ['if two comparisons', { if: { state: 'value', equals: 1, gt: 2 }, then: 1, else: 2 }],
    ['if state and link', { if: { state: 'value', link: 'value', equals: 1 }, then: 1, else: 2 }],
    ['if numeric comparison string', { if: { state: 'value', gt: '5' }, then: 1, else: 2 }],
    ['if extra field', { if: { state: 'value', equals: 1 }, then: 1, else: 2, extra: 3 }],
    ['if condition extra field', { if: { state: 'value', equals: 1, extra: 1 }, then: 1, else: 2 }],
    ['now false', { now: false }],
    ['now mod 0', { now: true, mod: 0 }],
    ['now offset float', { now: true, offset: 1.5 }],
    ['now extra field', { now: true, extra: 1 }],
    ['random missing max', { random: { min: 1 } }],
    ['random non-integer min', { random: { min: 1.5, max: 2 } }],
    ['random extra field', { random: { min: 1, max: 2, step: 1 } }],
    ['random not object', { random: 5 }],
    ['state copy with extra field', { state: 'value', link: 'value' }],
    ['state path empty segment', { state: 'a..b' }],
    ['state path prototype', { state: '__proto__.x' }],
    ['link copy non-string', { link: 5 }],
    ['ascii payload missing offset', { ascii: 'payload' }],
  ];
  for (const [label, spec] of invalidSets) assertInvalid(label, withSet(spec), setPath);

  assertInvalid('invalid $relative inside nested if branch', withSet(
    { if: { state: 'value', equals: 1 }, then: 1, else: { $relative: { add: 1.5 } } }), setPath);
  assertInvalid('invalid numeric op inside stream set', (() => {
    const profile = simpleProfile();
    profile.behavior.streams.push({ id: 's', characteristic: 'FFF0/FFF1', everyMs: 10, value: '00', set: { value: { add: 'x' } } });
    return profile;
  })(), '/behavior/streams/0/set/value');
});

export { p1FeatureProfile, p1AliasProfile, simpleProfile, minimalProfile };
