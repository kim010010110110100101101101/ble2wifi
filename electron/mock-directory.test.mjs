import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { compileDesktopMock } from './mock-text.mjs';

const code = readFileSync(new URL('./ui/mock-directory.js', import.meta.url), 'utf8');
const move = runInNewContext(`${code}\nmoveMockText`, { TextEncoder });
const manual = (name, rules = []) => ({ name, matchType: 'text', responseTypes: ['text'], rules });
const rule = (name, response) => ({ name, request: 'PING', responses: [response] });
const file = (name, response) => ({ name, text: `[BASIC SETTING]\n[COMMAND]\nReq: 01\nAns: ${response}\n` });
const location = (path, index = -1, after = false) => ({ path, index, after });
const compile = (groups) => compileDesktopMock(JSON.stringify({ groups }));

test('moving and reordering rules updates matching priority, and keeps the rule content', () => {
  const first = rule('first', 'A');
  const second = rule('second', 'B');
  const groups = [{ ...manual('Root', [first, second]), children: [{ name: 'Child', rules: [] }] }];
  const matched = () => compile(groups).match(Buffer.from('PING')).name;
  assert.equal(matched(), 'first');
  move(groups, location([0], 0), location([0], 1, true));
  assert.equal(matched(), 'second');
  assert.equal(move(groups, location([0], 1), location([0], 0, true)), null);
  const moved = move(groups, location([0], 0), location([0, 0]));
  assert.equal(moved.index, 0);
  assert.equal(groups[0].children[0].rules[0], second);
  assert.equal(matched(), 'first');
});

test('rules can move across compatible root formats without being reinterpreted', () => {
  const entry = rule('one', 'AB');
  const groups = [manual('Source', [entry]), { ...manual('Target'), responseTypes: ['text', 'hex'] }];
  move(groups, location([0], 0), location([1]));
  assert.equal(groups[1].rules[0], entry);
  groups[0].responseTypes = ['hex'];
  assert.throws(() => move(groups, location([1], 0), location([0])), /响应格式不同/);
  assert.equal(groups[1].rules[0], entry);
  assert.equal(groups[0].rules.length, 0);
});

test('tooling files preserve root activation within a tree and repair it across roots', () => {
  const current = file('current.txt', '10');
  const fallback = file('fallback.txt', '20');
  const groups = [{ ...manual('Source'), matchType: 'hex', responseTypes: ['hex'], files: [current, fallback],
    activeFile: current.name, children: [{ name: 'Child', rules: [] }] }, manual('Empty')];
  move(groups, location([0], 0), location([0, 0]));
  assert.equal(groups[0].activeFile, current.name);
  assert.equal(compile(groups).match(Buffer.from([1])).name, current.name);
  move(groups, location([0, 0], 0), location([1]));
  assert.equal(groups[0].activeFile, fallback.name);
  assert.equal(groups[0].children[0].files, undefined);
  assert.equal(groups[1].matchType, 'hex');
  assert.equal(groups[1].activeFile, current.name);
  assert.equal(groups[1].files[0], current);
  assert.equal(compile(groups).match(Buffer.from([1])).name, fallback.name);
  move(groups, location([0], 0), location([1]));
  assert.equal(groups[0].activeFile, undefined);
  assert.equal(groups[1].activeFile, current.name);
  assert.equal(compile(groups).match(Buffer.from([1])).name, current.name);
});

test('conflicting file names, incompatible destinations, and file limits do not mutate drafts', () => {
  const source = { ...manual('Source'), matchType: 'hex', responseTypes: ['hex'],
    files: [file('current.txt', '10')], activeFile: 'current.txt' };
  const target = { ...source, name: 'Target', files: [file('current.txt', '20')] };
  const groups = [source, target, manual('Manual', [rule('text', 'OK')])];
  let before = JSON.stringify(groups);
  assert.throws(() => move(groups, location([0], 0), location([1])), /同名/);
  assert.throws(() => move(groups, location([0], 0), location([2])), /Hex/);
  assert.equal(JSON.stringify(groups), before);
  target.files = Array.from({ length: 32 }, (_, index) => file(`file-${index}.txt`, '20'));
  target.activeFile = target.files[0].name;
  before = JSON.stringify(groups);
  assert.throws(() => move(groups, location([0], 0), location([1])), /32 个文件上限/);
  assert.equal(JSON.stringify(groups), before);
});
