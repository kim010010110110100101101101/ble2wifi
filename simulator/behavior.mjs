// Declarative generic device behavior: streams + triggered rules (write/read/subscribe/connect/disconnect).
// No Legacy VCI/Thinkcar/ECU references live here.
import { isDeepStrictEqual } from 'node:util';
import { compileHexMatch } from './mock.mjs';
import { wireUuid, charDisplay } from './uuid.mjs';
import { validateValueSpec, validateScalarSpec, evaluateValue, evaluateScalar, valueSpecUsesPayload,
  scalarSpecUsesPayload, isRelativeScalar, getPath, hasPath, setPath, pathSegments } from './values.mjs';
import { isGattStatus } from './gatt-error.mjs';

const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const STREAM_STARTS = new Set(['subscribe', 'connect', 'manual']);
const RULE_TRIGGERS = new Set(['write', 'read', 'subscribe', 'connect', 'disconnect']);
const decoder = new TextDecoder('utf-8', { fatal: true });
const RULE_FAIL_KEYS = new Set(['status', 'message']);
const clone = (value) => structuredClone(value);

// Write-rule failure injection: { status: 1..255, message? }. The rule keeps its
// trigger/match/whenState but fails the write instead of performing effects.
function normalizeRuleFail(input, label) {
  if (!isPlainObject(input)) throw new Error(label + '.fail 必须为对象');
  for (const key of Object.keys(input)) {
    if (!RULE_FAIL_KEYS.has(key)) throw new Error(label + '.fail 包含不支持的属性：' + key);
  }
  if (!isGattStatus(input.status)) throw new Error(label + '.fail.status 必须为 1–255 的整数');
  const out = { status: input.status };
  if (input.message !== undefined) {
    if (typeof input.message !== 'string' || !input.message.trim()) throw new Error(label + '.fail.message 必须为非空字符串');
    out.message = input.message;
  }
  return out;
}

// Set target keys: dot paths address nested device state; keys starting with
// "link." address the per-link linkState after stripping the prefix.
export function parseSetTargetKey(key, label = 'set 键') {
  if (typeof key !== 'string' || !key) throw new Error(label + ' 必须为非空字符串');
  if (key.startsWith('link.')) {
    const path = key.slice(5);
    pathSegments(path, label + ' ' + key);
    return { key, root: 'link', path };
  }
  pathSegments(key, label + ' ' + key);
  return { key, root: 'state', path: key };
}

// Apply a raw-keyed patch atomically (values are cloned, keys routed by prefix
// to linkState or device state). Returns the original patch keys in order.
export function applyBehaviorPatch(state, linkState, patch) {
  const keys = Object.keys(patch);
  for (const key of keys) {
    const target = parseSetTargetKey(key, 'set 键');
    const value = clone(patch[key]);
    if (target.root === 'link') setPath(linkState, target.path, value);
    else setPath(state, target.path, value);
  }
  return keys;
}

function readTarget(key, state, linkState) {
  if (key.startsWith('link.')) {
    const path = key.slice(5);
    if (!hasPath(linkState, path)) return { root: 'link', path, exists: false, current: undefined };
    return { root: 'link', path, exists: true, current: getPath(linkState, path) };
  }
  if (!hasPath(state, key)) return { root: 'state', path: key, exists: false, current: undefined };
  return { root: 'state', path: key, exists: true, current: getPath(state, key) };
}

function parseRefString(text, label) {
  if (typeof text !== 'string') throw new Error(label + ' 的特征引用无效');
  const parts = text.split('/');
  if (parts.length !== 2 || !parts[0].trim() || !parts[1].trim()) {
    throw new Error(label + ' 的特征引用需要为 serviceUuid/characteristicUuid 形式');
  }
  return { serviceUuid: wireUuid(parts[0]), characteristicUuid: wireUuid(parts[1]) };
}

export function parseCharacteristicRef(input, label = '特征') {
  if (typeof input === 'string') return parseRefString(input, label);
  if (!isPlainObject(input)) throw new Error(label + ' 缺少特征引用');
  let pair;
  if (typeof input.characteristic === 'string') pair = parseRefString(input.characteristic, label);
  else if (typeof input.serviceUuid === 'string' && typeof input.characteristicUuid === 'string') {
    pair = { serviceUuid: wireUuid(input.serviceUuid), characteristicUuid: wireUuid(input.characteristicUuid) };
  } else throw new Error(label + ' 需要 characteristic: "service/char" 或 serviceUuid + characteristicUuid');
  if (typeof input.serviceUuid === 'string' && input.serviceUuid.trim()) {
    if (wireUuid(input.serviceUuid) !== pair.serviceUuid) throw new Error(label + ' 的 serviceUuid 与 characteristic 引用不一致');
  }
  if (typeof input.characteristicUuid === 'string' && input.characteristicUuid.trim()) {
    if (wireUuid(input.characteristicUuid) !== pair.characteristicUuid) throw new Error(label + ' 的 characteristicUuid 与 characteristic 引用不一致');
  }
  return pair;
}

