import { isDeepStrictEqual, TextDecoder } from 'node:util';
import { createScenario } from './scenario.mjs';

export const mockSourceLimit = 256 * 1024;
export const mockRuleLimit = 512;
export const mockResponseLimit = 16;
const decoder = new TextDecoder('utf-8', { fatal: true });
const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const typeLabels = { text: 'Text', hex: 'Hex', json: 'JSON' };

export function responseTypeAt(types, index) {
  return types[Math.min(index, types.length - 1)];
}

export function payloadBytes(type, value, maxBytes = 512, allowEmpty = false) {
  if (typeof value !== 'string' || value.length > maxBytes * 8) throw new Error('数据必须是字符串或超过大小限制');
  let bytes;
  if (type === 'text') bytes = Buffer.from(value, 'utf8');
  else if (type === 'hex') {
    const hex = value.replace(/\s/g, '');
    if ((!hex && !allowEmpty) || !/^(?:[\da-f]{2})*$/i.test(hex)) throw new Error('Hex 必须由完整的十六进制字节组成');
    bytes = Buffer.from(hex, 'hex');
  } else throw new Error('数据类型必须是 text 或 hex');
  if (!bytes.length && !allowEmpty || bytes.length > maxBytes) throw new Error(`数据必须为 ${allowEmpty ? 0 : 1}–${maxBytes} 字节`);
  return bytes;
}

export function compileHexMatch(value, maxBytes = 512, allowEmpty = false) {
  if (typeof value !== 'string' || value.length > maxBytes * 8) throw new Error('Hex 请求超过大小限制');
  const hex = value.replace(/\s/g, '').toUpperCase();
  if (!/^(?:[\dA-F]{2}|\?\?)*(?:\*\*)?$/.test(hex)) {
    throw new Error('Hex 请求需为完整字节，可用 ?? 忽略一个字节，末尾 ** 匹配任意长度尾部');
  }
  const prefix = hex.endsWith('**');
  const tokens = (prefix ? hex.slice(0, -2) : hex).match(/../g) ?? [];
  if ((!tokens.length && !allowEmpty) || tokens.length > maxBytes) throw new Error(`Hex 请求需要 ${allowEmpty ? 0 : 1}–${maxBytes} 字节`);
  const fixed = tokens.flatMap((token, index) => token === '??' ? [] : [[index, Number.parseInt(token, 16)]]);
  if ((prefix || tokens.includes('??')) && !fixed.length) throw new Error('Hex 通配请求至少需要一个固定字节');
  const normalized = [...tokens, ...(prefix ? ['**'] : [])].join(' ');
  if (!prefix && fixed.length === tokens.length) {
    const expected = Buffer.from(hex, 'hex');
    return { value: normalized, matches: (bytes) => bytes.equals(expected) };
  }
  return { value: normalized, matches: (bytes) => (prefix ? bytes.length >= tokens.length : bytes.length === tokens.length) &&
    bytes.length <= maxBytes && fixed.every(([index, byte]) => bytes[index] === byte) };
}

function objectFromBytes(bytes) {
  try {
    const value = JSON.parse(decoder.decode(bytes));
    return isObject(value) ? value : null;
  } catch { return null; }
}

export function parseMock(source, maxSourceLength = mockSourceLimit) {
  if (typeof source !== 'string' || source.length > maxSourceLength) throw new Error('Mock 规则文本太长');
  let data;
  try { data = JSON.parse(source); }
  catch (error) { throw new Error(`Mock JSON 格式错误：${error.message}`); }
  if (!Array.isArray(data) && !Array.isArray(data?.groups)) throw new Error('需要 groups 分组或旧版规则数组');
  return data;
}

function flattenGroups(groups) {
  if (groups.length > mockRuleLimit) throw new Error(`最多 ${mockRuleLimit} 个分组`);
  const rules = [];
  for (const [index, group] of groups.entries()) {
    const label = `分组 ${index + 1}`;
    if (!isObject(group) || typeof group.name !== 'string' || !group.name.trim() || group.name.length > 64) {
      throw new Error(`${label}的名称必须为 1–64 个字符`);
    }
    const { matchType, responseTypes } = group;
    if (typeof matchType !== 'string' || !Object.hasOwn(typeLabels, matchType) ||
        !Array.isArray(responseTypes) || !responseTypes.length ||
        responseTypes.length > mockResponseLimit || responseTypes.some((type) => type !== 'text' && type !== 'hex')) {
      throw new Error(`${label}的匹配类型或响应格式无效`);
    }
    if (!Array.isArray(group.rules) || rules.length + group.rules.length > mockRuleLimit) {
      throw new Error(`${label}需要 rules 数组，合计最多 ${mockRuleLimit} 条规则`);
    }
    for (const rule of group.rules) {
      if (!isObject(rule) || !Array.isArray(rule.responses) || (!rule.responses.length && !rule.noResponse) || rule.responses.length > mockResponseLimit) {
        throw new Error(`${label}中的规则需要 1–${mockResponseLimit} 条响应`);
      }
      rules.push({ ...rule, match: { type: matchType, value: rule.request },
        responses: rule.responses.map((value, position) => ({ type: responseTypeAt(responseTypes, position), value })) });
    }
  }
  return rules;
}

