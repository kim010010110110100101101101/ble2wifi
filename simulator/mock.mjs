import { isDeepStrictEqual, TextDecoder } from 'node:util';

export const mockSourceLimit = 256 * 1024;
export const mockRuleLimit = 512;
export const mockResponseLimit = 16;
const decoder = new TextDecoder('utf-8', { fatal: true });
const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const typeLabels = { text: '文本', hex: 'Hex', json: 'JSON' };

export function responseTypeAt(types, index) {
  return types[Math.min(index, types.length - 1)];
}

export function payloadBytes(type, value) {
  if (typeof value !== 'string' || value.length > 4096) throw new Error('数据必须是字符串');
  let bytes;
  if (type === 'text') bytes = Buffer.from(value, 'utf8');
  else if (type === 'hex') {
    const hex = value.replace(/\s/g, '');
    if (!/^(?:[\da-f]{2})+$/i.test(hex)) throw new Error('Hex 必须由完整的十六进制字节组成');
    bytes = Buffer.from(hex, 'hex');
  } else throw new Error('数据类型必须是 text 或 hex');
  if (!bytes.length || bytes.length > 512) throw new Error('数据必须为 1–512 字节');
  return bytes;
}

function objectFromBytes(bytes) {
  try {
    const value = JSON.parse(decoder.decode(bytes));
    return isObject(value) ? value : null;
  } catch { return null; }
}

export function parseMock(source) {
  if (typeof source !== 'string' || source.length > mockSourceLimit) throw new Error('Mock 规则文本太长');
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
      if (!isObject(rule) || !Array.isArray(rule.responses) || !rule.responses.length || rule.responses.length > mockResponseLimit) {
        throw new Error(`${label}中的规则需要 1–${mockResponseLimit} 条响应`);
      }
      rules.push({ name: rule.name, match: { type: matchType, value: rule.request },
        responses: rule.responses.map((value, position) => ({ type: responseTypeAt(responseTypes, position), value })) });
    }
  }
  return rules;
}

export function groupMock(source) {
  const data = parseMock(source);
  if (!Array.isArray(data)) return data;
  const groups = [];
  const names = new Map();
  for (const { name, match, response, responses } of data) {
    const replies = responses ?? [response];
    const responseTypes = replies.map(({ type }) => type);
    while (responseTypes.length > 1 && responseTypes.at(-1) === responseTypes.at(-2)) responseTypes.pop();
    let group = groups.at(-1);
    if (!group || group.matchType !== match.type || !isDeepStrictEqual(group.responseTypes, responseTypes)) {
      const base = `${typeLabels[match.type]} → ${responseTypes.map((type) => typeLabels[type]).join('/').slice(0, 44)}`;
      const ordinal = (names.get(base) ?? 0) + 1;
      names.set(base, ordinal);
      group = { name: ordinal === 1 ? base : `${base} ${ordinal}`, matchType: match.type, responseTypes, rules: [] };
      groups.push(group);
    }
    group.rules.push({ name, request: match.value, responses: replies.map(({ value }) => value) });
  }
  return { groups };
}

export function compileMock(source) {
  const data = parseMock(source);
  const rules = Array.isArray(data) ? data : flattenGroups(data.groups);
  if (rules.length > mockRuleLimit) throw new Error(`最多 ${mockRuleLimit} 条规则`);
  const compiled = rules.map((rule, index) => {
    try {
      const { name, match, response, responses } = rule;
      if (typeof name !== 'string' || !name.trim() || name.length > 64) throw new Error('name 必须为 1–64 个字符');
      if (!isObject(match)) throw new Error('需要 match 对象');
      if (response !== undefined && responses !== undefined) throw new Error('response 和 responses 只能使用其中一个');
      const replies = responses === undefined ? [response] : responses;
      if (!Array.isArray(replies) || !replies.length || replies.length > mockResponseLimit || !replies.every(isObject)) {
        throw new Error(`需要 1–${mockResponseLimit} 条响应`);
      }
      const values = replies.map((reply) => payloadBytes(reply.type, reply.value).toString('base64'));
      if (match.type === 'json') {
        if (!isObject(match.value) || !Object.keys(match.value).length) throw new Error('json match.value 必须是非空对象');
        payloadBytes('text', JSON.stringify(match.value));
        return { name, values, fields: Object.entries(match.value) };
      }
      return { name, values, expected: payloadBytes(match.type, match.value) };
    } catch (error) { throw new Error(`规则 ${index + 1}：${error.message}`); }
  });
  return {
    count: compiled.length,
    match(bytes) {
      let json;
      for (const { name, values, expected, fields } of compiled) {
        if (fields && json === undefined) json = objectFromBytes(bytes);
        if (expected ? bytes.equals(expected) : json && fields.every(([key, value]) =>
          Object.hasOwn(json, key) && isDeepStrictEqual(json[key], value))) return { name, values };
      }
      return null;
    },
  };
}