const keyOf = (pair) => pair.serviceUuid + '/' + pair.characteristicUuid;

function resolveTarget(input, characteristics, label) {
  const pair = parseCharacteristicRef(input, label);
  const key = keyOf(pair);
  const meta = characteristics.get(key);
  if (!meta) throw new Error(label + ' 引用了不存在的特征 ' + charDisplay(pair.serviceUuid, pair.characteristicUuid));
  return { ...pair, key, meta };
}

export function compileMatchSpec(input, label = 'match') {
  if (input === undefined || input === null) return { spec: { type: 'any' }, matches: () => true };
  if (!isPlainObject(input)) throw new Error(label + ' 必须为对象');
  const type = input.type;
  if (type === 'any') return { spec: { type: 'any' }, matches: () => true };
  if (type === 'hex') {
    if (typeof input.value !== 'string') throw new Error(label + '.value 必须为 Hex 字符串');
    let compiled;
    try { compiled = compileHexMatch(input.value, 512, false); }
    catch (error) { throw new Error(label + '：' + error.message); }
    return { spec: { type: 'hex', value: compiled.value }, matches: compiled.matches };
  }
  if (type === 'text') {
    if (typeof input.value !== 'string') throw new Error(label + '.value 必须为字符串');
    const expected = Buffer.from(input.value, 'utf8');
    return { spec: { type: 'text', value: input.value }, matches: (bytes) => bytes.equals(expected) };
  }
  if (type === 'json') {
    if (!isPlainObject(input.value) || !Object.keys(input.value).length) throw new Error(label + '.value 必须为非空 JSON 对象');
    const entries = Object.entries(input.value);
    const matches = (bytes) => {
      try {
        const parsed = JSON.parse(decoder.decode(bytes));
        if (!isPlainObject(parsed)) return false;
        return entries.every(([key, value]) => Object.hasOwn(parsed, key) && isDeepStrictEqual(parsed[key], value));
      } catch { return false; }
    };
    return { spec: { type: 'json', value: structuredClone(input.value) }, matches };
  }
  throw new Error(label + '.type 必须为 any、hex、text 或 json');
}

function normalizeStartStreams(input, field, label) {
  if (input === undefined) return [];
  const list = typeof input === 'string' ? [input] : input;
  if (!Array.isArray(list) || list.some((id) => typeof id !== 'string' || !id || id.length > 64)) {
    throw new Error(label + '.' + field + ' 必须为流 id 数组');
  }
  return [...new Set(list)];
}

