'use strict';

const payloadTextDecoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

function payloadViews(value) {
  if (value === undefined) return null;
  try {
    const bytes = Uint8Array.from(atob(value), (char) => char.charCodeAt(0));
    let text;
    try { text = payloadTextDecoder.decode(bytes); } catch {}
    const readable = text !== undefined && !/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/.test(text);
    const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0').toUpperCase()).join(' ');
    return { text, readable, hex, length: bytes.length };
  } catch { return null; }
}

function packetPreview(packet) {
  const { t } = window.i18n;
  const hex = (value) => Array.from(atob(value ?? ''), (byte) => byte.charCodeAt(0).toString(16).padStart(2, '0').toUpperCase()).join(' ');
  return [t('project.packetHeader', { hex: hex(packet.header) || t('project.packetNoHeader') }),
    t('project.packetBody', { hex: hex(packet.body) || t('project.packetNoBody') }),
    t('project.packetEnd', { hex: hex(packet.end) || t('project.packetNoHeader') }),
    t('project.packetFields', { json: JSON.stringify(packet.fields) }),
    t('project.packetRaw', { hex: hex(packet.raw) })].join('\n');
}

function installProjectSettings({ get, bridge, onChange, onError }) {
  const { t } = window.i18n;
  let presets = {};
  let defaults;
  let previewSequence = 0;
  const removedFields = new Map();
  let counterNames = {};
  const crcDefaults = {
    crc8: { polynomial: 0x07, initial: 0, xorOut: 0, reflectIn: false, reflectOut: false },
    crc16: { polynomial: 0x1021, initial: 0xffff, xorOut: 0, reflectIn: false, reflectOut: false },
    crc32: { polynomial: 0x04c11db7, initial: 0xffffffff, xorOut: 0xffffffff, reflectIn: true, reflectOut: true },
  };
  const projectFields = { name: 'project-name', address: 'project-address', serviceUuid: 'project-service',
    writeCharacteristicUuid: 'project-write', notifyCharacteristicUuid: 'project-notify', writeProperties: 'project-write-properties',
    chunkSize: 'project-chunk', notificationIntervalMs: 'project-interval',
    responseDelayMinMs: 'project-response-delay-min', responseDelayMaxMs: 'project-response-delay-max',
    thinkcarMode: 'project-thinkcar-mode', thinkcarLicenseScenario: 'project-thinkcar-license' };
  const numeric = new Set(['writeProperties', 'chunkSize', 'notificationIntervalMs', 'responseDelayMinMs', 'responseDelayMaxMs']);
  const source = get('protocol-source');
  const ecu = get('project-ecu');
  const settings = get('project-settings');
  const value = (id) => get(id).value;
  const number = (id) => Number(value(id));
  const profile = (text = source.value) => {
    try { return JSON.parse(text); }
    catch { throw new Error(t('project.invalidJson')); }
  };
  ecu.addEventListener('input', () => changed());
  function clearPreview() {
    previewSequence++;
    get('protocol-result').hidden = true;
  }
  function changed() {
    clearPreview();
    onChange();
  }
  function setProfile(next, sync = true) {
    source.value = JSON.stringify(next, null, 2);
    if (sync) renderBasics(next);
  }
  function resetControls(next) {
    removedFields.clear();
    const request = next.request?.find((field) => field.type === 'uint' && field.source === 'counter');
    const response = next.response?.find((field) => field.type === 'uint' &&
      (field.source === 'request' ? (field.field ?? field.name) === request?.name :
        field.source === 'counter' && field.name === request?.name)) ??
      next.response?.find((field) => field.type === 'uint' && field.source === 'counter');
    counterNames = { request: request?.name, response: response?.name };
  }
  function removeField(kind, direction, fields, at) {
    if (at === -1) return;
    removedFields.set(`${kind}:${direction}`, { field: structuredClone(fields[at]), at,
      before: fields.slice(0, at).map((field) => field.name).reverse(),
      after: fields.slice(at + 1).map((field) => field.name) });
    fields.splice(at, 1);
  }
  function controlledField(kind, direction, fields, at, create) {
    return structuredClone(at !== -1 ? fields[at] : removedFields.get(`${kind}:${direction}`)?.field ?? create());
  }
  function putField(kind, direction, fields, at, field, fallback) {
    const key = `${kind}:${direction}`;
    const removed = removedFields.get(key);
    if (at !== -1) fields[at] = field;
    else {
      const after = removed?.after.map((name) => fields.findIndex((candidate) => candidate.name === name)).find((index) => index !== -1);
      const before = removed?.before.map((name) => fields.findIndex((candidate) => candidate.name === name)).find((index) => index !== -1);
      const position = after ?? (before === undefined ? Math.min(removed?.at ?? fallback, fields.length) : before + 1);
      fields.splice(position, 0, field);
    }
    removedFields.delete(key);
  }
  function renderBasics(next) {
    get('protocol-name').value = next.name;
    get('protocol-max-frame').value = next.maxFrameLength ?? 32774;
    get('protocol-timeout').value = next.receiveTimeoutMs ?? 5000;
    for (const direction of ['request', 'response']) {
      const fields = next[direction] ?? [];
      const body = fields.findIndex((field) => field.type === 'body');
      get(`protocol-${direction}-header`).value = fields[0]?.type === 'literal' && body > 0 ? fields[0].hex : '';
      get(`protocol-${direction}-end`).value = fields.at(-1)?.type === 'literal' && body < fields.length - 1 ? fields.at(-1).hex : '';
    }
    const length = next.request?.find((field) => field.type === 'length');
    get('protocol-length-bytes').value = length?.bytes ?? 0;
    get('protocol-length-count').value = length?.count ?? 'body';
    get('protocol-length-adjustment').value = length?.adjustment ?? 0;
    get('protocol-length-endian').value = length?.endian ?? 'be';
    const counter = next.request?.find((field) => field.type === 'uint' && field.source === 'counter');
    get('protocol-counter-bytes').value = counter?.bytes ?? 0;
    get('protocol-counter-initial').value = counter?.initial ?? 0;
    get('protocol-counter-step').value = counter?.step ?? 1;
    get('protocol-counter-source').value = next.response?.find((field) => field.name === counterNames.response)?.source ?? 'request';
    const check = next.request?.find((field) => field.type === 'checksum');
    get('protocol-checksum').value = check?.algorithm ?? 'none';
    get('protocol-checksum-endian').value = check?.endian ?? 'be';
    get('protocol-checksum-from').value = check?.from ?? 0;
    get('protocol-checksum-to').value = check?.to ?? check?.name ?? 'checksum';
    renderCrc({ ...(crcDefaults[check?.algorithm] ?? crcDefaults.crc16), ...check });
  }
  function renderCrc(parameters) {
    for (const [id, key] of [['protocol-polynomial', 'polynomial'], ['protocol-initial', 'initial'], ['protocol-xor-out', 'xorOut']]) {
      get(id).value = '0x' + parameters[key].toString(16).toUpperCase();
    }
    get('protocol-reflect-in').checked = parameters.reflectIn;
    get('protocol-reflect-out').checked = parameters.reflectOut;
  }
  function update(mutator, sync = false) {
    try {
      const next = profile();
      mutator(next);
      setProfile(next, sync);
      get('protocol-preset').value = 'custom';
      onError();
    } catch (error) { onError(error.message); }
    changed();
  }
  for (const direction of ['request', 'response']) {
    for (const edge of ['header', 'end']) get(`protocol-${direction}-${edge}`).addEventListener('input', () => update((next) => {
      const fields = next[direction];
      const bodyAt = fields.findIndex((field) => field.type === 'body');
      const at = edge === 'header' ? 0 : fields.length - 1;
      const exists = fields[at]?.type === 'literal' && (edge === 'header' ? at < bodyAt : at > bodyAt);
      const hex = value(`protocol-${direction}-${edge}`).trim();
      if (exists) { if (hex) fields[at].hex = hex; else fields.splice(at, 1); }
      else if (hex) fields.splice(edge === 'header' ? 0 : fields.length, 0, { name: edge, type: 'literal', hex });
    }));
  }
  function updateLength(next, key) {
    for (const direction of ['request', 'response']) {
      const fields = next[direction];
      const at = fields.findIndex((field) => field.type === 'length');
      const bytes = number('protocol-length-bytes');
      if (!bytes) { removeField('length', direction, fields, at); continue; }
      const controls = { bytes, endian: value('protocol-length-endian'), count: value('protocol-length-count'), adjustment: number('protocol-length-adjustment') };
      const field = controlledField('length', direction, fields, at, () => ({ name: 'length', type: 'length', ...controls }));
      field[key] = controls[key];
      putField('length', direction, fields, at, field, fields[0]?.type === 'literal' ? 1 : 0);
    }
  }
  for (const suffix of ['bytes', 'count', 'endian', 'adjustment']) get(`protocol-length-${suffix}`).addEventListener('input', () => update((next) => updateLength(next, suffix)));
  function updateCounter(next, key) {
    for (const direction of ['request', 'response']) {
      const fields = next[direction];
      const at = fields.findIndex((field) => field.type === 'uint' && field.name === counterNames[direction]);
      const bytes = number('protocol-counter-bytes');
      if (!bytes) { removeField('counter', direction, fields, at); continue; }
      const controls = { bytes,
        source: direction === 'request' ? 'counter' : value('protocol-counter-source'),
        initial: number('protocol-counter-initial'), step: number('protocol-counter-step') };
      const field = controlledField('counter', direction, fields, at, () => ({ name: counterNames.request ?? 'sequence', type: 'uint', ...controls }));
      field[key] = controls[key];
      counterNames[direction] = field.name;
      putField('counter', direction, fields, at, field, fields.findIndex((field) => field.type === 'body'));
    }
  }
  for (const suffix of ['bytes', 'source', 'initial', 'step']) get(`protocol-counter-${suffix}`).addEventListener('input', () => update((next) => updateCounter(next, suffix)));
  function boundary(id) {
    const input = value(id).trim();
    return /^-?\d+$/.test(input) ? Number(input) : input;
  }
  function updateChecksum(next, key) {
    for (const direction of ['request', 'response']) {
      const fields = next[direction];
      const at = fields.findIndex((field) => field.type === 'checksum');
      const algorithm = value('protocol-checksum');
      if (algorithm === 'none') { removeField('checksum', direction, fields, at); continue; }
      const controls = { algorithm,
        endian: value('protocol-checksum-endian'), from: boundary('protocol-checksum-from'), to: boundary('protocol-checksum-to') };
      if (algorithm.startsWith('crc')) Object.assign(controls, { polynomial: number('protocol-polynomial'), initial: number('protocol-initial'),
        xorOut: number('protocol-xor-out'), reflectIn: get('protocol-reflect-in').checked, reflectOut: get('protocol-reflect-out').checked });
      const field = controlledField('checksum', direction, fields, at, () => ({ name: 'checksum', type: 'checksum', ...controls }));
      if (key === 'algorithm' && field.algorithm !== algorithm && crcDefaults[algorithm]) {
        for (const parameter of Object.keys(crcDefaults[algorithm])) field[parameter] = controls[parameter];
      }
      field[key] = controls[key];
      const bodyAt = fields.findIndex((field) => field.type === 'body');
      putField('checksum', direction, fields, at, field,
        fields.at(-1)?.type === 'literal' && bodyAt < fields.length - 1 ? fields.length - 1 : fields.length);
    }
  }
  for (const [id, key] of [['protocol-checksum', 'algorithm'], ['protocol-checksum-endian', 'endian'],
    ['protocol-checksum-from', 'from'], ['protocol-checksum-to', 'to'], ['protocol-polynomial', 'polynomial'],
    ['protocol-initial', 'initial'], ['protocol-xor-out', 'xorOut'], ['protocol-reflect-in', 'reflectIn'], ['protocol-reflect-out', 'reflectOut']]) {
    get(id).addEventListener('input', () => {
      if (id === 'protocol-checksum') {
        const restored = removedFields.get('checksum:request')?.field;
        const defaults = crcDefaults[value(id)];
        if (defaults) {
          renderCrc({ ...defaults, ...(restored?.algorithm === value(id) ? restored : {}) });
        }
      }
      update((next) => updateChecksum(next, key));
    });
  }
  for (const [id, key] of [['protocol-name', 'name'], ['protocol-max-frame', 'maxFrameLength'], ['protocol-timeout', 'receiveTimeoutMs']]) {
    get(id).addEventListener('input', () => update((next) => { next[key] = key === 'name' ? value(id) : number(id); }));
  }
  get('protocol-preset').addEventListener('change', () => {
    const selected = presets[value('protocol-preset')];
    if (selected) { resetControls(selected); setProfile(structuredClone(selected)); changed(); }
  });
  get('project-thinkcar-mode').addEventListener('input', () => {
    if (value('project-thinkcar-mode') === 'df51') get('project-thinkcar-license').value = 'pass';
  });
  for (const field of settings.querySelectorAll('[id^=project-], [id^=scenario-]')) {
    if (field.matches('input, select')) field.addEventListener('input', changed);
  }
  source.addEventListener('input', () => {
    try { resetControls(profile()); } catch { removedFields.clear(); counterNames = {}; }
    get('protocol-preset').value = 'custom'; changed();
  });
  source.addEventListener('blur', () => {
    try { renderBasics(profile()); onChange(false); } catch {}
  });
  get('protocol-preview').addEventListener('click', async () => {
    const sequence = ++previewSequence;
    try {
      const { value: result, error } = await bridge.protocolPreview(profile(), 'hex', value('protocol-sample'));
      if (sequence !== previewSequence) return;
      if (error) throw new Error(error);
      get('protocol-result').textContent = `${t('project.previewRequestLabel')}\n${packetPreview(result.request)}\n\n${t('project.previewResponseLabel')}\n${packetPreview(result.response)}`;
      get('protocol-result').hidden = false;
    } catch (error) { if (sequence === previewSequence) onError(error.message); }
  });
  return {
    load(config, availablePresets = presets) {
      presets = availablePresets;
      defaults ??= structuredClone(config);
      const project = { ...defaults.project, ...config.project };
      for (const [key, id] of Object.entries(projectFields)) get(id).value = project[key];
      const scenario = { ...defaults.scenario, ...config.scenario };
      get('scenario-mode').value = scenario.mode;
      get('scenario-state').value = scenario.initialState;
      get('scenario-loop').checked = scenario.loop;
      get('scenario-retry').value = scenario.retry;
      ecu.value = config.ecu ? JSON.stringify(config.ecu, null, 2) : '';
      get('protocol-preset').value = 'custom';
      const next = config.protocol ?? presets.raw;
      resetControls(next);
      setProfile(next);
      clearPreview();
    },
    capture() {
      const fields = Object.fromEntries([...settings.querySelectorAll('input, select, textarea')].filter(({ id }) => id !== 'protocol-sample')
        .map((field) => [field.id, field.type === 'checkbox' ? field.checked : field.value]));
      return { fields, removed: [...removedFields], counterNames };
    },
    restore(draft) {
      for (const [id, value] of Object.entries(draft.fields)) {
        const field = get(id);
        if (field.type === 'checkbox') field.checked = value;
        else field.value = value;
      }
      removedFields.clear();
      for (const [key, field] of draft.removed) removedFields.set(key, field);
      counterNames = draft.counterNames;
      clearPreview();
    },
    read({ fields }) {
      const project = Object.fromEntries(Object.entries(projectFields).map(([key, id]) => [key, numeric.has(key) ? Number(fields[id]) : fields[id].trim()]));
      let ecuConfig;
      try { if (fields['project-ecu'].trim()) ecuConfig = JSON.parse(fields['project-ecu']); }
      catch { throw new Error(t('project.invalidEcuJson')); }
      return { project, protocol: profile(fields['protocol-source']), scenario: { mode: fields['scenario-mode'], initialState: fields['scenario-state'],
        loop: fields['scenario-loop'], retry: fields['scenario-retry'] }, ...(ecuConfig === undefined ? {} : { ecu: ecuConfig }) };
    },
    render(disabled) {
      get('project-thinkcar-license').disabled = disabled || value('project-thinkcar-mode') !== 'diag2';
      const crc = value('protocol-checksum').startsWith('crc');
      for (const id of ['protocol-polynomial', 'protocol-initial', 'protocol-xor-out', 'protocol-reflect-in', 'protocol-reflect-out']) get(id).disabled = disabled || !crc;
      for (const id of ['protocol-checksum-endian', 'protocol-checksum-from', 'protocol-checksum-to']) get(id).disabled = disabled || value('protocol-checksum') === 'none';
      for (const suffix of ['count', 'endian', 'adjustment']) get(`protocol-length-${suffix}`).disabled = disabled || !number('protocol-length-bytes');
      for (const suffix of ['source', 'initial', 'step']) get(`protocol-counter-${suffix}`).disabled = disabled || !number('protocol-counter-bytes');
    },
  };
}
