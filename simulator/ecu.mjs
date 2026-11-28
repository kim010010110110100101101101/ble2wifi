import { hexBytes } from './protocol.mjs';
import { createElm327State, elm327Reply } from './elm327.mjs';

const kinds = 'PCBU';
const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const byteHex = (byte) => byte.toString(16).toUpperCase().padStart(2, '0');
const knownPidSizes = { '04': 1, '05': 1, '0B': 1, '0C': 2, '0D': 1, '0F': 1, '10': 2, '11': 1, '2F': 1, '42': 2 };
const faultModes = { 3: 'dtcs', 7: 'pendingDtcs', 10: 'permanentDtcs' };

function compileFaults(value, label) {
  if (!Array.isArray(value) || value.length > 127) throw new Error(`${label}需要最多 127 个故障码`);
  const faults = value.map((code) => {
    if (typeof code !== 'string' || !/^[PCBU][0-3][\dA-F]{3}$/i.test(code) || /^P0000$/i.test(code)) {
      throw new Error(`${label}的故障码格式无效，例如 P0133`);
    }
    return kinds.indexOf(code[0].toUpperCase()) * 0x4000 + Number.parseInt(code.slice(1), 16);
  });
  if (new Set(faults).size !== faults.length) throw new Error(`${label}的故障码重复`);
  return faults;
}

function compileNode(node, index) {
  const label = `ECU ${index + 1}`;
  if (!isRecord(node)) throw new Error(`${label}需要对象配置`);
  const { requestId = '7E0', responseId = '7E8', pids = {}, vin } = node;
  for (const id of [requestId, responseId]) {
    if (typeof id !== 'string' || !/^[0-7][\dA-F]{2}$/i.test(id) || id.toUpperCase() === '7DF') {
      throw new Error(`${label}需要有效的 11 位物理 CAN 地址，例如 7E0 / 7E8`);
    }
  }
  if (vin !== undefined && (typeof vin !== 'string' || !/^[A-HJ-NPR-Z0-9]{17}$/.test(vin))) {
    throw new Error(`${label}的 VIN 必须为 17 位大写字母或数字，且不含 I、O、Q`);
  }
  if (!isRecord(pids)) throw new Error(`${label}的 pids 需要对象`);
  const samples = new Map();
  for (const [key, input] of Object.entries(pids)) {
    const pid = Number.parseInt(key, 16);
    if (!/^[\dA-F]{2}$/i.test(key) || pid % 32 === 0 || pid === 1 || samples.has(pid)) {
      throw new Error(`${label}的 PID ${key} 无效、重复或由模拟器自动生成`);
    }
    const sequence = Array.isArray(input) ? input : [input];
    if (!sequence.length || sequence.length > 256) throw new Error(`${label}的 PID ${key} 需要 1–256 个采样值`);
    const values = sequence.map((value) => hexBytes(value));
    const width = knownPidSizes[key.toUpperCase()] ?? values[0].length;
    if (width > 8 || values.some((value) => value.length !== width)) {
      throw new Error(`${label}的 PID ${key} 采样值字节宽度无效`);
    }
    samples.set(pid, values);
  }
  const faults = Object.fromEntries(Object.values(faultModes).map((key) => [key, compileFaults(node[key] ?? [], `${label} ${key}`)]));
  return { requestId: requestId.toUpperCase(), responseId: responseId.toUpperCase(), samples, faults, vin };
}

export function compileEcu(config) {
  if (config === undefined) return undefined;
  if (!isRecord(config) || !['obd2', 'elm327'].includes(config.format)) throw new Error('ECU format 需要 obd2 或 elm327');
  const { format, ecus, voltage = 12.6 } = config;
  if (!Array.isArray(ecus) || ecus.length < 1 || ecus.length > (format === 'obd2' ? 1 : 8)) {
    throw new Error(format === 'obd2' ? '二进制 OBD-II 项目需要一个 ECU' : 'ELM327 项目需要 1–8 个 ECU');
  }
  if (!Number.isFinite(voltage) || voltage < 0 || voltage > 60) throw new Error('接头电压必须为 0–60 V');
  const nodes = ecus.map(compileNode);
  for (const key of ['requestId', 'responseId']) {
    if (new Set(nodes.map((node) => node[key])).size !== nodes.length) throw new Error(`ECU ${key} 不能重复`);
  }
  return { format, nodes, voltage, config: structuredClone(config) };
}