export function compileBehavior(behaviorInput, { characteristics, initialState: defaultInitialState = 'start' } = {}) {
  if (behaviorInput === undefined) behaviorInput = {};
  if (!isPlainObject(behaviorInput)) throw new Error('behavior 必须为对象');
  const initialState = behaviorInput.initialState === undefined ? defaultInitialState : behaviorInput.initialState;
  if (typeof initialState !== 'string' || !initialState.trim() || initialState.length > 64) throw new Error('behavior.initialState 必须为 1–64 个字符');
  const streamsInput = behaviorInput.streams === undefined ? [] : behaviorInput.streams;
  if (!Array.isArray(streamsInput)) throw new Error('behavior.streams 必须为数组');
  if (streamsInput.length > 256) throw new Error('behavior.streams 最多 256 条');
  const streamIds = new Set();
  const streamEntries = streamsInput.map((input, index) => {
    const label = 'behavior.streams[' + index + ']';
    if (!isPlainObject(input)) throw new Error(label + ' 必须为对象');
    if (typeof input.id !== 'string' || !input.id.trim() || input.id.length > 64) throw new Error(label + '.id 必须为 1–64 个字符');
    if (streamIds.has(input.id)) throw new Error('流 id 重复：' + input.id);
    streamIds.add(input.id);
    const target = resolveTarget(input, characteristics, label);
    if (!(target.meta.mask & (0x10 | 0x20))) throw new Error('流 ' + input.id + ' 的目标特征不支持通知或指示');
    if (!Number.isInteger(input.everyMs) || input.everyMs < 1 || input.everyMs > 60000) throw new Error(label + '.everyMs 必须为 1–60000 的整数');
    const delayMs = input.delayMs ?? 0;
    if (!Number.isInteger(delayMs) || delayMs < 0 || delayMs > 60000) throw new Error(label + '.delayMs 必须为 0–60000 的整数');
    const start = input.start ?? 'subscribe';
    if (!STREAM_STARTS.has(start)) throw new Error(label + '.start 必须为 subscribe、connect 或 manual');
    if (input.once !== undefined && typeof input.once !== 'boolean') throw new Error(label + '.once 必须为布尔值');
    const once = input.once === true;
    const setInput = input.set === undefined ? {} : input.set;
    if (!isPlainObject(setInput)) throw new Error(label + '.set 必须为对象');
    const setEntries = Object.entries(setInput).map(([key, value]) => {
      if (!key) throw new Error(label + '.set 的键不能为空');
      parseSetTargetKey(key, label + '.set 的键');
      const spec = validateScalarSpec(value, label + '.set.' + key);
      if (scalarSpecUsesPayload(spec)) throw new Error(label + '.set.' + key + ' 不能引用 payload（流没有写入事件）');
      return { key, spec };
    });
    const normalizedSet = Object.fromEntries(setEntries.map(({ key, spec }) => [key, spec]));
    if (input.value === undefined) throw new Error(label + '.value 必填');
    const valueSpec = validateValueSpec(input.value, label + '.value');
    if (valueSpecUsesPayload(valueSpec)) throw new Error(label + '.value 不能引用 payload（仅写入事件的规则 notify.value 可使用）');
    const normalized = { id: input.id, characteristic: target.key, everyMs: input.everyMs, delayMs, start,
      ...(once ? { once: true } : {}), ...(setEntries.length ? { set: normalizedSet } : {}), value: valueSpec };
    return { normalized, compiled: { ...normalized, target: { serviceUuid: target.serviceUuid, characteristicUuid: target.characteristicUuid },
      key: target.key, valueSpec, setEntries, once } };
  });
  const normalizedStreams = streamEntries.map((entry) => entry.normalized);
  const streams = streamEntries.map((entry) => entry.compiled);
  const rulesInput = behaviorInput.rules === undefined ? [] : behaviorInput.rules;
  if (!Array.isArray(rulesInput)) throw new Error('behavior.rules 必须为数组');
  if (rulesInput.length > 512) throw new Error('behavior.rules 最多 512 条');
  const ruleEntries = rulesInput.map((input, index) => {
    const label = 'behavior.rules[' + index + ']';
    if (!isPlainObject(input)) throw new Error(label + ' 必须为对象');
    const name = input.name === undefined ? 'Rule ' + (index + 1) : input.name;
    if (typeof name !== 'string' || !name.trim() || name.length > 64) throw new Error(label + '.name 必须为 1–64 个字符');
    const on = input.on ?? 'write';
    if (!RULE_TRIGGERS.has(on)) throw new Error(label + '.on 必须为 write、read、subscribe、connect 或 disconnect');
    const whenState = input.whenState ?? input.when;
    if (input.whenState !== undefined && input.when !== undefined && input.whenState !== input.when) throw new Error(label + ' 的 when 与 whenState 不一致');
    if (whenState !== undefined && (typeof whenState !== 'string' || !whenState.trim() || whenState.length > 64)) throw new Error(label + '.whenState 必须为 1–64 个字符');
    const nextState = input.nextState;
    if (nextState !== undefined && (typeof nextState !== 'string' || !nextState.trim() || nextState.length > 64)) throw new Error(label + '.nextState 必须为 1–64 个字符');
    let trigger = null;
    if (on === 'write' || on === 'read' || on === 'subscribe') {
      trigger = resolveTarget(input, characteristics, label);
      if (on === 'write' && !(trigger.meta.mask & 0x0c)) throw new Error(label + ' 的触发特征不支持写入');
      if (on === 'read' && !(trigger.meta.mask & 0x02)) throw new Error(label + ' 的触发特征不支持读取');
      if (on === 'subscribe' && !(trigger.meta.mask & 0x30)) throw new Error(label + ' 的触发特征不支持通知或指示');
    } else if (input.characteristic !== undefined || input.serviceUuid !== undefined || input.characteristicUuid !== undefined) {
      throw new Error(label + '.on=' + on + ' 规则不能指定 characteristic');
    }
    let match;
    if (on === 'write') match = compileMatchSpec(input.match, label + '.match');
    else if (input.match === undefined || input.match === null) match = { spec: { type: 'any' }, matches: () => true };
    else {
      match = compileMatchSpec(input.match, label + '.match');
      if (match.spec.type !== 'any') throw new Error(label + '.match 仅 write 规则支持 ' + match.spec.type + ' 匹配');
    }
    const failInput = input.fail === undefined ? null : normalizeRuleFail(input.fail, label);
    if (failInput !== null && on !== 'write') throw new Error(label + '.fail 仅支持 on:"write" 的规则');
    const setInput = input.set === undefined ? {} : input.set;
    if (!isPlainObject(setInput)) throw new Error(label + '.set 必须为对象');
    const setEntries = Object.entries(setInput).map(([key, value]) => {
      if (!key) throw new Error(label + '.set 的键不能为空');
      parseSetTargetKey(key, label + '.set 的键');
      return { key, spec: validateScalarSpec(value, label + '.set.' + key) };
    });
    const normalizedSet = Object.fromEntries(setEntries.map(({ key, spec }) => [key, spec]));
    const notifyListInput = input.notify === undefined ? [] : (Array.isArray(input.notify) ? input.notify : [input.notify]);
    if (!Array.isArray(notifyListInput)) throw new Error(label + '.notify 必须为对象或数组');
    const notify = notifyListInput.map((notification, at) => {
      const nlabel = label + '.notify[' + at + ']';
      if (!isPlainObject(notification)) throw new Error(nlabel + ' 必须为对象');
      const target = resolveTarget(notification, characteristics, nlabel);
      if (!(target.meta.mask & (0x10 | 0x20))) throw new Error(nlabel + ' 的目标特征不支持通知或指示');
      if (notification.value === undefined) throw new Error(nlabel + '.value 必填');
      const valueSpec = validateValueSpec(notification.value, nlabel + '.value');
      const nDelay = notification.delayMs ?? 0;
      if (!Number.isInteger(nDelay) || nDelay < 0 || nDelay > 60000) throw new Error(nlabel + '.delayMs 必须为 0–60000 的整数');
      const normalized = { characteristic: target.key, value: valueSpec, ...(nDelay ? { delayMs: nDelay } : {}) };
      return { ...normalized, target: { serviceUuid: target.serviceUuid, characteristicUuid: target.characteristicUuid }, key: target.key, valueSpec, delayMs: nDelay };
    });
    const delayMs = input.delayMs ?? 0;
    if (!Number.isInteger(delayMs) || delayMs < 0 || delayMs > 60000) throw new Error(label + '.delayMs 必须为 0–60000 的整数');
    const startStreams = normalizeStartStreams(input.startStreams, 'startStreams', label);
    const stopStreams = normalizeStartStreams(input.stopStreams, 'stopStreams', label);
    if (failInput !== null) {
      const conflict = setEntries.length ? 'set'
        : notify.length ? 'notify'
        : startStreams.length ? 'startStreams'
        : stopStreams.length ? 'stopStreams'
        : input.disconnect === true ? 'disconnect'
        : input.delayMs !== undefined ? 'delayMs'
        : nextState !== undefined ? 'nextState' : null;
      if (conflict) throw new Error(label + '.fail 与 ' + conflict + ' 互斥，不能同时配置');
    }
    for (const id of [...startStreams, ...stopStreams]) if (!streamIds.has(id)) throw new Error(label + ' 引用了不存在的流 ' + id);
    if (input.disconnect !== undefined && typeof input.disconnect !== 'boolean') throw new Error(label + '.disconnect 必须为布尔值');
    const disconnect = input.disconnect === true;
    // Only write-triggered rules have a payload event; other triggers must not read it.
    if (on !== 'write') {
      for (const { key, spec } of setEntries) {
        if (scalarSpecUsesPayload(spec)) throw new Error(label + '.set.' + key + ' 不能引用 payload（仅 write 规则可使用）');
      }
      for (const notification of notify) {
        if (valueSpecUsesPayload(notification.valueSpec)) throw new Error(label + '.notify 的 value 不能引用 payload（仅 write 规则可使用）');
      }
    }
    const normalized = {
      name, ...(whenState !== undefined ? { whenState } : {}), ...(nextState !== undefined ? { nextState } : {}),
      on,
      ...(trigger !== null ? { characteristic: trigger.key } : {}),
      ...(on === 'write' ? { match: match.spec } : {}),
      ...(setEntries.length ? { set: normalizedSet } : {}),
      ...(notify.length ? { notify: notify.map(({ characteristic, value, delayMs: nDelay }) => ({ characteristic, value, ...(nDelay ? { delayMs: nDelay } : {}) })) } : {}),
      ...(delayMs ? { delayMs } : {}), ...(startStreams.length ? { startStreams } : {}), ...(stopStreams.length ? { stopStreams } : {}),
      ...(disconnect ? { disconnect: true } : {}),
      ...(failInput !== null ? { fail: failInput } : {}),
    };
    const compiled = { name, on, whenState, nextState,
      trigger: trigger !== null ? { serviceUuid: trigger.serviceUuid, characteristicUuid: trigger.characteristicUuid } : null,
      triggerKey: trigger !== null ? trigger.key : null,
      matches: match.matches, setEntries, notify, delayMs, startStreams, stopStreams, disconnect, fail: failInput };
    return { normalized, compiled };
  });
  const normalizedRules = ruleEntries.map((entry) => entry.normalized);
  const rules = ruleEntries.map((entry) => entry.compiled);
  return { normalized: { initialState, streams: normalizedStreams, rules: normalizedRules }, streams, rules, initialState };
}

