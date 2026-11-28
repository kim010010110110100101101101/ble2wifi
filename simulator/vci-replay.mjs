import { compileProtocol, protocolPresets } from './protocol.mjs';

const codec = compileProtocol(protocolPresets().vci);
const maxBodyLength = 0x7fff;
const segmentLength = 20;
const logPrefix = /^[\t ]*"?[\t ]*(tcblesend|tcble[\t ]+rcomm)[\t ]*:[\t ]*/i;
const tcGatt = {
  serviceUuid: '49535343-fe7d-4ae5-8fa9-9fafd205e455',
  writeCharacteristicUuid: '49535343-8841-43f4-a8d4-ecbe34729bb3',
  notifyCharacteristicUuid: '49535343-1e4d-4bd9-ba61-23c647249616',
  chunkSize: segmentLength,
};
const tcFields = (header) => [
  { name: 'header', type: 'literal', hex: header },
  { name: 'sequence', type: 'uint', bytes: 1, value: 0, validate: false },
  { name: 'length', type: 'length', bytes: 2, endian: 'be', count: 'body' },
  { name: 'body', type: 'body' },
  { name: 'trailer', type: 'uint', bytes: 4, value: 0, validate: false },
];
const tcCodec = compileProtocol({
  name: 'TC 日志回放', maxFrameLength: maxBodyLength + 11,
  request: tcFields('54 43 A0 A8'), response: tcFields('54 43 A8 A0'),
});
export const vciTraceLimit = 4 * 1024 * 1024;

export function decodeVciTrace(bytes) {
  if (!(bytes instanceof Uint8Array) || !bytes.length || bytes.byteLength > vciTraceLimit) {
    throw new Error('请选择不超过 4 MiB 的明文 VCI 日志');
  }
  try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
  catch { throw new Error('VCI 日志需要 UTF-8 明文'); }
}

export function parseVciTrace(text) {
  if (typeof text !== 'string' || Buffer.byteLength(text) > vciTraceLimit) throw new Error('VCI 日志超过 4 MiB');
  const lines = text.replace(/^\ufeff/, '').split(/\r\n|\n|\r/);
  const tagged = lines.some((line) => logPrefix.test(line));
  const tc = lines.some((line) => /^54[\t ]*43[\t ]*(?:A0[\t ]*A8|A8[\t ]*A0)/i
    .test(line.replace(logPrefix, '').trim()));
  const traceCodec = tc ? tcCodec : codec;
  const kept = tagged ? Array(lines.length).fill('') : lines;
  const exchanges = [];
  let current;
  let duplicates = 0;
  let unrelated = 0;
  for (const [index, raw] of lines.entries()) {
    const prefix = tagged ? logPrefix.exec(raw) : null;
    if (tagged && !prefix) continue;
    const hex = raw.slice(prefix?.[0].length ?? 0).trim().replace(/"$/, '').replace(/[\t ]/g, '');
    if (!hex && !prefix) continue;
    const line = index + 1;
    if (!/^(?:[a-f0-9]{2})+$/i.test(hex) || hex.length < 20 || hex.length > traceCodec.maxFrameLength * 2) {
      throw new Error(`VCI 日志第 ${line} 行不是有效的十六进制帧`);
    }
    const frame = Buffer.from(hex, 'hex');
    let outgoing = true;
    try { traceCodec.decode('request', frame); }
    catch {
      try { traceCodec.decode('response', frame); outgoing = false; }
      catch { throw new Error('VCI 日志第 ' + line + ' 行的帧头、长度或校验值错误'); }
    }
    if (prefix) {
      const direction = prefix[1].toLowerCase() === 'tcblesend';
      if (outgoing !== direction) throw new Error(`VCI 日志第 ${line} 行的标记与帧方向不一致`);
      kept[index] = raw;
    }
    // Tagged logs can include control replies with a different subcommand.
    if (outgoing) {
      current = { line, request: frame, responses: [] };
      exchanges.push(current);
    } else if (!current || (tc ? frame[4] !== current.request[4] :
        frame[6] !== current.request[6] || frame[7] !== ((current.request[7] + 0x40) & 0xff) ||
        (!tagged && frame[8] !== current.request[8]))) {
      unrelated++;
    } else if (current.responses.at(-1)?.equals(frame)) {
      duplicates++;
    } else {
      current.responses.push(frame);
    }
  }
  if (!exchanges.some(({ responses }) => responses.length)) throw new Error('未找到可配对的 VCI 请求与响应');
  // Blank lines preserve the original line numbers without storing unrelated app logs.
  return { exchanges, duplicates, unrelated, source: kept.join('\n').trimEnd(), ...(tc ? { gatt: tcGatt } : {}) };
}

export function createVciReplay({ exchanges, gatt }) {
  let cursor = 0;
  const decoder = (gatt ? tcCodec : codec).createDecoder();
  return (bytes) => {
    const results = [];
    for (const decoded of decoder.feed(bytes)) {
      const exchange = exchanges[cursor];
      if (decoded.error) {
        results.push({ error: decoded.error, line: exchange?.line });
      } else if (!exchange) {
        results.push({ error: '日志已回放结束' });
      } else if (gatt ? !decoded.packet.wire.equals(exchange.request) :
          !decoded.packet.body.equals(codec.decode('request', exchange.request).body)) {
        results.push({ error: '请求与下一条日志指令不一致', line: exchange.line });
      } else {
        cursor++;
        const values = [];
        for (const source of exchange.responses) {
          const response = gatt ? source :
            codec.encode('response', codec.decode('response', source).body, { request: decoded.packet.fields }).wire;
          for (let offset = 0; offset < response.length; offset += segmentLength) {
            values.push(response.subarray(offset, offset + segmentLength).toString('base64'));
          }
        }
        results.push({ name: `VCI · 日志第 ${exchange.line} 行`, line: exchange.line, values });
      }
    }
    return results;
  };
}