function bitmap(supported, base) {
  const value = Buffer.alloc(4);
  for (const pid of supported) {
    const offset = pid - base - 1;
    if (offset >= 0 && offset < 31) value[offset >> 3] |= 0x80 >> (offset % 8);
  }
  if (supported.some((pid) => pid > base + 32)) value[3] |= 1;
  return value;
}

function liveData(node, pids, state) {
  if (!pids.length || pids.length > 6) return null;
  const parts = [Buffer.from([0x41])];
  const supported = [1, ...node.samples.keys()];
  for (const pid of pids) {
    const sequence = node.samples.get(pid);
    let value;
    if (pid === 0 || (pid % 32 === 0 && supported.some((candidate) => candidate > pid))) {
      value = bitmap(supported, pid);
    } else if (pid === 1) {
      const count = state.cleared.has(node) ? 0 : node.faults.dtcs.length;
      value = Buffer.from([count ? 0x80 | count : 0, 0x07, 0, 0]);
    } else if (sequence) {
      const index = state.samples.get(sequence) ?? 0;
      value = sequence[index];
      state.samples.set(sequence, (index + 1) % sequence.length);
    }
    if (value) parts.push(Buffer.from([pid]), value);
  }
  return parts.length > 1 ? Buffer.concat(parts) : null;
}

function ecuReply(node, body, state) {
  const [mode, pid] = body;
  if (mode === 1) return liveData(node, body.subarray(1), state);
  if (mode === 9 && body.length === 2) {
    if (pid === 0) return Buffer.concat([Buffer.from([0x49, 0]), bitmap(node.vin ? [2] : [], 0)]);
    if (pid === 2 && node.vin) return Buffer.from([0x49, 2, 1, ...Buffer.from(node.vin, 'ascii')]);
  }
  if (body.length !== 1) return null;
  if (mode === 4) {
    state.cleared.add(node);
    return Buffer.from([0x44]);
  }
  const key = faultModes[mode];
  if (!key) return null;
  const faults = state.cleared.has(node) && mode !== 10 ? [] : node.faults[key];
  const bytes = Buffer.alloc(2 + faults.length * 2);
  bytes[0] = mode + 0x40;
  bytes[1] = faults.length;
  faults.forEach((fault, index) => bytes.writeUInt16BE(fault, 2 + index * 2));
  return bytes;
}

export function createEcuSession(compiled) {
  let state = { samples: new Map(), cleared: new Set(), adapter: createElm327State() };
  return {
    prepare(body) {
      // Queue and frame validation can fail. Apply state only after the caller accepts the reply.
      const next = { samples: new Map(state.samples), cleared: new Set(state.cleared), adapter: { ...state.adapter } };
      const query = (request, target = '7DF', receiveId = null, limit = null) => {
        const replies = [];
        for (const node of compiled.nodes) {
          if ((target !== '7DF' && node.requestId !== target) || (receiveId && node.responseId !== receiveId)) continue;
          const data = ecuReply(node, request, next);
          if (data) replies.push({ id: node.responseId, data });
          if (replies.length === limit) break;
        }
        return replies;
      };
      const reply = compiled.format === 'elm327' ? elm327Reply(body, next.adapter, query, compiled.voltage) : {
        name: `OBD-II ${[...body.subarray(0, 7)].map(byteHex).join(' ')}`,
        values: query(body).map(({ data }) => data),
      };
      if (!reply.values.length) return null;
      return { ...reply, commit: () => { state = next; } };
    },
  };
}
