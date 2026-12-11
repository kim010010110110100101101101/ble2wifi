import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { compileMock } from 'ble2wifi-simulator/mock.mjs';
import { compileDesktopMock, exportMock, importMock, importToolingGroup, mockGroupDepthLimit } from './mock-text.mjs';

test('generic fixture and JSON round trip preserve match types and ordered responses', () => {
  const fixture = readFileSync(new URL('./mock-examples.txt', import.meta.url));
  const { source } = importMock('text', fixture);
  const mock = compileMock(source);
  assert.deepEqual(mock.match(Buffer.from('PING')).values, ['UE9ORw==']);
  assert.deepEqual(mock.match(Buffer.from([0xaa, 0x10])).values, ['qhE=', 'qhIA']);
  assert.deepEqual(JSON.parse(importMock('text', exportMock('text', source)).source), JSON.parse(source));
  assert.deepEqual(JSON.parse(importMock('json', exportMock('json', source)).source), JSON.parse(source));
  const escaped = '[COMMAND]\r\nReq: TEXT " PING;# \\\\n"\r\nAns: TEXT "OK\\r\\n"';
  const literal = compileMock(importMock('text', escaped).source);
  assert.equal(Buffer.from(literal.match(Buffer.from(' PING;# \\n')).values[0], 'base64').toString(), 'OK\r\n');
});

test('legacy import retains the whole document and only replays unambiguous static commands', () => {
  const input = `[BASIC SETTING]\nDll_Name=ignored.dll\n[COMMAND]\nReq: 01\nAns: 10\nReq: 01\nAns: 10\nReq: 02\nAns: 20\nAns: MN 21\nReq: 03\nAns: 30\nReq: 03\nAns: 31\nReq: 04\nAns: 41\nAns: 42\n`;
  const blob = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(input, 'utf16le')]);
  const { source, groups, format } = importMock('text', blob, 'legacy.txt');
  assert.equal(format, 'json');
  assert.deepEqual(groups[0].files, [{ name: 'legacy.txt', text: input }]);
  assert.deepEqual(groups[0].rules, []);
  const mock = compileDesktopMock(source);
  assert.deepEqual(mock.tooling, [{ name: 'legacy.txt', count: 2, skipped: 1, duplicate: 1, conflict: 2 }]);
  assert.equal(mock.match(Buffer.from([0x02])), null);
  assert.equal(mock.match(Buffer.from([0x03])), null);
  assert.deepEqual(mock.match(Buffer.from([0x04])).values, ['QQ==', 'Qg==']);
  const { groups: draft } = importMock('json', source);
  const saved = compileDesktopMock(JSON.stringify({ version: 2, groups: draft }));
  assert.deepEqual(saved.tooling, mock.tooling);
  assert.deepEqual(saved.match(Buffer.from([0x04])).values, mock.match(Buffer.from([0x04])).values);
  assert.throws(() => compileDesktopMock(JSON.stringify({ version: 2, groups: draft, scenario: { mode: 'sequence' } })), /无法解析/);
  assert.throws(() => compileDesktopMock(JSON.stringify({ version: 2, groups })), /无法解析/);
  assert.throws(() => importMock('text', 'Req: 22\nAns: MN 33\n'), /第 2 行.*Hex/);
  assert.throws(() => importMock('text', 'Req: 22\n'), /第 1 行.*缺少 Ans/);
  assert.throws(() => importMock('text', '[COMMAND]\nAns: 22'), /第 2 行/);
});

test('request patterns survive TXT and JSON export and preserve fixed CAN address and service bytes', () => {
  const input = '[COMMAND]\nGroup: "CAN"\nMatch: HEX\nResponse: HEX\nName: "VIN"\nReq: 08 FC 00 03 22 F1 90 ?? ?? ?? ??\nAns: 62 F1 90 01\nName: "variable"\nReq: 21 18 02 02 **\nAns: 61 18 02 00';
  const { source } = importMock('text', input);
  for (const format of ['json', 'text']) {
    const restored = importMock(format, exportMock(format, source));
    const compiled = compileDesktopMock(restored.source);
    assert.equal(compiled.match(Buffer.from('08fc000322f190aabbccdd', 'hex')).name, 'VIN');
    assert.equal(compiled.match(Buffer.from('08fc010322f190aabbccdd', 'hex')), null);
    assert.equal(compiled.match(Buffer.from('21180202' + '55'.repeat(12), 'hex')).name, 'variable');
  }
  assert.throws(() => importMock('text', input.replace('62 F1 90 01', '62 F1 90 ??')), /Hex/);
});

