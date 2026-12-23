const switches = { E: 'echo', H: 'headers', L: 'linefeeds', S: 'spaces' };

export function createElm327State() {
  return { echo: true, headers: false, linefeeds: false, spaces: true,
    automatic: true, requestId: '7DF', receiveId: null, lastCommand: '' };
}

function adapterReply(command, state, voltage) {
  const toggle = /^AT([EHLS])([01])$/.exec(command);
  if (toggle) {
    state[switches[toggle[1]]] = toggle[2] === '1';
    return 'OK';
  }
  const target = /^ATSH([0-7][0-9A-F]{2})$/.exec(command);
  if (target) {
    state.requestId = target[1];
    return 'OK';
  }
  const filter = /^ATCRA([0-7][0-9A-F]{2})?$/.exec(command);
  if (filter) {
    state.receiveId = filter[1] ?? null;
    return 'OK';
  }
  switch (command) {
    case 'ATZ': case 'ATWS': case 'ATD':
      Object.assign(state, createElm327State());
      return command === 'ATD' ? 'OK' : 'ELM327 v1.5';
    case 'ATI': return 'ELM327 v1.5';
    case 'ATRV': return voltage.toFixed(1) + 'V';
    case 'ATSP0': case 'ATSP6':
      state.automatic = command === 'ATSP0';
      return 'OK';
    case 'ATDP': return (state.automatic ? 'AUTO, ' : '') + 'ISO 15765-4 (CAN 11/500)';
    case 'ATDPN': return state.automatic ? 'A6' : '6';
    // Auto formatting is always on. Timing commands are acknowledged for client initialization.
    case 'ATCAF1': return 'OK';
    default: return /^(?:ATAT[012]|ATST[0-9A-F]{2})$/.test(command) ? 'OK' : '?';
  }
}

function chunks(data) {
  const parts = [data.subarray(0, 6)];
  for (let offset = 6; offset < data.length; offset += 7) parts.push(data.subarray(offset, offset + 7));
  return parts;
}

function formatEcuReply({ id, data }, state) {
  const separator = state.spaces ? ' ' : '';
  const format = (bytes, prefix = '') => {
    const tokens = bytes.toString('hex').toUpperCase().match(/../g);
    return (prefix ? prefix + separator : '') + tokens.join(separator);
  };
  if (data.length <= 7) {
    return [state.headers ? format(Buffer.concat([Buffer.from([data.length]), data]), id) : format(data)];
  }
  const parts = chunks(data);
  if (!state.headers) {
    return [data.length.toString(16).toUpperCase().padStart(3, '0'),
      ...parts.map((part, index) => (index % 16).toString(16).toUpperCase() + ': ' + format(part))];
  }
  return parts.map((part, index) => {
    const pci = index === 0
      ? [0x10 | (data.length >> 8), data.length & 0xff]
      : [0x20 | (index % 16)];
    return format(Buffer.concat([Buffer.from(pci), part]), id);
  });
}

function diagnosticReply(command, state, query) {
  const limit = command.length % 2 ? Number.parseInt(command.at(-1), 16) : null;
  const hex = limit === null ? command : command.slice(0, -1);
  if (!/^(?:[0-9A-F]{2}){1,7}$/.test(hex) || (limit !== null && !(limit > 0))) return ['?'];
  const replies = query(Buffer.from(hex, 'hex'), state.requestId, state.receiveId, limit);
  if (!replies.length) return ['NO DATA'];
  return replies.flatMap((reply) => formatEcuReply(reply, state));
}

export function elm327Reply(body, state, query, voltage) {
  const input = body.toString('latin1').replace(/^[\t\n ]+|[\t\n ]+$/g, '');
  const command = input.replace(/[ \t\n]/g, '').toUpperCase() || state.lastCommand;
  const echo = state.echo && input;
  let lines;
  if (!/^[0-9A-Z]+$/.test(command) || command.length > 16) {
    lines = ['?'];
  } else if (command.startsWith('AT')) {
    lines = [adapterReply(command, state, voltage)];
  } else {
    lines = diagnosticReply(command, state, query);
  }
  if (command && lines[0] !== '?') state.lastCommand = command;
  const newline = state.linefeeds ? '\r\n' : '\r';
  const output = [...(echo && /^[\x20-\x7e\t]+$/.test(echo) && !echo.includes('>') ? [echo] : []), ...lines, '', ''].join(newline);
  return { name: 'ELM327 ' + (command.slice(0, 16) || 'empty command'), values: [Buffer.from(output, 'ascii')] };
}