export function groupMock(source, options = {}) {
  const data = parseMock(source, options.maxSourceLength);
  if (!Array.isArray(data)) return data;
  const groups = [];
  const names = new Map();
  for (const { name, match, response, responses, ...metadata } of data) {
    const replies = responses ?? [response];
    const responseTypes = replies.length ? replies.map(({ type }) => type) : [match.type === 'hex' ? 'hex' : 'text'];
    while (responseTypes.length > 1 && responseTypes.at(-1) === responseTypes.at(-2)) responseTypes.pop();
    let group = groups.at(-1);
    if (!group || group.matchType !== match.type || !isDeepStrictEqual(group.responseTypes, responseTypes)) {
      const base = `${typeLabels[match.type]} → ${responseTypes.map((type) => typeLabels[type]).join('/').slice(0, 44)}`;
      const ordinal = (names.get(base) ?? 0) + 1;
      names.set(base, ordinal);
      group = { name: ordinal === 1 ? base : `${base} ${ordinal}`, matchType: match.type, responseTypes, rules: [] };
      groups.push(group);
    }
    group.rules.push({ ...metadata, name, request: match.value, responses: replies.map(({ value }) => value) });
  }
  return { groups };
}

export function compileMock(source, { maxPayloadBytes = 512, maxResponsePayloadBytes = maxPayloadBytes,
  maxSourceLength = mockSourceLimit, maxRules = mockRuleLimit, allowEmpty = false } = {}) {
  const data = parseMock(source, maxSourceLength);
  const rules = Array.isArray(data) ? data : flattenGroups(data.groups);
  if (rules.length > maxRules) throw new Error(`最多 ${maxRules} 条规则`);
  const compiled = rules.map((rule, index) => {
    try {
      const { name, match, response, responses, when, nextState, delayMs, noResponse } = rule;
      if (typeof name !== 'string' || !name.trim() || name.length > 64) throw new Error('name 必须为 1–64 个字符');
      if (!isObject(match)) throw new Error('需要 match 对象');
      if (response !== undefined && responses !== undefined) throw new Error('response 和 responses 只能使用其中一个');
      const replies = responses === undefined ? [response] : responses;
      if (!Array.isArray(replies) || (!replies.length && !noResponse) || replies.length > mockResponseLimit || !replies.every(isObject)) {
        throw new Error(`需要 1–${mockResponseLimit} 条响应`);
      }
      if (noResponse !== undefined && typeof noResponse !== 'boolean') throw new Error('noResponse 必须为布尔值');
      if (noResponse && replies.length) throw new Error('无响应规则不能包含响应指令体');
      for (const value of [when, nextState]) if (value !== undefined && (typeof value !== 'string' || !value || value.length > 64)) throw new Error('状态名称必须为 1–64 个字符');
      if (delayMs !== undefined && (!Number.isInteger(delayMs) || delayMs < 0 || delayMs > 60000)) throw new Error('响应延迟必须为 0–60000 毫秒');
      const values = replies.map((reply) => payloadBytes(reply.type, reply.value, maxResponsePayloadBytes, allowEmpty).toString('base64'));
      const entry = { name, values, when, nextState, delayMs };
      if (match.type === 'json') {
        if (!isObject(match.value) || !Object.keys(match.value).length) throw new Error('json match.value 必须是非空对象');
        payloadBytes('text', JSON.stringify(match.value), maxPayloadBytes);
        const fields = Object.entries(match.value);
        return { ...entry, matches(bytes) {
          const json = objectFromBytes(bytes);
          return json && fields.every(([key, value]) => Object.hasOwn(json, key) && isDeepStrictEqual(json[key], value));
        } };
      }
      if (match.type === 'hex') return { ...entry, matches: compileHexMatch(match.value, maxPayloadBytes, allowEmpty).matches };
      const expected = payloadBytes(match.type, match.value, maxPayloadBytes, allowEmpty);
      return { ...entry, matches: (bytes) => bytes.equals(expected) };
    } catch (error) { throw new Error(`规则 ${index + 1}：${error.message}`); }
  });
  return {
    count: compiled.length, entries: compiled,
    createSession: (options) => createScenario(compiled, options),
    match(bytes) {
      for (const { name, values, matches, when } of compiled) {
        if (!when && matches(bytes)) return { name, values };
      }
      return null;
    },
  };
}
