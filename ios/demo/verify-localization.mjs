#!/usr/bin/env node
// Static audit for the iOS Demo in-code localization (ios/demo).
//
// Checks:
//   1. The English and Simplified Chinese catalogs in Shared/DemoLocalization.m
//      have identical keys and identical {placeholder} sets.
//   2. Every catalog key is referenced, and every literal key lookup exists.
//   3. Chinese (Han) characters exist only inside the zh-Hans catalog block
//      or comments. Source code and the English catalog stay Chinese-free.
//   4. The English catalog has no Han characters (English is the fallback).
//
// Usage: node ios/demo/verify-localization.mjs

import { readFileSync, readdirSync } from 'node:fs';
import { dirname, extname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(fileURLToPath(import.meta.url));
const localizationPath = join(root, 'Shared', 'DemoLocalization.m');
const sourceDirs = ['Shared', 'BLE2WiFiDemo', 'BLE2WiFiObjCDemo'];
const sourceExtensions = new Set(['.swift', '.m', '.h']);
const failures = [];
const fail = (message) => failures.push(message);
const han = /\p{Script=Han}/u;

function walk(dir) {
  const files = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const file = join(dir, entry.name);
    if (entry.isDirectory()) files.push(...walk(file));
    else if (sourceExtensions.has(extname(entry.name))) files.push(file);
  }
  return files;
}

const sourceFiles = sourceDirs.flatMap((dir) => walk(join(root, dir))).sort();
const sourceTexts = new Map(sourceFiles.map((file) => [file, readFileSync(file, 'utf8')]));
const localization = sourceTexts.get(localizationPath);
if (!localization) {
  console.error('missing ' + relative(root, localizationPath));
  process.exit(1);
}

function block(text, begin, end) {
  const start = text.indexOf(begin);
  const finish = text.indexOf(end);
  if (start < 0 || finish < 0 || finish <= start) throw new Error('catalog block not found: ' + begin);
  return text.slice(start + begin.length, finish);
}

function unescape(value) {
  const simple = { n: '\n', r: '\r', t: '\t', '"': '"', '\\': '\\' };
  return value.replace(/\\(u[0-9a-fA-F]{4}|[nrt"\\])/g, (_, token) => {
    if (token[0] === 'u') return String.fromCharCode(parseInt(token.slice(1), 16));
    return simple[token] ?? token;
  });
}

function parseCatalog(name, text) {
  const entries = [...text.matchAll(/^\s*@"((?:\\.|[^"\\])*)"\s*:\s*@"((?:\\.|[^"\\])*)"\s*,?\s*$/gm)];
  const catalog = new Map();
  let duplicate = 0;
  for (const match of entries) {
    const key = unescape(match[1]);
    if (catalog.has(key)) duplicate += 1;
    catalog.set(key, unescape(match[2]));
  }
  if (duplicate) fail(`${name} catalog has ${duplicate} duplicate key(s)`);
  return catalog;
}

const enBlock = block(localization, '// BEGIN en strings', '// END en strings');
const zhBlock = block(localization, '// BEGIN zh-Hans strings', '// END zh-Hans strings');
const en = parseCatalog('en', enBlock);
const zh = parseCatalog('zh-Hans', zhBlock);

// 1. Key parity and placeholder parity.
for (const key of en.keys()) if (!zh.has(key)) fail('missing zh-Hans key: ' + key);
for (const key of zh.keys()) if (!en.has(key)) fail('missing en key: ' + key);
const placeholders = (value) => [...value.matchAll(/\{([a-zA-Z0-9_]+)\}/g)].map((match) => match[1]).sort().join(',');
for (const [key, value] of en) {
  if (!zh.has(key)) continue;
  if (placeholders(value) !== placeholders(zh.get(key))) fail(`placeholder mismatch for ${key}: {${placeholders(value)}} vs {${placeholders(zh.get(key))}}`);
}

// 2. Key usage (string literals other than the catalog itself).
const otherFiles = sourceFiles.filter((file) => file !== localizationPath);
const otherText = otherFiles.map((file) => sourceTexts.get(file)).join('\n');
const literalKeys = new Set();
for (const file of otherFiles) {
  const text = sourceTexts.get(file);
  for (const match of text.matchAll(/DemoLocalization\s*\.\s*text\(forKey:\s*"([^"]+)"/g)) literalKeys.add(match[1]);
  for (const match of text.matchAll(/\[DemoLocalization\s+textForKey:@\"([^\"]+)\"/g)) literalKeys.add(match[1]);
  for (const match of text.matchAll(/\"([a-z][a-zA-Z0-9]*(?:\.[a-zA-Z0-9]+)+)\"/g)) literalKeys.add(match[1]);
}
for (const key of literalKeys) if (!en.has(key)) fail('unknown localization key literal: ' + key);
for (const key of en.keys()) {
  if (!otherText.includes('"' + key + '"')) fail('catalog key is never referenced: ' + key);
}

// 3. Han characters: remove the allowed zh-Hans block, then strip comments and inspect code.
function stripComments(text) {
  let out = '';
  let index = 0;
  let state = 'code';
  let quote = '\0';
  while (index < text.length) {
    const ch = text[index];
    const next = text[index + 1];
    if (state === 'line') {
      if (ch === '\n') { state = 'code'; out += ch; }
      index += 1;
      continue;
    }
    if (state === 'block') {
      if (ch === '*' && next === '/') { state = 'code'; index += 2; }
      else { if (ch === '\n') out += ch; index += 1; }
      continue;
    }
    if (state === 'string') {
      out += ch;
      if (ch === '\\') { out += next ?? ''; index += 2; continue; }
      if (ch === quote) state = 'code';
      index += 1;
      continue;
    }
    if (ch === '/' && next === '/') { state = 'line'; index += 2; continue; }
    if (ch === '/' && next === '*') { state = 'block'; index += 2; continue; }
    if (ch === '"' || ch === "'") { state = 'string'; quote = ch; out += ch; index += 1; continue; }
    out += ch;
    index += 1;
  }
  return out;
}

const zhStart = localization.indexOf('// BEGIN zh-Hans strings');
const zhEnd = localization.indexOf('// END zh-Hans strings') + '// END zh-Hans strings'.length;
for (const file of sourceFiles) {
  let text = sourceTexts.get(file);
  if (file === localizationPath) text = text.slice(0, zhStart) + text.slice(zhEnd);
  const code = stripComments(text);
  const match = han.exec(code);
  if (match) {
    const line = code.slice(0, match.index).split('\n').length;
    fail(`${relative(root, file)} has Han text outside the zh-Hans catalog/comments (code line ${line})`);
  }
}
for (const [key, value] of en) if (han.test(value)) fail('English catalog value contains Han characters: ' + key);

// 4. Report.
const zhCount = en.size;
const enCount = zh.size;
const hanInZh = [...zhBlock].filter((ch) => han.test(ch)).length;
if (failures.length) {
  console.error('iOS Demo localization audit FAILED:');
  for (const message of failures) console.error('  - ' + message);
  process.exit(1);
}
console.log('iOS Demo localization audit OK');
console.log(`  catalog keys: en=${enCount}, zh-Hans=${zhCount} (parity OK, placeholders OK)`);
console.log(`  referenced keys: ${literalKeys.size} distinct literals, all defined; no unused catalog keys`);
console.log(`  Han characters allowed: zh-Hans catalog only (${hanInZh} chars); source code/comments and English catalog are Chinese-free`);
console.log(`  scanned ${sourceFiles.length} source files under ${sourceDirs.join(', ')}`);
