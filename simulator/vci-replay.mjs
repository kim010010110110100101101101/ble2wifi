const requestHeader = Buffer.from('55aaf0f8', 'hex');
const responseHeader = Buffer.from('55aaf8f0', 'hex');
const maxBodyLength = 0x7fff;
const segmentLength = 20;
const logPrefix = /^[\t ]*(tcblesend|tcble[\t ]+rcomm):[\t ]*/i;
export const vciTraceLimit = 4 * 1024 * 1024;

function checksum(frame) {
  return frame.subarray(2, -1).reduce((sum, byte) => sum ^ byte, 0);
}

function bodyLength(frame) {
  const size = frame.readUInt16BE(4);
  return size >= 3 && size <= maxBodyLength ? size : 0;
}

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
  const kept = tagged ? Array(lines.length).fill('') : lines;
  const exchanges = [];
  let current;
  let duplicates = 0;
  let unrelated = 0;
  for (const [index, raw] of lines.entries()) {
    const prefix = tagged ? logPrefix.exec(raw) : null;
    if (tagged && !prefix) continue;
    const hex = raw.slice(prefix?.[0].length ?? 0).replace(/[\t ]/g, '');
    if (!hex && !prefix) continue;
    const line = index + 1;
    if (!/^(?:[a-f0-9]{2})+$/i.test(hex) || hex.length < 20 || hex.length > (maxBodyLength + 7) * 2) {
      throw new Error(`VCI 日志第 ${line} 行不是有效的十六进制帧`);
    }
    const frame = Buffer.from(hex, 'hex');
    const header = frame.subarray(0, 4);
    const outgoing = header.equals(requestHeader);
    if (!(outgoing || header.equals(responseHeader)) || frame.length !== bodyLength(frame) + 7 || checksum(frame) !== frame.at(-1)) {
      throw new Error(`VCI 日志第 ${line} 行的帧头、长度或校验值错误`);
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
    } else if (!current || frame[6] !== current.request[6] || frame[7] !== ((current.request[7] + 0x40) & 0xff) ||
        (!tagged && frame[8] !== current.request[8])) {
      unrelated++;
    } else if (current.responses.at(-1)?.equals(frame)) {
      duplicates++;
    } else {
      current.responses.push(frame);
    }
  }
  if (!exchanges.some(({ responses }) => responses.length)) throw new Error('未找到可配对的 VCI 请求与响应');
  // Blank lines preserve the original line numbers without storing unrelated app logs.
  return { exchanges, duplicates, unrelated, source: kept.join('\n').trimEnd() };
}

export function createVciReplay({ exchanges }) {
  let cursor = 0;
  let pending = Buffer.alloc(0);
  return (bytes) => {
    pending = Buffer.concat([pending, bytes]);
    const results = [];
    while (pending.length) {
      if (!pending.subarray(0, Math.min(4, pending.length)).equals(requestHeader.subarray(0, Math.min(4, pending.length)))) {
        pending = Buffer.alloc(0);
        results.push({ error: '请求帧头错误' });
        break;
      }
      if (pending.length < 6) break;
      const length = bodyLength(pending);
      if (!length) {
        pending = Buffer.alloc(0);
        results.push({ error: '请求帧长度错误' });
        break;
      }
      if (pending.length < length + 7) break;
      const frame = pending.subarray(0, length + 7);
      pending = pending.subarray(length + 7);
      const exchange = exchanges[cursor];
      if (checksum(frame) !== frame.at(-1)) {
        results.push({ error: '请求帧校验错误', line: exchange?.line });
      } else if (!exchange) {
        results.push({ error: '日志已回放结束' });
      } else if (!frame.subarray(7, -1).equals(exchange.request.subarray(7, -1))) {
        results.push({ error: '请求与下一条日志指令不一致', line: exchange.line });
      } else {
        cursor++;
        const values = [];
        for (const source of exchange.responses) {
          const response = Buffer.from(source);
          response[6] = frame[6];
          response[response.length - 1] = checksum(response);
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