// Evaluate rule/stream set entries against the pre-update state and linkState.
// Relative specs receive the target's current value (nested / link aware); a
// missing relative target is an error. Every evaluation gets the full ctx
// (state, linkState, payload, now, random) so new value syntax works everywhere.
export function planScalarSet(setEntries, { state, linkState = {}, payload, now, random } = {}) {
  const patch = {};
  for (const { key, spec } of setEntries) {
    const target = readTarget(key, state, linkState);
    if (isRelativeScalar(spec) && !target.exists) {
      if (target.root === 'link') throw new Error('linkState 缺少字段 ' + target.path + '，无法计算相对值');
      throw new Error('状态缺少字段 ' + key + '，无法计算相对值');
    }
    const ctx = { state, linkState, payload, now, random, current: target.exists ? target.current : undefined };
    patch[key] = evaluateScalar(spec, ctx);
  }
  return patch;
}

// One stream tick: set is evaluated from the pre-tick state/linkState and the
// stream value from the projected state/linkState. Errors throw and leave
// state/value/notifications untouched.
export function planStreamTick(stream, { state, linkState = {}, now, random } = {}) {
  try {
    const patch = planScalarSet(stream.setEntries ?? [], { state, linkState, now, random });
    const nextState = clone(state);
    const nextLinkState = clone(linkState);
    applyBehaviorPatch(nextState, nextLinkState, patch);
    const bytes = evaluateValue(stream.valueSpec, { state: nextState, linkState: nextLinkState, now, random });
    return { patch, state: nextState, linkState: nextLinkState, bytes, stateChanged: Object.keys(patch).length > 0 };
  } catch (error) {
    throw new Error('流「' + stream.id + '」：' + error.message);
  }
}

