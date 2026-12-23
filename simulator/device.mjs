// Generic GATT peripheral runtime for DeviceProfile v3.
// Core module: must not import Legacy project/thinkcar/ecu/elm327/protocol modules.
import { compileProfile } from './profile.mjs';
import { evaluateValue, setPath } from './values.mjs';
import { createScheduler } from './scheduler.mjs';
import { planRule, planStreamTick, parseCharacteristicRef, applyBehaviorPatch, parseSetTargetKey } from './behavior.mjs';
import { wireUuid, charDisplay } from './uuid.mjs';
import { GattError, ATT_READ_NOT_PERMITTED, ATT_WRITE_NOT_PERMITTED, ATT_INSUFFICIENT_AUTHENTICATION,
  ATT_ATTRIBUTE_NOT_FOUND, ATT_INVALID_ATTRIBUTE_VALUE_LENGTH, ATT_INVALID_OFFSET } from './gatt-error.mjs';

const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const clone = (value) => structuredClone(value);
const COMPILED_DEVICE = Symbol.for('ble2wifi.genericDevice.compiled');
const QUEUE_LIMIT = 1024 * 1024;
const DEFAULT_RANDOM_SEED = 0x9e3779b9;

// Deterministic PRNG for random ScalarSpec values. Same seed -> same sequence.
// Options accept a number or a string (string seeds are FNV-1a hashed).
function normalizeRandomSeed(seed) {
  if (seed === undefined || seed === null) return DEFAULT_RANDOM_SEED;
  if (typeof seed === 'string') {
    let hash = 2166136261;
    for (const char of seed) {
      hash ^= char.codePointAt(0);
      hash = Math.imul(hash, 16777619);
    }
    return hash >>> 0;
  }
  if (typeof seed === 'number' && Number.isFinite(seed)) return Math.trunc(seed) >>> 0;
  throw new Error('randomSeed 必须为数字或字符串');
}

