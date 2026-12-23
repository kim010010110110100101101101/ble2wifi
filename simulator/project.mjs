import { randomUUID } from 'node:crypto';
import { compileProtocol, describePacket, protocolPresets } from './protocol.mjs';
import { compileEcu, createEcuSession } from './ecu.mjs';
import { scenarioOptions } from './scenario.mjs';
import { compileThinkcar, createThinkcarSession } from './thinkcar.mjs';

export function wireUuid(value) {
  if (typeof value !== 'string') throw new Error('服务或特征 UUID 无效');
  const uuid = value.toLowerCase();
  if (/^[\da-f]{4}$/.test(uuid)) return `0000${uuid}-0000-1000-8000-00805f9b34fb`;
  if (/^[\da-f]{8}$/.test(uuid)) return `${uuid}-0000-1000-8000-00805f9b34fb`;
  if (!/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/.test(uuid)) throw new Error('服务或特征 UUID 无效');
  return uuid;
}

export function compileProject(config = {}) {
  if (config.version !== undefined && config.version !== 2) throw new Error('不支持的项目配置版本');
  const project = { name: 'BLE2WiFi Project', address: '02:00:00:00:00:01', serviceUuid: 'FFF0',
    writeCharacteristicUuid: 'FFF2', notifyCharacteristicUuid: 'FFF1', writeProperties: 4, chunkSize: 20, notificationIntervalMs: 0,
    responseDelayMinMs: 0, responseDelayMaxMs: 0, thinkcarMode: 'off', thinkcarLicenseScenario: 'pass', ...config.project };
  if (typeof project.name !== 'string' || !project.name.trim() || project.name.length > 64) throw new Error('项目外设名称必须为 1–64 个字符');
  project.address = typeof project.address === 'string' ? project.address.trim().toUpperCase() : '';
  if (!/^(?:[\dA-F]{2}:){5}[\dA-F]{2}$/.test(project.address)) throw new Error('项目 MAC 地址格式无效');
  for (const key of ['serviceUuid', 'writeCharacteristicUuid', 'notifyCharacteristicUuid']) project[key] = wireUuid(project[key]);
  if (![4, 8, 12].includes(project.writeProperties)) throw new Error('写入属性需要为 4、8 或 12');
  if (!Number.isInteger(project.chunkSize) || project.chunkSize < 1 || project.chunkSize > 512 ||
      !Number.isInteger(project.notificationIntervalMs) || project.notificationIntervalMs < 0 || project.notificationIntervalMs > 60000) {
    throw new Error('通知分片大小需要为 1–512，间隔需要为 0–60000 毫秒');
  }
  const { responseDelayMinMs, responseDelayMaxMs } = project;
  if (!Number.isInteger(responseDelayMinMs) || !Number.isInteger(responseDelayMaxMs) ||
      responseDelayMinMs < 0 || responseDelayMaxMs > 60000 || responseDelayMinMs > responseDelayMaxMs) {
    throw new Error('回包延迟需要为 0–60000 毫秒的整数，最短不能大于最长');
  }
  const ecu = compileEcu(config.ecu);
  const codec = compileProtocol(config.protocol ?? protocolPresets()[ecu?.format === 'elm327' ? 'elm327' : 'raw']);
  const scenario = scenarioOptions(config.scenario);
  const thinkcar = compileThinkcar(project, codec);
  if (ecu?.format === 'elm327') {
    if (scenario.retry === 'repeat') throw new Error('ELM327 项目的重复请求须视为新指令');
    for (const [direction, end] of [['request', '0D'], ['response', '3E']]) {
      const last = codec.profile[direction].at(-1);
      if (last.type !== 'literal' || !hexEqual(last.hex, end)) throw new Error('ELM327 请求需要以 0D 结束，响应需要以 3E 结束');
    }
  }
  return { project, codec, protocol: codec.profile, scenario, ecu, thinkcar };
}

function hexEqual(value, expected) {
  return value.replace(/\s/g, '').toUpperCase() === expected;
}

export function createProjectMatcher(compiled) {
  const matcher = compiled.createSession(compiled.scenario);
  if (!compiled.ecu && !compiled.thinkcar) return matcher;
  const ecu = compiled.ecu && createEcuSession(compiled.ecu);
  const thinkcar = compiled.thinkcar && createThinkcarSession(compiled.thinkcar);
  return {
    get step() { return matcher.step; },
    get state() { return matcher.state; },
    handle(body, prepare = () => {}) {
      let reply = thinkcar?.prepare(body);
      let rule;
      if (!reply) {
        rule = matcher.handle(body, prepare);
        if (!rule.error) return rule;
        reply = ecu?.prepare(body);
      }
      if (!reply) return rule;
      const result = { name: reply.name, values: reply.values.map((bytes) => bytes.toString('base64')),
        state: matcher.state, step: matcher.step, delayMs: 0 };
      prepare(result);
      reply.commit();
      return result;
    },
  };
}

