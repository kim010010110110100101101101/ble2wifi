import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { compileDesktopMock, exportMock, importMock } from './mock-text.mjs';

const fixture = JSON.parse(readFileSync(new URL('./project-vci-example.json', import.meta.url), 'utf8'));
const configWith = (request, response, rules) => ({ ...structuredClone(fixture),
  protocol: { name: 'Independent directions', maxFrameLength: 4096, request, response },
  groups: [{ name: 'Bodies', matchType: 'hex', responseTypes: ['hex'], rules }] });
const layout = (bytes) => [{ name: 'length', type: 'length', bytes }, { name: 'body', type: 'body' }];

test('long request and short response use separate directional limits in JSON, preview and TXT import', () => {
  const request = 'AB'.repeat(700);
  const config = configWith(layout(2), layout(1), [{ name: 'long request', request, responses: ['10'] }]);
  const compiled = compileDesktopMock(JSON.stringify(config));
  assert.equal(compiled.createSession().handle(Buffer.from(request, 'hex')).values[0], 'EA==');
  const { groups, ...context } = config;
  const imported = importMock('text', `[COMMAND]\nReq: ${request}\nAns: 10\n`, 'body.txt', context);
  assert.equal(imported.groups[0].rules[0].request.replaceAll(' ', ''), request);
  assert.throws(() => compileDesktopMock(JSON.stringify({ ...config, groups: [{ ...groups[0], rules: [{ name: 'too long', request: '01', responses: ['AB'.repeat(256)] }] }] })), /255/);
});

test('short request and long response can be compiled and exchanged as body-only TXT without losing project settings', () => {
  const response = 'CD'.repeat(700);
  const config = configWith(layout(1), layout(2), [{ name: 'long response', request: '01', responses: [response] }]);
  const source = JSON.stringify(config);
  const compiled = compileDesktopMock(source);
  assert.equal(Buffer.from(compiled.createSession().handle(Buffer.from([1])).values[0], 'base64').length, 700);
  assert.throws(() => exportMock('text', source), /JSON/);
  const text = exportMock('text', source, { bodyOnly: true });
  const { groups, ...context } = config;
  const imported = importMock('text', text, 'bodies.txt', context);
  assert.equal(imported.groups[0].rules[0].responses[0].replaceAll(' ', ''), response);
  assert.deepEqual(JSON.parse(imported.source).protocol, config.protocol);
});

test('large body TXT exchanges retain every byte beyond the legacy 256 KiB source limit', () => {
  const config = structuredClone(fixture);
  config.protocol.maxFrameLength = 65536;
  const body = 'AB'.repeat(60000);
  config.groups[0].rules = [{ name: 'large', request: body, responses: [body, body] }];
  const text = exportMock('text', JSON.stringify(config), { bodyOnly: true });
  assert.ok(Buffer.byteLength(text) > 256 * 1024);
  const { groups, ...context } = config;
  const imported = importMock('text', text, 'large.txt', context);
  const result = compileDesktopMock(imported.source).createSession().handle(Buffer.from(body, 'hex'));
  assert.equal(result.values.length, 2);
  assert.equal(Buffer.from(result.values[1], 'base64').length, 60000);
});

test('state, delays and intentional silence survive TXT export/import and JSON backup', () => {
  const config = structuredClone(fixture);
  config.groups[0].rules = [
    { name: 'initialize', request: '01', responses: [], noResponse: true, when: 'start', nextState: 'ready' },
    { name: 'business', request: '02', responses: ['20'], when: 'ready', nextState: 'done', delayMs: 75 },
  ];
  const source = JSON.stringify(config);
  const { groups, ...context } = config;
  const imported = importMock('text', exportMock('text', source, { bodyOnly: true }), 'state.txt', context);
  assert.deepEqual(imported.groups, groups);
  const backedUp = importMock('json', exportMock('json', imported.source));
  assert.deepEqual(backedUp.settings, context);
  const session = compileDesktopMock(backedUp.source).createSession();
  assert.deepEqual(session.handle(Buffer.from([1])).values, []);
  const response = session.handle(Buffer.from([2]));
  assert.equal(response.delayMs, 75);
  assert.equal(response.state, 'done');
});

test('UTF-16 big-endian and GB18030 body files preserve non-ASCII names and literal response bytes', () => {
  const text = '[COMMAND]\nGroup: "测试"\nMatch: HEX\nResponse: HEX\nName: "测试"\nReq: 01\nAns: 10\n';
  const utf16 = Buffer.from(text, 'utf16le'); utf16.swap16();
  const imported = importMock('text', Buffer.concat([Buffer.from([0xfe, 0xff]), utf16]));
  assert.equal(imported.groups[0].name, '测试');
  const gb = Buffer.from('[COMMAND]\nGroup: "', 'ascii');
  const input = Buffer.concat([gb, Buffer.from([0xb2, 0xe2, 0xca, 0xd4]), Buffer.from('"\nMatch: HEX\nResponse: HEX\nName: "rule"\nReq: 01\nAns: 10\n')]);
  assert.equal(importMock('text', input).groups[0].name, '测试');
  assert.deepEqual(compileDesktopMock(imported.source).match(Buffer.from([1])).values, ['EA==']);
});

test('two projects can reuse a body with different framing and checksum rules without configuration leakage', () => {
  const first = structuredClone(fixture);
  first.groups[0].rules = [{ name: 'one', request: '01', responses: ['10'] }];
  const second = configWith([{ name: 'header', type: 'literal', hex: 'A5' }, { name: 'length', type: 'length', bytes: 1 },
    { name: 'body', type: 'body' }, { name: 'crc', type: 'checksum', algorithm: 'sum8', from: 'body' },
    { name: 'end', type: 'literal', hex: '0D0A' }], undefined, [{ name: 'two', request: '01', responses: ['20'] }]);
  second.protocol.response = structuredClone(second.protocol.request);
  const a = compileDesktopMock(JSON.stringify(first));
  const b = compileDesktopMock(JSON.stringify(second));
  assert.equal(a.createSession().handle(Buffer.from([1])).values[0], 'EA==');
  assert.equal(b.createSession().handle(Buffer.from([1])).values[0], 'IA==');
  assert.deepEqual(b.codec.encode('response', Buffer.from([0x20])).wire, Buffer.from('a50120200d0a', 'hex'));
  assert.equal(a.codec.profile.name, fixture.protocol.name);
});