// Compute the effects of the first applicable rule for a trigger.
// All state/linkState values and notification bytes are evaluated before anything is applied; errors throw and apply nothing.
export function planRule(rule, { state, linkState = {}, behaviorState, payload, now, random } = {}) {
  if (rule.whenState !== undefined && rule.whenState !== behaviorState) return null;
  if (!rule.matches(payload)) return null;
  let patch;
  let notifications;
  let nextState;
  let nextLinkState;
  try {
    patch = planScalarSet(rule.setEntries, { state, linkState, payload, now, random });
    nextState = clone(state);
    nextLinkState = clone(linkState);
    applyBehaviorPatch(nextState, nextLinkState, patch);
    notifications = rule.notify.map((entry) => ({
      target: entry.target, key: entry.key,
      bytes: evaluateValue(entry.valueSpec, { state: nextState, linkState: nextLinkState, payload, now, random }),
      delayMs: rule.delayMs + entry.delayMs,
    }));
  } catch (error) {
    throw new Error('规则「' + rule.name + '」：' + error.message);
  }
  return {
    rule, name: rule.name, patch, stateChanged: Object.keys(patch).length > 0,
    state: nextState, linkState: nextLinkState,
    nextBehaviorState: rule.nextState ?? behaviorState,
    notifications, startStreams: rule.startStreams, stopStreams: rule.stopStreams, disconnect: rule.disconnect,
  };
}