function createRandom(seed) {
  let state = normalizeRandomSeed(seed) >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Fault counters are per link: every link starts from the compiled profile template.
function buildFaultCounts(characteristics) {
  const counts = new Map();
  for (const meta of characteristics.values()) {
    if (!meta.faults) continue;
    const entries = new Map();
    for (const [action, spec] of Object.entries(meta.faults)) {
      entries.set(action, spec.times === undefined ? Infinity : spec.times);
    }
    if (entries.size) counts.set(meta.key, entries);
  }
  return counts;
}

export function compileDevice(inputOrPack, options = {}) {
  if (inputOrPack && (inputOrPack[COMPILED_DEVICE] || (inputOrPack.profile?.schemaVersion === 3 && inputOrPack.characteristics instanceof Map))) {
    return inputOrPack;
  }
  let profileInput;
  let hooks = options.hooks ?? null;
  if (isPlainObject(inputOrPack) && isPlainObject(inputOrPack.profile)) {
    profileInput = inputOrPack.profile;
    if (hooks === null && inputOrPack.hooks !== undefined) hooks = inputOrPack.hooks;
  } else {
    profileInput = inputOrPack;
  }
  const compiled = compileProfile(profileInput);
  const device = { ...compiled, kind: 'device', hooks };
  Object.defineProperty(device, COMPILED_DEVICE, { value: true });
  return device;
}

function hookBytes(value, label) {
  if (Buffer.isBuffer(value)) return Buffer.from(value);
  if (value instanceof Uint8Array) return Buffer.from(value);
  if (Array.isArray(value)) {
    if (!value.every((byte) => Number.isInteger(byte) && byte >= 0 && byte <= 255)) throw new Error(label + ' 字节数组需为 0–255 整数');
    return Buffer.from(value);
  }
  if (typeof value === 'string') return Buffer.from(value, 'utf8');
  throw new Error(label + ' 需要 Buffer、Uint8Array、字节数组或字符串');
}

export function createDeviceRuntime(compiledOrRaw, hostOptions = {}) {
  const compiled = compiledOrRaw && compiledOrRaw[COMPILED_DEVICE] ? compiledOrRaw : compileDevice(compiledOrRaw);
  const hooks = hostOptions.hooks ?? compiled.hooks ?? null;
  const ownsScheduler = !hostOptions.scheduler;
  const scheduler = hostOptions.scheduler ?? createScheduler({ clock: hostOptions.clock });
  const emitNotification = typeof hostOptions.emitNotification === 'function' ? hostOptions.emitNotification : () => {};
  const emitDisconnected = typeof hostOptions.emitDisconnected === 'function' ? hostOptions.emitDisconnected : () => {};
  const onActivity = typeof hostOptions.onActivity === 'function' ? hostOptions.onActivity : () => {};
  const { peripheral, options: deviceOptions, characteristics, streams, rules, services } = compiled;
  const chunkSize = compiled.profile.peripheral.chunkSize;
  const notificationIntervalMs = compiled.profile.peripheral.notificationIntervalMs;
  const state = clone(compiled.state);
  const initialLinkState = clone(compiled.linkState ?? {});
  const random = createRandom(hostOptions.randomSeed !== undefined ? hostOptions.randomSeed : compiled.options?.randomSeed);
  const now = () => scheduler.now();
  const evalCtx = (link, extra = {}) => ({
    state, linkState: link ? link.linkState : initialLinkState, now: now(), random, ...extra,
  });
  const currentValues = new Map();
  const descriptorValues = new Map();
  const links = new Map();
  let linkSequence = 0;
  let indicationSequence = 0;
  let closed = false;

  for (const meta of characteristics.values()) {
    try { currentValues.set(meta.key, evaluateValue(meta.valueSpec, { state, linkState: clone(initialLinkState), now: now(), random })); }
    catch (error) { throw new Error('特征 ' + charDisplay(meta.serviceUuid, meta.characteristicUuid) + ' 的初始值无效：' + error.message); }
    for (const descriptor of meta.descriptors.values()) {
      const descriptorKey = meta.key + '#' + descriptor.uuid;
      try { descriptorValues.set(descriptorKey, evaluateValue(descriptor.value, { state, linkState: clone(initialLinkState), now: now(), random })); }
      catch (error) { throw new Error('特征 ' + charDisplay(meta.serviceUuid, meta.characteristicUuid) + ' 的 descriptor 初始值无效：' + error.message); }
    }
  }

  function activity(link, action, frame = {}, requestId) {
    try {
      onActivity({ action, frame, requestId, linkToken: link?.token, connectionId: link?.connectionId });
    } catch {}
  }

  function splitKey(key) {
    const at = key.indexOf('/');
    return { serviceUuid: key.slice(0, at), characteristicUuid: key.slice(at + 1) };
  }

  function lookupCharacteristic(serviceUuid, characteristicUuid) {
    let key;
    try { key = wireUuid(serviceUuid) + '/' + wireUuid(characteristicUuid); }
    catch { throw new GattError(ATT_ATTRIBUTE_NOT_FOUND, 'Unknown characteristic'); }
    const meta = characteristics.get(key);
    if (!meta) throw new GattError(ATT_ATTRIBUTE_NOT_FOUND, 'Unknown characteristic');
    return meta;
  }

  function linkFor(linkToken) {
    const link = links.get(linkToken);
    if (!link || link.closed) throw new Error('Not connected');
    return link;
  }

  function assertPaired(link) {
    if (!link.paired) throw new GattError(ATT_INSUFFICIENT_AUTHENTICATION, 'Link is not paired');
  }

  // Consume one characteristic fault counter (per link). Persistent faults keep
  // Infinity and fire on every call; one-shot faults stop firing once exhausted.
  function consumeFault(link, meta, action) {
    const spec = meta.faults?.[action];
    if (!spec) return;
    const remaining = link.faultCounts.get(meta.key)?.get(action);
    if (remaining === undefined || remaining <= 0) return;
    if (remaining !== Infinity) link.faultCounts.get(meta.key).set(action, remaining - 1);
    throw new GattError(spec.status, spec.message);
  }

  function isAckRequired(meta) {
    return Boolean(deviceOptions.indicationAck) && Boolean(meta.mask & 0x20) && !(meta.mask & 0x10);
  }

  function setCurrent(meta, bytes) {
    currentValues.set(meta.key, Buffer.from(bytes));
  }

  function displayName(meta) {
    return charDisplay(meta.serviceUuid, meta.characteristicUuid);
  }

  function linkAfter(link, delayMs, handler) {
    if (!link || link.closed || closed) return null;
    let id = null;
    id = scheduler.after(delayMs, () => {
      if (id !== null) link.timers.delete(id);
      if (link.closed || closed) return;
      try { handler(); }
      catch (error) { activity(link, 'behavior.error', { reason: error.message }); }
    });
    if (id !== null) link.timers.add(id);
    return id;
  }

  function cancelLinkTimer(link, id) {
    if (id === null || id === undefined) return;
    scheduler.cancel(id);
    link.timers.delete(id);
  }

  function scheduleFlush(link, delay = 0) {
    if (link.closed || closed || link.flushHandle !== null) return;
    link.flushHandle = linkAfter(link, delay, () => { link.flushHandle = null; flushQueue(link); });
  }

  function queuePacket(link, { serviceUuid, characteristicUuid, key, bytes, streamId = null }) {
    if (link.closed || closed) return false;
    const meta = characteristics.get(key);
    if (!meta) return false;
    const payload = Buffer.from(bytes);
    if (link.queueBytes + payload.length > QUEUE_LIMIT) {
      activity(link, 'behavior.error', { reason: '待发送协议帧超过 1 MiB，请降低请求频率或通知间隔' });
      return false;
    }
    const ackRequired = isAckRequired(meta);
    const chunks = [];
    if (ackRequired || payload.length === 0) chunks.push(payload);
    else for (let offset = 0; offset < payload.length; offset += chunkSize) chunks.push(payload.subarray(offset, Math.min(payload.length, offset + chunkSize)));
    const packet = { serviceUuid, characteristicUuid, key, bytesLength: payload.length, chunks, nextChunk: 0, ackRequired,
      notificationId: ackRequired ? 'ind-' + (++indicationSequence) : null, streamId };
    link.queue.push(packet);
    link.queueBytes += payload.length;
    scheduleFlush(link, 0);
    return true;
  }

  function flushQueue(link) {
    if (link.closed || closed) return;
    if (link.pendingAck.size) return;
    while (link.queue.length) {
      const packet = link.queue[0];
      if (link.pendingAck.has(packet.key)) return;
      const chunk = packet.chunks[packet.nextChunk];
      const isLast = packet.nextChunk === packet.chunks.length - 1;
      const value = chunk.toString('base64');
      link.lastValue = value;
      const event = { linkToken: link.token, serviceUuid: packet.serviceUuid, characteristicUuid: packet.characteristicUuid, value };
      if (packet.ackRequired) { event.notificationId = packet.notificationId; event.ackRequired = true; }
      emitNotification(event);
      packet.nextChunk++;
      if (isLast) {
        link.queue.shift();
        link.queueBytes -= packet.bytesLength;
        if (packet.ackRequired) { link.pendingAck.set(packet.key, { notificationId: packet.notificationId, streamId: packet.streamId }); return; }
        if (link.queue.length && notificationIntervalMs > 0) { scheduleFlush(link, notificationIntervalMs); return; }
        continue;
      }
      if (notificationIntervalMs > 0) { scheduleFlush(link, notificationIntervalMs); return; }
    }
  }

  function dropQueued(link, predicate) {
    if (!link.queue.length) return;
    const kept = [];
    let bytes = 0;
    for (const packet of link.queue) {
      if (predicate(packet)) continue;
      kept.push(packet); bytes += packet.bytesLength;
    }
    link.queue = kept; link.queueBytes = bytes;
  }

  function scheduleDelayedNotification(link, key, delayMs, handler) {
    let timers = link.delayedNotifications.get(key);
    if (!timers) { timers = new Set(); link.delayedNotifications.set(key, timers); }
    let id = null;
    const clean = () => {
      if (id !== null) timers.delete(id);
      if (!timers.size && link.delayedNotifications.get(key) === timers) link.delayedNotifications.delete(key);
    };
    id = linkAfter(link, delayMs, () => { clean(); handler(); });
    if (id !== null) timers.add(id);
    else clean();
    return id;
  }

  function cancelDelayedNotifications(link, key) {
    const timers = link.delayedNotifications.get(key);
    if (!timers) return;
    for (const id of [...timers]) cancelLinkTimer(link, id);
    link.delayedNotifications.delete(key);
  }

  function notifyEffect(link, meta, bytes, { delayMs = 0, streamId = null, requestId } = {}) {
    setCurrent(meta, bytes);
    const send = () => {
      if (link.closed || closed) return;
      if (!link.subscriptions.has(meta.key)) return;
      queuePacket(link, { serviceUuid: meta.serviceUuid, characteristicUuid: meta.characteristicUuid, key: meta.key, bytes, streamId });
    };
    if (delayMs > 0) scheduleDelayedNotification(link, meta.key, delayMs, send);
    else send();
  }

  function startStream(link, stream) {
    if (link.closed || closed || link.streams.has(stream.id)) return;
    const record = { stream, timer: null, stopped: false };
    link.streams.set(stream.id, record);
    const tick = () => {
      if (record.stopped || link.closed || closed) return;
      record.timer = null;
      let plan;
      try { plan = planStreamTick(stream, { state, linkState: link.linkState, now: now(), random }); }
      catch (error) {
        activity(link, 'behavior.error', { reason: error.message, stream: stream.id });
        stopStream(link, stream.id);
        return;
      }
      if (plan.stateChanged) {
        const keys = applyBehaviorPatch(state, link.linkState, plan.patch);
        activity(link, 'state.change', { keys, stream: stream.id });
      }
      const meta = characteristics.get(stream.key);
      setCurrent(meta, plan.bytes);
      if (link.subscriptions.has(stream.key)) {
        queuePacket(link, { serviceUuid: stream.target.serviceUuid, characteristicUuid: stream.target.characteristicUuid, key: stream.key, bytes: plan.bytes, streamId: stream.id });
      }
      if (stream.once) {
        record.stopped = true;
        if (link.streams.get(stream.id) === record) link.streams.delete(stream.id);
      } else {
        record.timer = linkAfter(link, stream.everyMs, tick);
      }
    };
    record.timer = linkAfter(link, stream.delayMs, tick);
  }

  function stopStream(link, streamId) {
    const record = link.streams.get(streamId);
    if (record) {
      record.stopped = true;
      cancelLinkTimer(link, record.timer);
      record.timer = null;
      link.streams.delete(streamId);
    }
    dropQueued(link, (packet) => packet.streamId === streamId);
    let clearedAck = false;
    for (const [key, pending] of [...link.pendingAck.entries()]) {
      if (pending.streamId === streamId) { link.pendingAck.delete(key); clearedAck = true; }
    }
    if (clearedAck && link.pendingAck.size === 0 && link.queue.length) scheduleFlush(link, 0);
  }

  function scheduleDisconnect(link, requestId) {
    if (link.disconnectScheduled) return;
    link.disconnectScheduled = true;
    linkAfter(link, 0, () => {
      if (link.closed) return;
      cleanupLink(link);
      try { emitDisconnected({ linkToken: link.token, requestId }); } catch {}
    });
  }

  // Hooks are trusted code, but their returned effects are applied atomically:
  // every target/value/stream is validated before state, notifications or streams change.
  // prepareHookEffects performs all validation/cloning without side effects; commit
  // applies the prepared plan. onRead reuses both halves so a bad effect or value
  // cannot leak state or notifications before the declarative read fallback.
  function prepareHookEffects(link, effects) {
    if (effects === undefined || effects === null) return null;
    if (!isPlainObject(effects)) throw new Error('hook effects 需要对象');
    if (effects.set !== undefined && !isPlainObject(effects.set)) throw new Error('hook set 需要对象');
    const set = isPlainObject(effects.set) ? effects.set : {};
    const setKeys = Object.keys(set);
    const preparedNotifications = [];
    const notifications = effects.notify === undefined ? [] : (Array.isArray(effects.notify) ? effects.notify : [effects.notify]);
    for (const notification of notifications) {
      if (!isPlainObject(notification)) throw new Error('hook notify 需要对象');
      const pair = parseCharacteristicRef(notification, 'hook notify');
      const meta = characteristics.get(pair.serviceUuid + '/' + pair.characteristicUuid);
      if (!meta) throw new Error('hook 通知目标不存在：' + charDisplay(pair.serviceUuid, pair.characteristicUuid));
      if (!(meta.mask & 0x30)) throw new Error('hook 通知目标不支持通知：' + displayName(meta));
      const bytes = hookBytes(notification.value, 'hook notify.value');
      const delayMs = notification.delayMs ?? 0;
      if (!Number.isInteger(delayMs) || delayMs < 0 || delayMs > 60000) throw new Error('hook notify.delayMs 必须为 0–60000 的整数');
      preparedNotifications.push({ meta, bytes, delayMs });
    }
    if (effects.stopStreams !== undefined && !Array.isArray(effects.stopStreams)) throw new Error('hook stopStreams 需要流 id 数组');
    const stopIds = effects.stopStreams ?? [];
    for (const id of stopIds) if (typeof id !== 'string') throw new Error('hook stopStreams 需要流 id');
    if (effects.startStreams !== undefined && !Array.isArray(effects.startStreams)) throw new Error('hook startStreams 需要流 id 数组');
    const startList = [];
    for (const id of effects.startStreams ?? []) {
      if (typeof id !== 'string') throw new Error('hook startStreams 需要流 id');
      const stream = streams.find((entry) => entry.id === id);
      if (!stream) throw new Error('hook 引用了不存在的流 ' + id);
      startList.push(stream);
    }
    if (effects.disconnect !== undefined && typeof effects.disconnect !== 'boolean') throw new Error('hook disconnect 必须为布尔值');
    // Hook set entries are literal values; keys may target device state paths or link.*.
    const patch = {};
    for (const key of setKeys) {
      parseSetTargetKey(key, 'hook set 键');
      patch[key] = clone(set[key]);
    }
    // Dry-run the complete patch on clones of this link's state/linkState so a
    // conflicting nested target fails here, before setCurrent/descriptor writes or
    // any notification/stream/disconnect side effect. commitHookEffects applies the
    // identical (already validated) patch.
    try {
      applyBehaviorPatch(clone(state), clone(link.linkState), patch);
    } catch (error) {
      throw new Error('hook set 路径不可写：' + error.message);
    }
    return { patch, patchKeys: setKeys, notifications: preparedNotifications, stopIds, startList, disconnect: effects.disconnect === true };
  }

  function commitHookEffects(link, plan, requestId) {
    if (!plan) return;
    const keys = Object.keys(plan.patch);
    if (keys.length) {
      applyBehaviorPatch(state, link.linkState, plan.patch);
      activity(link, 'state.change', { keys }, requestId);
    }
    for (const item of plan.notifications) notifyEffect(link, item.meta, item.bytes, { delayMs: item.delayMs, requestId });
    for (const id of plan.stopIds) stopStream(link, id);
    for (const stream of plan.startList) startStream(link, stream);
    if (plan.disconnect) scheduleDisconnect(link, requestId);
  }

  function applyHookEffects(link, effects, requestId) {
    const plan = prepareHookEffects(link, effects);
    if (plan) commitHookEffects(link, plan, requestId);
  }

  function hookEvent(link, meta, extra = {}) {
    return { connectionId: link.connectionId, linkToken: link.token,
      characteristic: meta ? displayName(meta) : undefined, characteristicKey: meta?.key,
      serviceUuid: meta?.serviceUuid, characteristicUuid: meta?.characteristicUuid,
      state, linkState: link.linkState, ...extra };
  }

  function descriptorHookEvent(link, meta, descriptor, bytes) {
    return { connectionId: link.connectionId, linkToken: link.token,
      characteristic: displayName(meta), characteristicKey: meta.key,
      serviceUuid: meta.serviceUuid, characteristicUuid: meta.characteristicUuid,
      descriptorUuid: descriptor.uuid, value: Buffer.from(bytes).toString('base64'), bytes: Buffer.from(bytes),
      state, linkState: link.linkState };
  }

  function runHook(link, name, event, requestId) {
    const hook = hooks && typeof hooks[name] === 'function' ? hooks[name] : null;
    if (!hook) return undefined;
    try { return hook(event); }
    catch (error) {
      activity(link, 'behavior.error', { reason: error.message, hook: name }, requestId);
      return undefined;
    }
  }

  function hooksWrite(link, meta, bytes, requestId) {
    if (!hooks || typeof hooks.onWrite !== 'function') return;
    const hook = hooks.onWrite;
    try {
      const effects = hook(hookEvent(link, meta, { bytes: Buffer.from(bytes), payload: Buffer.from(bytes) }));
      if (effects !== undefined) applyHookEffects(link, effects, requestId);
    } catch (error) { activity(link, 'behavior.error', { reason: error.message, hook: 'onWrite' }, requestId); }
  }

  function hooksSubscribe(link, meta, enabled, requestId) {
    if (!hooks || typeof hooks.onSubscribe !== 'function') return;
    try {
      const effects = hooks.onSubscribe(hookEvent(link, meta, { enabled }));
      if (effects !== undefined) applyHookEffects(link, effects, requestId);
    } catch (error) { activity(link, 'behavior.error', { reason: error.message, hook: 'onSubscribe' }, requestId); }
  }

  // Apply the first matching rule for a trigger (write/read/subscribe/connect/disconnect).
  // Write rules only match the written characteristic and see the final payload;
  // read/subscribe match the triggering characteristic; connect/disconnect are device-wide.
  function applyRules(link, triggerOn, meta, payload, requestId, { ignoreDisconnect = false } = {}) {
    const characteristic = meta ? displayName(meta) : null;
    for (const rule of rules) {
      if (rule.on !== triggerOn) continue;
      if (rule.triggerKey !== null && (!meta || rule.triggerKey !== meta.key)) continue;
      // Fail rules are enforced by checkWrite before the write acknowledgement. Rules are
      // first-match-wins, so when the first applicable rule is a fail rule an ordinary
      // (direct) commitWrite neither re-applies it nor falls through to later rules.
      if (rule.fail) {
        if (rule.whenState !== undefined && rule.whenState !== link.behaviorState) continue;
        if (!rule.matches(triggerOn === 'write' ? payload : undefined)) continue;
        break;
      }
      let plan;
      try {
        plan = planRule(rule, { state, linkState: link.linkState, behaviorState: link.behaviorState,
          payload: triggerOn === 'write' ? payload : undefined, now: now(), random });
      }
      catch (error) {
        activity(link, 'behavior.error', { reason: error.message, rule: rule.name,
          ...(characteristic !== null ? { characteristic } : {}), trigger: triggerOn }, requestId);
        return;
      }
      if (!plan) continue;
      const changedKeys = Object.keys(plan.patch);
      if (changedKeys.length) {
        applyBehaviorPatch(state, link.linkState, plan.patch);
        activity(link, 'state.change', { keys: changedKeys }, requestId);
      }
      const previousState = link.behaviorState;
      link.behaviorState = plan.nextBehaviorState;
      activity(link, 'behavior.hit', { rule: plan.name, trigger: triggerOn, state: link.behaviorState, previousState,
        ...(characteristic !== null ? { characteristic } : {}),
        payloadLength: triggerOn === 'write' && payload ? payload.length : 0, notifications: plan.notifications.length }, requestId);
      for (const id of plan.stopStreams) stopStream(link, id);
      for (const id of plan.startStreams) {
        const stream = streams.find((entry) => entry.id === id);
        if (stream) startStream(link, stream);
      }
      for (const notification of plan.notifications) {
        const targetMeta = characteristics.get(notification.key);
        notifyEffect(link, targetMeta, notification.bytes, { delayMs: notification.delayMs, requestId });
      }
      if (plan.disconnect && !ignoreDisconnect) scheduleDisconnect(link, requestId);
      return;
    }
    activity(link, 'behavior.miss', { trigger: triggerOn,
      ...(characteristic !== null ? { characteristic } : {}),
      payloadLength: triggerOn === 'write' && payload ? payload.length : 0, ruleCount: rules.length }, requestId);
  }

  function cleanupLink(link) {
    if (!link || link.closed) return;
    // Disconnect-trigger rules run before any teardown; their own disconnect effect
    // is ignored so cleanup can never recurse. Notifications/streams they start are
    // wiped by the cleanup below.
    applyRules(link, 'disconnect', null, undefined, undefined, { ignoreDisconnect: true });
    link.closed = true;
    for (const id of [...link.timers]) scheduler.cancel(id);
    link.timers.clear();
    link.flushHandle = null;
    for (const record of link.streams.values()) record.stopped = true;
    link.streams.clear();
    link.queue = [];
    link.queueBytes = 0;
    link.pendingAck.clear();
    link.delayedNotifications.clear();
    link.pendingWrites.clear();
    links.delete(link.token);
    if (hooks && typeof hooks.onDisconnect === 'function') {
      try { hooks.onDisconnect({ connectionId: link.connectionId, linkToken: link.token, state, linkState: link.linkState }); }
      catch (error) { activity(link, 'behavior.error', { reason: error.message, hook: 'onDisconnect' }); }
    }
  }

  function createLink(connectionId) {
    const link = {
      token: 'link-' + (++linkSequence), connectionId,
      paired: deviceOptions.pairing !== 'required',
      mtu: deviceOptions.mtu ?? null, linkState: clone(initialLinkState),
      subscriptions: new Set(), behaviorState: compiled.initialState,
      streams: new Map(), timers: new Set(), flushHandle: null,
      queue: [], queueBytes: 0, pendingAck: new Map(), delayedNotifications: new Map(), lastValue: '',
      pendingWrites: new Map(),
      faultCounts: buildFaultCounts(characteristics),
      closed: false, disconnectScheduled: false,
    };
    links.set(link.token, link);
    return link;
  }

  function chunkLimitFor(link) {
    return link.mtu != null ? Math.min(link.mtu - 3, compiled.writeLimit) : compiled.writeLimit;
  }

  function clearPendingWrite(link, key) {
    link.pendingWrites.delete(key);
  }

  function matchesServiceUuids(serviceUuids) {
    if (!Array.isArray(serviceUuids) || !serviceUuids.length) return true;
    return serviceUuids.some((filter) => {
      try { return peripheral.serviceUuids.includes(wireUuid(filter)); }
      catch { return false; }
    });
  }

  function matchesFilterObject(filters) {
    if (!matchesServiceUuids(filters.serviceUuids)) return false;
    if (filters.namePrefix !== undefined && filters.namePrefix !== null && filters.namePrefix !== '') {
      if (typeof filters.namePrefix !== 'string' || typeof peripheral.name !== 'string') return false;
      if (!peripheral.name.startsWith(filters.namePrefix)) return false;
    }
    if (filters.manufacturerData !== undefined && filters.manufacturerData !== null && filters.manufacturerData !== '') {
      if (typeof filters.manufacturerData !== 'string' || typeof peripheral.manufacturerData !== 'string') return false;
      const raw = filters.manufacturerData.replace(/\s/g, '');
      if (!raw || raw.length % 2 || !/^[\da-f]+$/i.test(raw)) return false;
      const expected = Buffer.from(raw, 'hex');
      const actual = Buffer.from(peripheral.manufacturerData, 'hex');
      if (expected.length > actual.length || !actual.subarray(0, expected.length).equals(expected)) return false;
    }
    if (filters.serviceData !== undefined && filters.serviceData !== null) {
      if (!Array.isArray(filters.serviceData)) return false;
      if (filters.serviceData.length) {
        const advertised = Array.isArray(peripheral.serviceData) ? peripheral.serviceData : [];
        for (const item of filters.serviceData) {
          if (!isPlainObject(item)) return false;
          let uuid;
          try { uuid = wireUuid(item.uuid); } catch { return false; }
          if (typeof item.hex !== 'string') return false;
          const rawHex = item.hex.replace(/\s/g, '');
          if (rawHex.length % 2 || !/^[\da-f]*$/i.test(rawHex)) return false;
          const expectedHex = rawHex.toUpperCase();
          if (!advertised.some((entry) => entry.uuid === uuid && entry.hex === expectedHex)) return false;
        }
      }
    }
    return true;
  }

  return {
    kind: 'device',
    peripheral: clone(peripheral),
    services: clone(services),
    writeLimit: compiled.writeLimit,
    mtu: compiled.options?.mtu ?? null,

    matchesScan(filters) {
      if (filters === undefined || filters === null) return true;
      if (Array.isArray(filters)) return matchesServiceUuids(filters);
      if (!isPlainObject(filters)) return true;
      return matchesFilterObject(filters);
    },

    connect({ deviceId, address, connectionId } = {}) {
      if (deviceId !== peripheral.deviceId && address !== peripheral.address) throw new Error('Unknown device');
      const link = createLink(connectionId);
      if (hooks && typeof hooks.onConnect === 'function') {
        linkAfter(link, 0, () => {
          try {
            const effects = hooks.onConnect(hookEvent(link, null));
            if (effects !== undefined) applyHookEffects(link, effects);
          } catch (error) { activity(link, 'behavior.error', { reason: error.message, hook: 'onConnect' }); }
        });
      }
      for (const stream of streams) if (stream.start === 'connect') startStream(link, stream);
      // Connect-triggered rules run synchronously before the onConnect hook timer fires.
      applyRules(link, 'connect', null, undefined);
      return link.token;
    },

    disconnect(linkToken) {
      const link = links.get(linkToken);
      if (link) cleanupLink(link);
    },

    linkInfo(linkToken) {
      const link = links.get(linkToken);
      if (!link || link.closed) return { subscribed: false, subscriptions: [], value: '' };
      return { subscribed: link.subscriptions.size > 0,
        subscriptions: Array.from(link.subscriptions, (key) => splitKey(key)), value: link.lastValue };
    },

    discover(linkToken) {
      linkFor(linkToken);
      return clone(services);
    },

    read(linkToken, { serviceUuid, characteristicUuid } = {}) {
      const link = linkFor(linkToken);
      assertPaired(link);
      const meta = lookupCharacteristic(serviceUuid, characteristicUuid);
      if (!(meta.mask & 0x02)) throw new GattError(ATT_READ_NOT_PERMITTED, 'Characteristic is not readable');
      consumeFault(link, meta, 'read');
      const ctx = evalCtx(link);
      const readDeclarative = () => (meta.readSpec !== null
        ? evaluateValue(meta.readSpec, ctx)
        : Buffer.from(currentValues.get(meta.key) ?? Buffer.alloc(0)));
      let bytes = null;
      if (hooks && typeof hooks.onRead === 'function') {
        const result = runHook(link, 'onRead', hookEvent(link, meta));
        if (result !== undefined) {
          try {
            if (isPlainObject(result) && !ArrayBuffer.isView(result)) {
              // Object results are the effects form. Validate everything and compute
              // the read value first; only then apply effects (atomically) and return.
              const plan = prepareHookEffects(link, result);
              const value = result.value !== undefined ? hookBytes(result.value, 'hook onRead.value') : readDeclarative();
              setCurrent(meta, value);
              commitHookEffects(link, plan);
              bytes = value;
            } else {
              bytes = hookBytes(result, 'hook onRead');
              setCurrent(meta, bytes);
            }
          } catch (error) {
            activity(link, 'behavior.error', { reason: error.message, hook: 'onRead' });
            bytes = null;
          }
        }
      }
      if (bytes === null) {
        bytes = readDeclarative();
        setCurrent(meta, bytes);
      }
      // Read-triggered rules run after the value/hook completed; their state changes
      // affect subsequent reads (the value being returned is already computed).
      applyRules(link, 'read', meta, undefined);
      return { value: bytes.toString('base64') };
    },

    prepareWrite(linkToken, { serviceUuid, characteristicUuid, bytes, withResponse, requestId, offset = 0, final = true } = {}) {
      const link = linkFor(linkToken);
      assertPaired(link);
      const meta = lookupCharacteristic(serviceUuid, characteristicUuid);
      if (typeof withResponse !== 'boolean') throw new GattError(ATT_WRITE_NOT_PERMITTED, 'Unsupported write type');
      if (withResponse ? !(meta.mask & 0x08) : !(meta.mask & 0x04)) throw new GattError(ATT_WRITE_NOT_PERMITTED, 'Unsupported write type');
      if (!Number.isInteger(offset) || offset < 0) {
        clearPendingWrite(link, meta.key);
        throw new GattError(ATT_INVALID_OFFSET, 'Invalid offset');
      }
      if (typeof final !== 'boolean') {
        clearPendingWrite(link, meta.key);
        throw new GattError(ATT_INVALID_ATTRIBUTE_VALUE_LENGTH, 'Invalid final');
      }
      if (!Buffer.isBuffer(bytes)) bytes = Buffer.from(bytes ?? []);
      const chunkLimit = chunkLimitFor(link);
      if (bytes.length > chunkLimit) {
        clearPendingWrite(link, meta.key);
        // Without an MTU the chunkLimit is the total write limit: keep the legacy text.
        const message = link.mtu != null
          ? 'Value exceeds MTU payload (' + chunkLimit + ' bytes)'
          : 'Value exceeds write limit (' + compiled.writeLimit + ' bytes)';
        throw new GattError(ATT_INVALID_ATTRIBUTE_VALUE_LENGTH, message);
      }
      const pending = link.pendingWrites.get(meta.key);
      const expectedOffset = pending ? pending.bytes.length : 0;
      if (offset !== expectedOffset) {
        clearPendingWrite(link, meta.key);
        throw new GattError(ATT_INVALID_OFFSET, 'Invalid offset');
      }
      if (!final) {
        const combined = pending ? Buffer.concat([pending.bytes, bytes]) : Buffer.from(bytes);
        // Reject an over-limit incomplete write as soon as its cumulative bytes cross
        // writeLimit (instead of accumulating an unbounded pending buffer until final):
        // the limit applies to the complete write, so no valid final fragment can make
        // this pending write succeed. Discard it and report the same 0x0D/error text.
        if (combined.length > compiled.writeLimit) {
          clearPendingWrite(link, meta.key);
          throw new GattError(ATT_INVALID_ATTRIBUTE_VALUE_LENGTH, 'Value exceeds write limit (' + compiled.writeLimit + ' bytes)');
        }
        // First fragment consumes the characteristic write fault; later fragments never do.
        if (offset === 0) consumeFault(link, meta, 'write');
        link.pendingWrites.set(meta.key, { bytes: combined });
        return { kind: 'write', linkToken, requestId, meta, bytes: Buffer.from(bytes), offset, final: false };
      }
      const merged = pending ? Buffer.concat([pending.bytes, bytes]) : Buffer.from(bytes);
      if (merged.length > compiled.writeLimit) {
        clearPendingWrite(link, meta.key);
        throw new GattError(ATT_INVALID_ATTRIBUTE_VALUE_LENGTH, 'Value exceeds write limit (' + compiled.writeLimit + ' bytes)');
      }
      // Single-block writes keep consuming their write fault at offset 0; continuations do not.
      if (offset === 0) consumeFault(link, meta, 'write');
      clearPendingWrite(link, meta.key);
      return { kind: 'write', linkToken, requestId, meta, bytes: merged, offset: 0, final: true };
    },

    // Pre-acknowledgement hook used by the WS server: rules are evaluated in array
    // order with first-match-wins semantics. The first applicable write rule (matching
    // trigger, whenState and match) decides: if it carries fail -> GattError before the
    // success result; otherwise scanning stops and commitWrite applies that rule.
    // Invalid/oversized payloads are left to the normal validation pipeline so existing
    // error order and texts stay intact.
    checkWrite(linkToken, request = {}) {
      const link = linkFor(linkToken);
      if (!isPlainObject(request)) return;
      let payload;
      if (typeof request.value === 'string') {
        payload = Buffer.from(request.value, 'base64');
        if (payload.toString('base64') !== request.value) return; // invalid value stays server-side 0x0D
      } else if (Buffer.isBuffer(request.bytes)) payload = request.bytes;
      else if (request.bytes instanceof Uint8Array) payload = Buffer.from(request.bytes);
      else return;
      assertPaired(link);
      const meta = lookupCharacteristic(request.serviceUuid, request.characteristicUuid);
      const { withResponse } = request;
      if (withResponse !== undefined) {
        if (typeof withResponse !== 'boolean') throw new GattError(ATT_WRITE_NOT_PERMITTED, 'Unsupported write type');
        if (withResponse ? !(meta.mask & 0x08) : !(meta.mask & 0x04)) throw new GattError(ATT_WRITE_NOT_PERMITTED, 'Unsupported write type');
      }
      const offset = request.offset === undefined ? 0 : request.offset;
      const final = request.final === undefined ? true : request.final;
      // Malformed offset/final values are reported by prepareWrite; skip fail evaluation.
      if (!Number.isInteger(offset) || offset < 0 || typeof final !== 'boolean') return;
      const chunkLimit = chunkLimitFor(link);
      const pending = link.pendingWrites.get(meta.key);
      const expectedOffset = pending ? pending.bytes.length : 0;
      // Offset/size mismatches are reported by prepareWrite (0x07 / 0x0D); let those win.
      if (offset !== expectedOffset || payload.length > chunkLimit) return;
      if (!final) return; // intermediate fragments never evaluate fail rules
      const merged = pending ? Buffer.concat([pending.bytes, payload]) : payload;
      if (merged.length > compiled.writeLimit) return;
      for (const rule of rules) {
        if (rule.on !== 'write' || rule.triggerKey !== meta.key) continue;
        if (rule.whenState !== undefined && rule.whenState !== link.behaviorState) continue;
        if (!rule.matches(merged)) continue;
        // First applicable rule wins: a normal rule stops the scan (applyRules will run
        // it on commitWrite), so a later fail rule can never jump ahead of it.
        if (!rule.fail) return;
        // Rejected final fragments discard any pending earlier fragments for this write.
        clearPendingWrite(link, meta.key);
        activity(link, 'behavior.fail', { rule: rule.name, status: rule.fail.status,
          characteristic: displayName(meta), payloadLength: merged.length }, request.requestId);
        throw new GattError(rule.fail.status, rule.fail.message);
      }
    },

    commitWrite(transaction) {
      if (!transaction || closed) return;
      const link = links.get(transaction.linkToken);
      if (!link || link.closed) return;
      // Intermediate fragments only accumulated pending bytes; effects run on the final block.
      if (transaction.final === false) return;
      const { meta, bytes, requestId } = transaction;
      setCurrent(meta, bytes);
      hooksWrite(link, meta, bytes, requestId);
      if (link.closed) return;
      applyRules(link, 'write', meta, bytes, requestId);
    },

    prepareSubscribe(linkToken, { serviceUuid, characteristicUuid, enabled } = {}) {
      const link = linkFor(linkToken);
      assertPaired(link);
      const meta = lookupCharacteristic(serviceUuid, characteristicUuid);
      if (!(meta.mask & 0x30)) throw new GattError(ATT_WRITE_NOT_PERMITTED, 'Characteristic does not support notifications');
      if (typeof enabled !== 'boolean') throw new GattError(ATT_INVALID_ATTRIBUTE_VALUE_LENGTH, 'Unsupported operation');
      consumeFault(link, meta, 'subscribe');
      return { kind: 'subscribe', linkToken, meta, enabled };
    },

    commitSubscribe(transaction) {
      if (!transaction || closed) return;
      const link = links.get(transaction.linkToken);
      if (!link || link.closed) return;
      const { meta, enabled } = transaction;
      if (enabled) {
        const wasSubscribed = link.subscriptions.has(meta.key);
        link.subscriptions.add(meta.key);
        if (!wasSubscribed) {
          for (const stream of streams) {
            if (stream.start === 'subscribe' && stream.key === meta.key) startStream(link, stream);
          }
        }
      } else {
        link.subscriptions.delete(meta.key);
        cancelDelayedNotifications(link, meta.key);
        dropQueued(link, (packet) => packet.key === meta.key);
        link.pendingAck.delete(meta.key);
        for (const [id, record] of [...link.streams.entries()]) {
          if (record.stream.start === 'subscribe' && record.stream.key === meta.key) stopStream(link, id);
        }
        if (link.pendingAck.size === 0 && link.queue.length) scheduleFlush(link, 0);
      }
      hooksSubscribe(link, meta, enabled, transaction.requestId);
      // Subscribe rules fire only when enabling a subscription, after the link is subscribed.
      if (enabled) applyRules(link, 'subscribe', meta, undefined, transaction.requestId);
    },

    notifyManual(linkToken, { value, target } = {}) {
      const link = linkFor(linkToken);
      assertPaired(link);
      if (typeof value !== 'string') throw new GattError(ATT_INVALID_ATTRIBUTE_VALUE_LENGTH, 'Invalid notification value');
      const bytes = Buffer.from(value, 'base64');
      if (bytes.toString('base64') !== value) throw new GattError(ATT_INVALID_ATTRIBUTE_VALUE_LENGTH, 'Invalid notification value');
      let meta;
      if (target !== undefined && target !== null) {
        if (!isPlainObject(target)) throw new GattError(ATT_INVALID_ATTRIBUTE_VALUE_LENGTH, '通知目标格式无效');
        meta = lookupCharacteristic(target.serviceUuid, target.characteristicUuid);
        if (!(meta.mask & 0x30)) throw new GattError(ATT_WRITE_NOT_PERMITTED, 'Notification is not supported');
        if (!link.subscriptions.has(meta.key)) throw new Error('Link is not subscribed');
      } else {
        const candidates = Array.from(characteristics.values()).filter((entry) => entry.mask & 0x30);
        if (!candidates.length) throw new GattError(ATT_WRITE_NOT_PERMITTED, 'Notification is not supported');
        if (candidates.length === 1) meta = candidates[0];
        else {
          const subscribed = candidates.filter((entry) => link.subscriptions.has(entry.key));
          if (subscribed.length === 0) throw new Error('Link is not subscribed');
          if (subscribed.length > 1) throw new Error('请选择要通知的特征');
          meta = subscribed[0];
        }
        if (!link.subscriptions.has(meta.key)) throw new Error('Link is not subscribed');
      }
      setCurrent(meta, bytes);
      queuePacket(link, { serviceUuid: meta.serviceUuid, characteristicUuid: meta.characteristicUuid, key: meta.key, bytes });
    },

    readDescriptor(linkToken, { serviceUuid, characteristicUuid, descriptorUuid } = {}) {
      const link = linkFor(linkToken);
      assertPaired(link);
      const meta = lookupCharacteristic(serviceUuid, characteristicUuid);
      let uuid;
      try { uuid = wireUuid(descriptorUuid); } catch { throw new GattError(ATT_ATTRIBUTE_NOT_FOUND, 'Unknown descriptor'); }
      const descriptor = meta.descriptors.get(uuid);
      if (!descriptor) throw new GattError(ATT_ATTRIBUTE_NOT_FOUND, 'Unknown descriptor');
      if (!descriptor.readable) throw new GattError(ATT_READ_NOT_PERMITTED, 'Descriptor is not readable');
      consumeFault(link, meta, 'descriptorRead');
      const descriptorKey = meta.key + '#' + uuid;
      const stored = descriptorValues.get(descriptorKey) ?? Buffer.alloc(0);
      const ctx = evalCtx(link);
      const readDeclarative = () => (descriptor.read !== undefined
        ? evaluateValue(descriptor.read, ctx)
        : Buffer.from(stored));
      let declarative = null;
      let declarativeComputed = false;
      const getDeclarative = () => {
        if (!declarativeComputed) { declarative = readDeclarative(); declarativeComputed = true; }
        return declarative;
      };
      if (hooks && typeof hooks.onDescriptorRead === 'function') {
        let eventBytes;
        try { eventBytes = getDeclarative(); } catch { eventBytes = Buffer.from(stored); }
        try {
          const result = hooks.onDescriptorRead(descriptorHookEvent(link, meta, descriptor, eventBytes));
          if (result !== undefined) {
            if (isPlainObject(result) && !ArrayBuffer.isView(result)) {
              // Effects form: validate all effects and the optional value override first.
              const plan = prepareHookEffects(link, result);
              const value = result.value !== undefined ? hookBytes(result.value, 'hook onDescriptorRead.value') : getDeclarative();
              descriptorValues.set(descriptorKey, value);
              commitHookEffects(link, plan);
              return { value: value.toString('base64') };
            }
            const bytes = hookBytes(result, 'hook onDescriptorRead');
            descriptorValues.set(descriptorKey, bytes);
            return { value: bytes.toString('base64') };
          }
        } catch (error) {
          activity(link, 'behavior.error', { reason: error.message, hook: 'onDescriptorRead' });
        }
      }
      const bytes = getDeclarative();
      descriptorValues.set(descriptorKey, bytes);
      return { value: bytes.toString('base64') };
    },

    writeDescriptor(linkToken, { serviceUuid, characteristicUuid, descriptorUuid, value } = {}) {
      const link = linkFor(linkToken);
      assertPaired(link);
      const meta = lookupCharacteristic(serviceUuid, characteristicUuid);
      let uuid;
      try { uuid = wireUuid(descriptorUuid); } catch { throw new GattError(ATT_ATTRIBUTE_NOT_FOUND, 'Unknown descriptor'); }
      const descriptor = meta.descriptors.get(uuid);
      if (!descriptor) throw new GattError(ATT_ATTRIBUTE_NOT_FOUND, 'Unknown descriptor');
      if (!descriptor.writable) throw new GattError(ATT_WRITE_NOT_PERMITTED, 'Descriptor is not writable');
      if (typeof value !== 'string') throw new GattError(ATT_INVALID_ATTRIBUTE_VALUE_LENGTH, 'Invalid descriptor value');
      const bytes = Buffer.from(value, 'base64');
      if (bytes.toString('base64') !== value) throw new GattError(ATT_INVALID_ATTRIBUTE_VALUE_LENGTH, 'Invalid descriptor value');
      consumeFault(link, meta, 'descriptorWrite');
      const descriptorKey = meta.key + '#' + uuid;
      descriptorValues.set(descriptorKey, bytes);
      activity(link, 'descriptor.write', { characteristic: displayName(meta), descriptorUuid: uuid, length: bytes.length });
      if (hooks && typeof hooks.onDescriptorWrite === 'function') {
        try {
          const effects = hooks.onDescriptorWrite(descriptorHookEvent(link, meta, descriptor, bytes));
          if (effects !== undefined) applyHookEffects(link, effects);
        } catch (error) { activity(link, 'behavior.error', { reason: error.message, hook: 'onDescriptorWrite' }); }
      }
      return {};
    },

    pair(linkToken) {
      const link = linkFor(linkToken);
      link.paired = true;
      activity(link, 'pair.complete', {});
      return {};
    },

    // Optional WS mtu.request: updates this link's MTU, which drives the per-chunk
    // payload threshold (chunkLimit = min(mtu - 3, writeLimit)). The total write
    // limit itself never changes.
    requestMtu(linkToken, requested) {
      const link = linkFor(linkToken);
      if (!Number.isInteger(requested) || requested < 23 || requested > 517) {
        throw new GattError(ATT_INVALID_ATTRIBUTE_VALUE_LENGTH, 'requested mtu 必须为 23–517 的整数');
      }
      const granted = Math.min(requested, compiled.options?.mtu ?? 517);
      link.mtu = granted;
      activity(link, 'mtu.changed', { requested, mtu: granted, maxWriteLength: compiled.writeLimit });
      return { mtu: granted, maxWriteLength: compiled.writeLimit };
    },

    ackIndication(linkToken, { serviceUuid, characteristicUuid, notificationId } = {}) {
      const link = linkFor(linkToken);
      const meta = lookupCharacteristic(serviceUuid, characteristicUuid);
      if (typeof notificationId !== 'string' || !notificationId) throw new GattError(ATT_INVALID_ATTRIBUTE_VALUE_LENGTH, 'Indication acknowledgement requires notificationId');
      const pending = link.pendingAck.get(meta.key);
      if (!pending) throw new Error('No pending indication');
      if (notificationId !== pending.notificationId) throw new Error('Indication acknowledgement does not match');
      link.pendingAck.delete(meta.key);
      activity(link, 'indication.ack', { characteristic: displayName(meta), notificationId: pending.notificationId });
      scheduleFlush(link, 0);
      return {};
    },

    stateSnapshot() { return clone(state); },

    linkStateSnapshot(linkToken) {
      const link = links.get(linkToken);
      if (!link || link.closed) return {};
      return clone(link.linkState);
    },

    setState(patch) {
      if (!isPlainObject(patch)) throw new Error('设备状态必须为 JSON 对象');
      let copy;
      try { copy = clone(patch); } catch { throw new Error('设备状态必须为有效的 JSON 对象'); }
      const keys = Object.keys(copy);
      for (const key of keys) {
        if (key.startsWith('link.')) throw new Error('setState 仅支持设备状态，不能设置 link. 开头的 key：' + key);
      }
      // Apply dot-path patches to a draft first so an invalid key never leaves a partial state.
      const draft = clone(state);
      for (const key of keys) setPath(draft, key, copy[key]);
      for (const key of Object.keys(state)) delete state[key];
      for (const [key, value] of Object.entries(draft)) state[key] = value;
      if (keys.length) activity(null, 'state.change', { keys, manual: true });
      return clone(state);
    },

    close() {
      if (closed) return;
      closed = true;
      for (const link of [...links.values()]) cleanupLink(link);
      links.clear();
      if (ownsScheduler) scheduler.close();
    },
  };
}
