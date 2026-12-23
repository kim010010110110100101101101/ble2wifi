const types = new Set(['literal', 'uint', 'length', 'body', 'checksum']);
const algorithms = { xor8: 1, sum8: 1, sum16: 2, crc8: 1, crc16: 2, crc32: 4 };
const crcDefaults = {
  crc8: { polynomial: 0x07, initial: 0, xorOut: 0, reflectIn: false, reflectOut: false },
  crc16: { polynomial: 0x1021, initial: 0xffff, xorOut: 0, reflectIn: false, reflectOut: false },
  crc32: { polynomial: 0x04c11db7, initial: 0xffffffff, xorOut: 0xffffffff, reflectIn: true, reflectOut: true },
};
export const maximumFrameLength = 65536;

function integer(value, label, min = 0, max = 0xffffffff) {
  if (!Number.isSafeInteger(value) || value < min || value > max) throw new Error(`${label}必须为 ${min}–${max} 的整数`);
  return value;
}

export function hexBytes(value, empty = false) {
  if (typeof value !== 'string' || value.length > maximumFrameLength * 4) throw new Error('Hex 内容无效');
  const hex = value.replace(/\s/g, '');
  if ((!hex && !empty) || !/^(?:[\da-f]{2})*$/i.test(hex)) throw new Error('Hex 必须由完整的十六进制字节组成');
  return Buffer.from(hex, 'hex');
}

export function protocolPresets() {
  const fields = (header, response) => [
    { name: 'header', type: 'literal', hex: header },
    { name: 'length', type: 'length', bytes: 2, endian: 'be', count: 'body', adjustment: 1 },
    { name: 'sequence', type: 'uint', bytes: 1, source: response ? 'request' : 'counter', initial: 0, step: 1 },
    { name: 'body', type: 'body' },
    { name: 'checksum', type: 'checksum', algorithm: 'xor8', from: 2 },
  ];
  const presets = {
    raw: { name: 'Raw Bytes', maxFrameLength: 512, receiveTimeoutMs: 5000,
      request: [{ name: 'body', type: 'body' }], response: [{ name: 'body', type: 'body' }] },
    elm327: { name: 'ELM327 · Text Commands', maxFrameLength: 16384, receiveTimeoutMs: 5000,
      request: [{ name: 'body', type: 'body' }, { name: 'carriageReturn', type: 'literal', hex: '0D' }],
      response: [{ name: 'body', type: 'body' }, { name: 'prompt', type: 'literal', hex: '3E' }] },
    vci: { name: 'VCI · 55AA / XOR', maxFrameLength: 32774, receiveTimeoutMs: 5000,
      request: fields('55 AA F0 F8', false), response: fields('55 AA F8 F0', true) },
  };
  presets.vciBody = structuredClone(presets.vci);
  presets.vciBody.name = 'VCI · Separate Message Types / XOR';
  for (const direction of ['request', 'response']) {
    presets.vciBody[direction][1].adjustment = 3;
    presets.vciBody[direction].splice(3, 0,
      { name: 'messageType', type: 'uint', bytes: 1, ...(direction === 'request' ? { value: 0x21, validate: false } : { source: 'request', add: 0x40 }) },
      { name: 'subcommand', type: 'uint', bytes: 1, ...(direction === 'request' ? { value: 1, validate: false } : { source: 'request' }) });
  }
  return presets;
}

function reflected(value, bits) {
  let result = 0;
  for (let bit = 0; bit < bits; bit++) { result = result * 2 + (value & 1); value >>>= 1; }
  return result >>> 0;
}

export function checksum(bytes, field) {
  if (field.algorithm === 'xor8') return bytes.reduce((result, byte) => result ^ byte, 0);
  if (field.algorithm === 'sum8' || field.algorithm === 'sum16') {
    return bytes.reduce((result, byte) => result + byte, 0) % (field.algorithm === 'sum8' ? 256 : 65536);
  }
  const width = algorithms[field.algorithm] * 8;
  if (!crcDefaults[field.algorithm]) throw new Error('不支持的校验算法');
  const options = { ...crcDefaults[field.algorithm], ...field };
  const modulus = 2 ** width;
  const top = modulus / 2;
  let result = options.initial;
  for (let byte of bytes) {
    if (options.reflectIn) byte = reflected(byte, 8);
    result = (result ^ (byte * 2 ** (width - 8))) >>> 0;
    for (let bit = 0; bit < 8; bit++) {
      const carry = result >= top;
      result = (result * 2) % modulus;
      if (carry) result = (result ^ options.polynomial) >>> 0;
    }
  }
  if (options.reflectOut) result = reflected(result, width);
  return ((result ^ options.xorOut) >>> 0) % modulus;
}