export function createProjectSession({ compiled, emit, activity }) {
  const { codec, project, scenario: options } = compiled;
  const { responseDelayMinMs, responseDelayMaxMs } = project;
  const decoder = codec.createDecoder('request');
  const matcher = createProjectMatcher(compiled);
  const counters = {};
  const outgoing = [];
  const queueLimit = 1024 * 1024;
  let queuedBytes = 0;
  let sendTimer;
  let receiveTimer;
  let closed = false;
  let lastRequest;
  let lastResponses;
  let lastResult;
  let lastFields;
  let nextSendAt = 0;
  function flush() {
    clearTimeout(sendTimer);
    while (!closed && outgoing.length) {
      const job = outgoing[0];
      const delay = job.at - Date.now();
      if (delay > 0) { sendTimer = setTimeout(flush, delay); return; }
      const { packet, result } = job;
      if (!job.offset) activity('protocol.response', { packet: describePacket(packet), state: result.state, step: result.step });
      const end = Math.min(packet.wire.length, job.offset + project.chunkSize);
      const bytes = packet.wire.subarray(job.offset, end);
      emit(bytes.toString('base64'));
      queuedBytes -= bytes.length;
      job.offset = end;
      if (end === packet.wire.length) {
        outgoing.shift();
        if (outgoing.length) outgoing[0].at = Math.max(outgoing[0].at, Date.now() + project.notificationIntervalMs);
      } else job.at = Date.now() + project.notificationIntervalMs;
    }
  }
  function checkQueue(packets) {
    if (queuedBytes + packets.reduce((sum, packet) => sum + packet.wire.length, 0) > queueLimit) throw new Error('待发送协议帧超过 1 MiB，请降低请求频率或通知间隔');
  }
  function sendPacket(packet, result, readyAt = Date.now()) {
    const start = Math.max(readyAt, nextSendAt);
    const part = Math.ceil(packet.wire.length / project.chunkSize);
    outgoing.push({ packet, result, offset: 0, at: start });
    queuedBytes += packet.wire.length;
    nextSendAt = start + part * project.notificationIntervalMs;
    flush();
  }
  function sendResponses(responses, result, ruleDelayMs = result.delayMs) {
    if (!responses.length) return;
    const range = responseDelayMaxMs - responseDelayMinMs;
    const extraDelayMs = responseDelayMinMs + (range ? Math.floor(Math.random() * (range + 1)) : 0);
    const readyAt = Date.now() + ruleDelayMs + extraDelayMs;
    for (const response of responses) sendPacket(response, result, readyAt);
  }
  function respond(packet) {
    activity('protocol.request', { packet: describePacket(packet), state: matcher.state, step: matcher.step });
    if (options.retry === 'repeat' && lastRequest?.equals(packet.wire)) {
      try {
        checkQueue(lastResponses);
        activity('scenario.retry', { step: lastResult.step, state: lastResult.state });
        sendResponses(lastResponses, lastResult, 0);
      } catch (error) { activity('protocol.error', { reason: error.message, phase: 'encode' }); }
      return;
    }
    try {
      const nextCounters = { ...counters };
      let responses;
      const result = matcher.handle(packet.body, (matched) => {
        responses = matched.values.map((value) => codec.encode('response', Buffer.from(value, 'base64'), { request: packet.fields, counters: nextCounters }));
        checkQueue(responses);
      });
      if (result.error) {
        activity('mock.miss', { fallback: result.error, expected: result.expected, state: result.state, step: result.step,
          request: { header: packet.header.subarray(0, 4).toString('hex'), prefix: packet.body.subarray(0, 3).toString('hex'),
            length: packet.body.length, sequence: packet.fields.sequence } });
        return;
      }
      Object.assign(counters, nextCounters);
      lastRequest = Buffer.from(packet.wire);
      lastFields = packet.fields;
      lastResponses = responses;
      lastResult = result;
      activity('mock.hit', { rule: result.name, noResponse: !responses.length, state: result.state, step: result.step });
      sendResponses(responses, result);
    } catch (error) { activity('protocol.error', { reason: error.message, phase: 'encode' }); }
  }
  return {
    write(bytes) {
      if (closed) return;
      clearTimeout(receiveTimer);
      for (const result of decoder.feed(bytes)) {
        if (result.error) activity('protocol.error', { reason: result.error, phase: 'decode', raw: result.raw.toString('base64') });
        else respond(result.packet);
      }
      if (decoder.pendingBytes) receiveTimer = setTimeout(() => {
        activity('protocol.error', { reason: '协议帧接收超时', phase: 'decode', discardedBytes: decoder.reset() });
      }, codec.receiveTimeoutMs);
    },
    notify(body) {
      if (closed) throw new Error('Link is no longer connected');
      const nextCounters = { ...counters };
      const packet = codec.encode('response', body, { request: lastFields ?? {}, counters: nextCounters });
      checkQueue([packet]);
      Object.assign(counters, nextCounters);
      sendPacket(packet, { state: matcher.state, step: matcher.step });
    },
    close() {
      closed = true;
      clearTimeout(receiveTimer);
      clearTimeout(sendTimer);
      outgoing.length = 0;
      queuedBytes = 0;
      decoder.reset();
    },
  };
}

export function projectDevice(project) {
  return { deviceId: project.deviceId ?? randomUUID(), name: project.name, address: project.address, rssi: -42, serviceUuids: [project.serviceUuid] };
}