test('tooling patterns work in legacy and strict files and keep explicit sequence transitions', () => {
  const text = '[BASIC SETTING]\n[COMMAND]\nReq: 22 F1 90 ??\nAns: 62 F1 90 00\nReq: 2E F1 90 **\nAns: 6E F1 90';
  const name = 'nested-folder/'.repeat(6) + 'masked.txt';
  for (const version of [undefined, 2]) {
    const config = { version, groups: [{ name: 'Tools', matchType: 'hex', responseTypes: ['hex'], rules: [],
      activeFile: name, files: [{ name, text }] }] };
    const compiled = compileDesktopMock(JSON.stringify(config));
    assert.ok(compiled.match(Buffer.from('22f190ff', 'hex')));
    assert.ok(compiled.match(Buffer.from('2ef190abcd', 'hex')));
    assert.equal(compiled.match(Buffer.from('22f191ff', 'hex')), null);
    config.scenario = { mode: 'sequence' };
    const session = compileDesktopMock(JSON.stringify(config)).createSession();
    assert.match(session.handle(Buffer.from('2ef19000', 'hex')).error, /步骤/);
    assert.equal(session.handle(Buffer.from('22f190aa', 'hex')).step, 0);
    assert.equal(session.handle(Buffer.from('2ef190', 'hex')).step, 1);
  }
});

test('grouped TXT and JSON retain named and empty groups and ordered mixed-encoding responses', () => {
  const groups = [
    { name: '分组: "状态"', matchType: 'json', responseTypes: ['text', 'hex'], rules: [
      { name: '查询状态', request: { cmd: 'status' }, responses: [' LEAD\r\n', 'AA 10', 'AA 12'] },
      { name: '查询设备', request: { cmd: 'device' }, responses: ['DEVICE', 'BB 10'] },
    ] },
    { name: '预留分组', matchType: 'hex', responseTypes: ['hex'], rules: [] },
  ];
  const source = JSON.stringify({ groups });
  for (const format of ['text', 'json']) {
    const imported = importMock(format, exportMock(format, source));
    assert.deepEqual(imported.groups, groups);
    assert.deepEqual(compileMock(imported.source).match(Buffer.from('{"cmd":"status"}')).values,
      [Buffer.from(' LEAD\r\n').toString('base64'), 'qhA=', 'qhI=']);
  }
  assert.throws(() => importMock('text', 'Group: 错误\nMatch: HEX\nResponse: HEX\nReq: AA\nAns: "OK"'), /第 5 行.*Hex/);
});

test('tooling batch import keeps each file intact and lets the active file select the response', () => {
  const file = (name, response) => ({ name, data: Buffer.from(`[BASIC SETTING]\r\n; metadata\r\n[COMMAND]\r\nReq: 01 02\r\nAns: ${response}\r\n`) });
  const files = [
    file('subfolder/first.txt', '10'),
    file('second.txt', '20'),
  ];
  const target = { name: 'Tools', matchType: 'text', responseTypes: ['text'], rules: [] };
  const { group, added } = importToolingGroup(target, files);
  assert.equal(added, 2);
  assert.equal(group.matchType, 'hex');
  assert.deepEqual(group.responseTypes, ['hex']);
  assert.deepEqual(group.rules, []);
  assert.deepEqual(group.files, files.map(({ name, data }) => ({ name, text: data.toString() })));
  const command = Buffer.from('0102', 'hex');
  const source = () => JSON.stringify({ groups: [group] });
  assert.deepEqual(compileDesktopMock(source()).match(command), { name: files[0].name, values: ['EA=='] });
  group.activeFile = files[1].name;
  assert.deepEqual(compileDesktopMock(source()).match(command), { name: files[1].name, values: ['IA=='] });
  assert.deepEqual(importMock('json', exportMock('json', source())).groups, [{
    ...group,
    files: group.files.map((file) => ({ ...file, toolingMode: 'legacy' })),
  }]);
  assert.throws(() => exportMock('text', source()), /JSON/);
  assert.deepEqual(importToolingGroup(group, files), { group, added: 0 });
  assert.throws(() => importToolingGroup(group, [file(files[0].name, 'FF')]), /同名/);
  assert.throws(() => importToolingGroup({ ...target, rules: [{ name: 'text', request: 'TEXT', responses: ['OK'] }] }, files), /Hex/);
});