function layout(fields, label, maxLength) {
  if (!Array.isArray(fields) || !fields.length || fields.length > 32) throw new Error(`${label}需要 1–32 个有序字段`);
  const names = new Set();
  let bodyIndex = -1;
  let lengthIndex = -1;
  const records = fields.map((input, index) => {
    const field = structuredClone(input);
    if (!field || field.name === 'frameEnd' || !/^[a-zA-Z][a-zA-Z0-9_]{0,31}$/.test(field.name) || names.has(field.name) || !types.has(field.type)) {
      throw new Error(`${label}第 ${index + 1} 个字段的名称或类型无效`);
    }
    names.add(field.name);
    if (field.type === 'body') {
      if (bodyIndex !== -1) throw new Error(`${label}只能有一个指令体字段`);
      bodyIndex = index;
      return { ...field, size: 0 };
    }
    if (field.type === 'literal') return { ...field, data: hexBytes(field.hex), size: hexBytes(field.hex).length };
    if (field.type === 'checksum') {
      if (!Object.hasOwn(algorithms, field.algorithm)) throw new Error(`${label}校验算法无效`);
      if (crcDefaults[field.algorithm]) {
        Object.assign(field, { ...crcDefaults[field.algorithm], ...field });
        const max = 2 ** (algorithms[field.algorithm] * 8) - 1;
        for (const key of ['polynomial', 'initial', 'xorOut']) integer(field[key], `${label} ${key}`, 0, max);
        if (typeof field.reflectIn !== 'boolean' || typeof field.reflectOut !== 'boolean') throw new Error('CRC 反射参数必须是布尔值');
      }
      field.bytes = algorithms[field.algorithm];
    } else {
      if (![1, 2, 4].includes(field.bytes)) throw new Error(`${label}整数字段宽度必须为 1、2 或 4 字节`);
      if (field.type === 'length') {
        if (lengthIndex !== -1) throw new Error(`${label}只能有一个长度字段`);
        lengthIndex = index;
        if (!['body', 'frame', 'afterLength'].includes(field.count ?? 'body')) throw new Error('长度统计范围无效');
        integer(field.adjustment ?? 0, '长度修正', -maximumFrameLength, maximumFrameLength);
      } else {
        if (field.source !== undefined && !['request', 'counter'].includes(field.source)) throw new Error('整数字段来源无效');
        integer(field.initial ?? 0, '计数器初值', 0, 2 ** (field.bytes * 8) - 1);
        integer(field.step ?? 1, '计数器步长', -maximumFrameLength, maximumFrameLength);
        integer(field.add ?? 0, '字段修正', -maximumFrameLength, maximumFrameLength);
        if (field.value !== undefined) integer(field.value, '固定整数', 0, 2 ** (field.bytes * 8) - 1);
        if (field.validate !== undefined && typeof field.validate !== 'boolean') throw new Error('整数字段 validate 必须为布尔值');
        if (field.allowRepeat !== undefined && typeof field.allowRepeat !== 'boolean') throw new Error('计数器 allowRepeat 必须为布尔值');
      }
    }
    if (field.endian !== undefined && !['le', 'be'].includes(field.endian)) throw new Error('字节序必须为 le 或 be');
    return { ...field, size: field.bytes };
  });
  if (bodyIndex === -1) throw new Error(`${label}缺少指令体字段`);
  if (lengthIndex > bodyIndex) throw new Error('长度字段必须位于指令体之前');
  let offset = 0;
  for (const field of records) { field.offset = offset; offset += field.size; }
  if (offset > maxLength) throw new Error('固定字段长度不能超过最大帧长');
  const first = records[0];
  const last = records.at(-1);
  const prefix = first.type === 'literal' ? first.data : Buffer.alloc(0);
  const suffix = last.type === 'literal' && records.length > 1 ? last.data : Buffer.alloc(0);
  const raw = records.length === 1;
  if (!raw && lengthIndex === -1 && !suffix.length) throw new Error('完整帧需要长度字段或固定结束符来确定边界');
  for (const field of records.filter(({ type }) => type === 'checksum')) {
    for (const boundary of [field.from ?? 0, field.to ?? field.name]) {
      if (typeof boundary === 'number') integer(boundary, '校验范围', -maxLength, maxLength);
      else if (typeof boundary !== 'string' || !names.has(boundary) && boundary !== 'frameEnd') throw new Error('校验范围需要字节偏移、字段名或 frameEnd');
    }
  }
  return { records, bodyIndex, lengthIndex, overhead: offset, prefix, suffix, raw };
}

const read = (buffer, field, offset) => field.endian === 'le' ? buffer.readUIntLE(offset, field.size) : buffer.readUIntBE(offset, field.size);
const write = (buffer, field, offset, value) => field.endian === 'le' ? buffer.writeUIntLE(value, offset, field.size) : buffer.writeUIntBE(value, offset, field.size);
const correctedInteger = (value, field) => {
  const modulus = 2 ** (field.size * 8);
  return ((value + (field.add ?? 0)) % modulus + modulus) % modulus;
};

export function compileProtocol(input = protocolPresets().raw) {
  const profile = structuredClone(input);
  if (!profile || typeof profile.name !== 'string' || !profile.name.trim() || profile.name.length > 64) throw new Error('协议名称必须为 1–64 个字符');
  const maxLength = integer(profile.maxFrameLength ?? 32774, '最大帧长', 1, maximumFrameLength);
  const timeout = integer(profile.receiveTimeoutMs ?? 5000, '接收超时', 10, 60000);
  const layouts = { request: layout(profile.request, '请求', maxLength), response: layout(profile.response, '响应', maxLength) };
  for (const field of layouts.response.records.filter((field) => field.type === 'uint' && field.source === 'request')) {
    const requestField = layouts.request.records.find((candidate) => candidate.name === (field.field ?? field.name));
    if (!requestField || !['uint', 'length', 'checksum'].includes(requestField.type)) throw new Error(`响应缺少可引用的请求整数字段 ${field.field ?? field.name}`);
  }
  let escape;
  if (profile.escape !== undefined) {
    escape = profile.escape;
    integer(escape.byte, '转义字节', 0, 255);
    integer(escape.xor, '转义 XOR', 1, 255);
    if (!Array.isArray(escape.bytes) || !escape.bytes.length || escape.bytes.length > 256) throw new Error('需要配置被转义的字节');
    escape.bytes.forEach((byte) => integer(byte, '被转义字节', 0, 255));
    if (!escape.bytes.includes(escape.byte)) throw new Error('被转义字节必须包含转义字节本身');
    for (const current of Object.values(layouts)) {
      if (current.raw || !current.prefix.length) throw new Error('转义协议需要固定帧头及长度字段或结束符');
      if (current.lengthIndex === -1 && !escape.bytes.includes(current.suffix[0])) throw new Error('结束符定界时必须转义结束符的首字节');
      if (current.lengthIndex === -1 && current.suffix[0] === escape.byte) throw new Error('结束符的首字节不能同时是转义标记；请使用长度字段或更换结束符');
    }
  }
  // Checksums cover the logical frame before byte escaping. Fixed outer literals are not escaped.
  function offsets(current, bodySize) {
    return new Map(current.records.map((field, index) => [field.name,
      field.offset + (index > current.bodyIndex ? bodySize : 0)]));
  }
  function expectedLength(current, field, bodySize) {
    const count = field.count ?? 'body';
    return bodySize + (count === 'frame' ? current.overhead : count === 'afterLength' ? current.overhead - field.offset - field.size : 0) + (field.adjustment ?? 0);
  }
  function totalLength(current, value) {
    const field = current.records[current.lengthIndex];
    const bodySize = value - expectedLength(current, field, 0);
    if (bodySize < 0 || bodySize + current.overhead > maxLength) throw new Error('协议帧长度错误或超出上限');
    return bodySize + current.overhead;
  }
  function calculate(frame, current, field, positions) {
    const at = positions.get(field.name);
    const boundary = (value) => typeof value === 'number' ? (value < 0 ? frame.length + value : value) :
      value === 'frameEnd' ? frame.length : positions.get(value);
    const start = boundary(field.from ?? 0);
    const end = boundary(field.to ?? field.name);
    if (start < 0 || end > frame.length || start > end) throw new Error('校验计算范围超出完整帧');
    const covered = Buffer.concat([frame.subarray(start, Math.min(end, at)), frame.subarray(Math.max(start, at + field.size), end)]);
    return checksum(covered, field);
  }
  function escapeFrame(frame, current) {
    if (!escape) return Buffer.from(frame);
    const bytes = [...current.prefix];
    for (const byte of frame.subarray(current.prefix.length, frame.length - current.suffix.length)) {
      if (escape.bytes.includes(byte)) bytes.push(escape.byte, byte ^ escape.xor);
      else bytes.push(byte);
    }
    return Buffer.from([...bytes, ...current.suffix]);
  }
  function terminatorAt(wire, current) {
    for (let index = current.prefix.length; index <= wire.length - current.suffix.length; index++) {
      if (escape && wire[index] === escape.byte) { index++; continue; }
      if (wire.subarray(index, index + current.suffix.length).equals(current.suffix)) return index;
    }
    return -1;
  }
  function packet(current, frame, wire, fields) {
    const bodyAt = current.records[current.bodyIndex].offset;
    const bodyEnd = frame.length - (current.overhead - bodyAt);
    return { frame, wire, fields, header: frame.subarray(0, bodyAt), body: frame.subarray(bodyAt, bodyEnd), end: frame.subarray(bodyEnd) };
  }
  function decode(direction, frame, wire = frame) {
    const current = layouts[direction];
    if (!current) throw new Error('协议方向无效');
    const bodySize = frame.length - current.overhead;
    if (bodySize < 0 || frame.length > maxLength) throw new Error('协议帧长度错误或超出上限');
    const positions = offsets(current, bodySize);
    const fields = Object.create(null);
    for (const field of current.records) {
      const at = positions.get(field.name);
      if (field.type === 'body') continue;
      if (field.type === 'literal') {
        if (!frame.subarray(at, at + field.size).equals(field.data)) throw new Error(`固定字段 ${field.name} 不匹配`);
      } else {
        const value = read(frame, field, at);
        fields[field.name] = value;
        if (field.type === 'length' && value !== expectedLength(current, field, bodySize)) throw new Error('协议长度字段错误');
        if (field.type === 'uint' && field.value !== undefined && !field.source && field.validate !== false && value !== correctedInteger(field.value, field)) throw new Error(`固定整数 ${field.name} 不匹配`);
        if (field.type === 'checksum' && value !== calculate(frame, current, field, positions)) throw new Error(`校验字段 ${field.name} 错误`);
      }
    }
    return packet(current, Buffer.from(frame), Buffer.from(wire), fields);
  }
  function encode(direction, body, { request = {}, counters = {} } = {}) {
    const current = layouts[direction];
    if (!current || !(body instanceof Uint8Array)) throw new Error('协议方向或指令体无效');
    if (current.overhead + body.length > maxLength) throw new Error('指令体超过协议最大帧长');
    const frame = Buffer.alloc(current.overhead + body.length);
    const positions = offsets(current, body.length);
    const nextCounters = { ...counters };
    for (const field of current.records) {
      const at = positions.get(field.name);
      if (field.type === 'literal') field.data.copy(frame, at);
      else if (field.type === 'body') Buffer.from(body).copy(frame, at);
      else if (field.type === 'length') write(frame, field, at, integer(expectedLength(current, field, body.length), '长度字段', 0, 2 ** (field.size * 8) - 1));
      else if (field.type === 'uint') {
        const key = `${direction}:${field.name}`;
        const modulus = 2 ** (field.size * 8);
        const source = field.source === 'request' ? request[field.field ?? field.name] :
          field.source === 'counter' ? nextCounters[key] ?? field.initial ?? 0 : field.value ?? 0;
        if (!Number.isSafeInteger(source)) throw new Error(`缺少请求字段 ${field.field ?? field.name}`);
        const value = correctedInteger(source, field);
        write(frame, field, at, value);
        if (field.source === 'counter') nextCounters[key] = ((source + (field.step ?? 1)) % modulus + modulus) % modulus;
      }
    }
    for (const field of current.records.filter(({ type }) => type === 'checksum')) write(frame, field, positions.get(field.name), calculate(frame, current, field, positions));
    const wire = escapeFrame(frame, current);
    if (!current.raw && current.lengthIndex === -1 && terminatorAt(wire, current) !== wire.length - current.suffix.length) {
      throw new Error('数据中包含提前出现的结束符，请配置长度字段或转义规则');
    }
    const encoded = decode(direction, frame, wire);
    Object.assign(counters, nextCounters);
    return encoded;
  }
  function createDecoder(direction = 'request') {
    const current = layouts[direction];
    if (!current) throw new Error('协议方向无效');
    let pending = Buffer.alloc(0);
    let lastAccepted;
    const expectedCounters = {};
    function extract() {
      if (current.raw) return { frame: pending, consumed: pending.length };
      const logical = [...current.prefix];
      let cursor = current.prefix.length;
      let target;
      let endAt;
      if (current.lengthIndex === -1) {
        endAt = terminatorAt(pending, current);
        if (endAt === -1) return null;
      }
      while (current.lengthIndex === -1 ? cursor < endAt : target === undefined || logical.length < target - current.suffix.length) {
        if (cursor >= pending.length) return null;
        let byte = pending[cursor++];
        if (escape && byte === escape.byte) {
          if (cursor >= pending.length || current.lengthIndex === -1 && cursor >= endAt) return null;
          byte = pending[cursor++] ^ escape.xor;
          if (!escape.bytes.includes(byte)) throw new Error('协议转义序列无效');
        }
        logical.push(byte);
        if (logical.length > maxLength) throw new Error('协议帧超出最大长度');
        if (current.lengthIndex !== -1 && target === undefined) {
          const field = current.records[current.lengthIndex];
          if (logical.length >= field.offset + field.size) target = totalLength(current, read(Buffer.from(logical), field, field.offset));
        }
      }
      if (pending.length < cursor + current.suffix.length) return null;
      const tail = pending.subarray(cursor, cursor + current.suffix.length);
      return { frame: Buffer.from([...logical, ...tail]), consumed: cursor + tail.length };
    }
    return {
      get pendingBytes() { return pending.length; },
      reset() { const count = pending.length; pending = Buffer.alloc(0); return count; },
      feed(chunk) {
        pending = Buffer.concat([pending, chunk]);
        const results = [];
        while (pending.length) {
          if (current.prefix.length) {
            if (pending.length < current.prefix.length && current.prefix.subarray(0, pending.length).equals(pending)) break;
            if (!pending.subarray(0, current.prefix.length).equals(current.prefix)) {
              let next = pending.indexOf(current.prefix, 1);
              if (next === -1) {
                next = pending.length;
                for (let size = Math.min(pending.length, current.prefix.length - 1); size > 0; size--) {
                  if (pending.subarray(-size).equals(current.prefix.subarray(0, size))) { next = pending.length - size; break; }
                }
              }
              results.push({ error: '请求帧头错误，已重新同步', raw: pending.subarray(0, next) });
              pending = pending.subarray(next);
              continue;
            }
          }
          let extracted;
          try {
            extracted = extract();
            if (!extracted) {
              if (pending.length > maxLength * 2 + current.prefix.length + current.suffix.length) throw new Error('接收缓存超过最大帧长');
              break;
            }
            const wire = pending.subarray(0, extracted.consumed);
            const decoded = decode(direction, extracted.frame, wire);
            const nextCounters = { ...expectedCounters };
            for (const field of current.records.filter((field) => field.type === 'uint' && field.source === 'counter' && field.validate)) {
              const value = decoded.fields[field.name];
              const expected = nextCounters[field.name] ?? correctedInteger(field.initial ?? 0, field);
              if (field.allowRepeat && lastAccepted?.equals(wire)) continue;
              if (value !== expected) throw new Error(`计数器 ${field.name} 错误，期望 ${expected}，收到 ${value}`);
              const modulus = 2 ** (field.size * 8);
              nextCounters[field.name] = ((value + (field.step ?? 1)) % modulus + modulus) % modulus;
            }
            Object.assign(expectedCounters, nextCounters);
            lastAccepted = Buffer.from(wire);
            results.push({ packet: decoded });
            pending = pending.subarray(extracted.consumed);
          } catch (error) {
            const drop = extracted?.consumed ?? (current.prefix.length ? 1 : pending.length);
            results.push({ error: error.message, raw: pending.subarray(0, drop) });
            pending = pending.subarray(drop);
          }
        }
        return results;
      },
    };
  }
  const bodyLimit = (current) => current.lengthIndex === -1 ? maxLength - current.overhead :
    Math.min(maxLength - current.overhead, 2 ** (current.records[current.lengthIndex].size * 8) - 1 - expectedLength(current, current.records[current.lengthIndex], 0));
  const requestBodyLimit = bodyLimit(layouts.request);
  const responseBodyLimit = bodyLimit(layouts.response);
  const maxBodyLength = Math.min(requestBodyLimit, responseBodyLimit);
  if (maxBodyLength < 0) throw new Error('长度字段宽度无法容纳固定帧结构，请增加字节数或调整统计范围');
  return { profile, framed: !layouts.request.raw || !layouts.response.raw,
    maxFrameLength: maxLength, maxBodyLength, requestBodyLimit, responseBodyLimit,
    receiveTimeoutMs: timeout, encode, decode, createDecoder };
}

export function describePacket(packet) {
  return { raw: packet.wire.toString('base64'), header: packet.header.toString('base64'), body: packet.body.toString('base64'),
    end: packet.end.toString('base64'), fields: { ...packet.fields } };
}