test('a tooling file can replay more requests than the manual rule limit', () => {
  const body = Array.from({ length: 513 }, (_, index) => `Req: ${index.toString(16).padStart(4, '0')}\nAns: 01`).join('\n');
  const { source } = importMock('text', `[BASIC SETTING]\n[COMMAND]\n${body}`);
  const mock = compileDesktopMock(source);
  assert.equal(mock.count, 513);
  assert.deepEqual(mock.match(Buffer.from('0200', 'hex')).values, ['AQ==']);
});

test('nested rules inherit root formats and match in depth-first order', () => {
  const rule = (name, cmd, responses) => ({ name, request: { cmd }, responses });
  const root = {
    name: 'Root', matchType: 'json', responseTypes: ['hex', 'text'],
    rules: [rule('root first', 'status', ['00'])],
    children: [
      { name: 'Child', rules: [rule('child fallback', 'status', ['01'])], children: [
        { name: 'Grandchild', rules: [rule('grandchild first', 'info', ['AB', 'OK'])] },
      ] },
      { name: 'Sibling', rules: [rule('sibling fallback', 'info', ['FF'])] },
    ],
  };
  const source = () => JSON.stringify({ groups: [root] });
  const status = Buffer.from('{"cmd":"status","extra":true}');
  const info = Buffer.from('{"cmd":"info"}');
  const mock = compileDesktopMock(source());
  assert.equal(mock.count, 4);
  assert.equal(mock.match(status).name, 'root first');
  assert.deepEqual(mock.match(info), { name: 'grandchild first', values: ['qw==', 'T0s='] });
  assert.deepEqual(importMock('json', exportMock('json', source())).groups, [root]);
  assert.throws(() => exportMock('text', source()), /子分组.*JSON/);
  root.responseTypes = ['text'];
  assert.deepEqual(compileDesktopMock(source()).match(info).values, ['QUI=', 'T0s=']);
  root.children[0].matchType = 'hex';
  assert.throws(() => compileDesktopMock(source()), /必须继承一级分组/);
});

test('tooling uploads into nested folders share the active file and limits at the root', () => {
  const target = { name: 'Root', matchType: 'text', responseTypes: ['text'], rules: [],
    children: [{ name: 'Child', rules: [], children: [{ name: 'Grandchild', rules: [] }] }] };
  const file = (name, response) => ({ name, data: Buffer.from(`[BASIC SETTING]\n[COMMAND]\nReq: 01\nAns: ${response}\n`) });
  const { group } = importToolingGroup(target, [file('child.txt', '10')], [0, 0]);
  assert.equal(group.activeFile, 'child.txt');
  assert.equal(group.matchType, 'hex');
  assert.equal(group.files, undefined);
  assert.equal(group.children[0].children[0].files[0].name, 'child.txt');
  const { group: withTwoFiles } = importToolingGroup(group, [file('root.txt', '20')]);
  const source = () => JSON.stringify({ groups: [withTwoFiles] });
  const command = Buffer.from([1]);
  assert.deepEqual(compileDesktopMock(source()).match(command), { name: 'child.txt', values: ['EA=='] });
  withTwoFiles.activeFile = 'root.txt';
  assert.deepEqual(compileDesktopMock(source()).match(command), { name: 'root.txt', values: ['IA=='] });
  assert.throws(() => importToolingGroup(group, [file('child.txt', '30')]), /同名/);
  assert.throws(() => importToolingGroup(group, [file('root.txt', '20')], [1]), /目标子分组不存在/);
  const extra = Array.from({ length: 32 }, (_, index) => file(`file-${index}.txt`, '20'));
  assert.throws(() => importToolingGroup(group, extra), /合计最多 32/);
});

test('group depth and count limits apply to the whole directory', () => {
  const leaf = { name: 'Child', rules: [] };
  const deep = Array.from({ length: mockGroupDepthLimit }, (_, index) => index)
    .reduce((node) => ({ ...leaf, children: [node] }), leaf);
  const compile = (children) => compileDesktopMock(JSON.stringify({
    groups: [{ name: 'Root', matchType: 'text', responseTypes: ['text'], rules: [], children }],
  }));
  assert.throws(() => compile([deep]), /分组最多支持/);
  assert.throws(() => compile(Array.from({ length: 512 }, () => leaf)), /最多 512 个分组/);
});
