'use strict';

const ui = window.i18n;
const { t, tn } = ui;

const bridge = window.bleBridge;
// Sync the main-process language before the first snapshot/action so backend diagnostics follow the UI.
ui.syncBackendLanguage?.();
const get = (id) => document.getElementById(id);
const host = get('host');
const port = get('port');
const profile = get('listener-profile');
const projectSource = get('project-source');
const deviceSource = get('device-source');
const deviceSourceMulti = get('device-source-multi');
const multiMode = get('device-multi-mode');
const deviceStateTarget = get('device-state-target');
const notifyTarget = get('notify-target');
const savedProfile = localStorage.getItem('listener-profile');
profile.value = savedProfile === 'echo' || savedProfile === 'device' ? savedProfile : 'project';
port.value = localStorage.getItem('listener-port') ?? port.value;
const link = get('link');
const rows = get('rows');
const filters = Array.from(document.querySelectorAll('[data-filter]'));
const navigation = Array.from(document.querySelectorAll('[data-page]'));
const directionName = (direction) => t(`direction.${direction}`);
let timeFormat = new Intl.DateTimeFormat(ui.locale(), { hour: '2-digit', minute: '2-digit', second: '2-digit', fractionalSecondDigits: 3, hourCycle: 'h23' });
function refreshFormatters() {
  timeFormat = new Intl.DateTimeFormat(ui.locale(), { hour: '2-digit', minute: '2-digit', second: '2-digit', fractionalSecondDigits: 3, hourCycle: 'h23' });
}
const shortUuid = (uuid) => uuid?.replace(/^0000([\da-f]{4})-0000-1000-8000-00805f9b34fb$/i, '$1').toUpperCase();
let state;
let filter = 'all';
let selected;
let pending = false;
let restoredHost = false;
let restoredDeviceSource = false;
let notifyTargetChoice = '';
let deviceStateEdited = false;
let deviceStateSynced = '';
let deviceStateRunning = false;
let deviceStateTargetShown = '';
let renderedFrames;
const { openMock, updateActiveTooling, relocalize: relocalizeMock } = installMock({ get, bridge, element, applyState });
const { refreshHistory, relocalize: relocalizeHistory } = installHistory({ get, bridge, element, applyState });
const { openDevices, relocalize: relocalizeDevices } = installDevices({ get, bridge, element, applyState, getState: () => state });

function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
}

function options(select, entries, placeholder) {
  const next = entries.length ? entries : [['', placeholder]];
  if (JSON.stringify(next) === select.dataset.entries) return;
  const previous = select.value;
  select.dataset.entries = JSON.stringify(next);
  select.replaceChildren(...next.map(([value, label]) => new Option(label, value)));
  if (next.some(([value]) => value === previous)) select.value = previous;
}

function multiOptions(select, entries, placeholder) {
  const next = entries.length ? entries : [['', placeholder]];
  if (JSON.stringify(next) === select.dataset.entries) return;
  const previous = new Set(Array.from(select.selectedOptions, (option) => option.value));
  select.dataset.entries = JSON.stringify(next);
  select.replaceChildren(...next.map(([value, label]) => new Option(label, value)));
  if (next.length === 1 && next[0][0] === '') select.options[0].selected = true;
  else for (const option of select.options) option.selected = option.value !== '' && previous.has(option.value);
}

function characteristicProperties(characteristic) {
  const names = [];
  for (const property of characteristic?.properties ?? []) {
    if (typeof property === 'string') names.push(property);
    else if (typeof property === 'number') {
      if (property & 2) names.push('read');
      if (property & 4) names.push('writeWithoutResponse');
      if (property & 8) names.push('write');
      if (property & 16) names.push('notify');
      if (property & 32) names.push('indicate');
    }
  }
  if (characteristic?.notify && !names.includes('notify')) names.push('notify');
  if (characteristic?.indicate && !names.includes('indicate')) names.push('indicate');
  if (characteristic?.writable && !names.includes('write') && !names.includes('writeWithoutResponse')) names.push('write');
  return names;
}

function deviceCharacteristics(device) {
  return (device?.services ?? []).flatMap((service) =>
    (service.characteristics ?? []).map((characteristic) => ({ ...characteristic, serviceUuid: service.uuid })));
}

function targetKey(serviceUuid, characteristicUuid) {
  return JSON.stringify({ serviceUuid, characteristicUuid });
}

function renderDeviceTargets(device, link) {
  const entries = new Map();
  for (const subscription of link?.subscriptions ?? []) {
    const { serviceUuid, characteristicUuid } = subscription ?? {};
    if (!serviceUuid || !characteristicUuid) continue;
    entries.set(targetKey(serviceUuid, characteristicUuid), { serviceUuid, characteristicUuid, subscribed: true });
  }
  for (const characteristic of deviceCharacteristics(device)) {
    const names = characteristicProperties(characteristic);
    if (!names.includes('notify') && !names.includes('indicate')) continue;
    const key = targetKey(characteristic.serviceUuid, characteristic.uuid);
    entries.set(key, { ...(entries.get(key) ?? {}), serviceUuid: characteristic.serviceUuid,
      characteristicUuid: characteristic.uuid, subscribed: entries.has(key) });
  }
  const list = [...entries.values()].sort((a, b) => Number(b.subscribed) - Number(a.subscribed));
  const signature = JSON.stringify(list.map(({ serviceUuid, characteristicUuid, subscribed }) =>
    [serviceUuid, characteristicUuid, subscribed]));
  if (notifyTarget.dataset.signature !== signature) {
    notifyTarget.dataset.signature = signature;
    const previous = notifyTarget.value || notifyTargetChoice;
    notifyTarget.replaceChildren(...list.map((entry) => {
      const service = shortUuid(entry.serviceUuid) || entry.serviceUuid;
      const characteristic = shortUuid(entry.characteristicUuid) || entry.characteristicUuid;
      const option = new Option(`${service} / ${characteristic}${entry.subscribed ? t('common.subscribedSuffix') : t('common.unsubscribedSuffix')}`,
        targetKey(entry.serviceUuid, entry.characteristicUuid));
      option.disabled = !entry.subscribed;
      return option;
    }));
    if (!list.length) notifyTarget.append(new Option(t('notify.noSubscribed'), ''));
    const usable = list.filter((entry) => entry.subscribed);
    const match = usable.find((entry) =>
      targetKey(entry.serviceUuid, entry.characteristicUuid) === previous) ?? usable[0];
    notifyTarget.value = match ? targetKey(match.serviceUuid, match.characteristicUuid) : '';
    notifyTargetChoice = notifyTarget.value;
  }
  notifyTarget.disabled = !list.some((entry) => entry.subscribed);
  return list.find((entry) => entry.subscribed &&
    targetKey(entry.serviceUuid, entry.characteristicUuid) === notifyTarget.value) ?? null;
}

function activeDeviceEntries() {
  return (Array.isArray(state?.activeDevices) ? state.activeDevices : [])
    .filter((device) => device && (device.id || device.deviceId));
}

function deviceStateKey(device) {
  return device?.deviceId ?? device?.id ?? '';
}

function multiDeviceActive() {
  if (!state?.endpoint || state.profile !== 'device') return false;
  const list = activeDeviceEntries();
  if (list.length > 1) return true;
  if (state.multiDevice === true) return list.length > 0;
  if (state.multiDevice === false) return false;
  return list.length >= 1 && multiMode.checked;
}

function renderDeviceState(deviceMode, running) {
  get('device-state-panel').hidden = !deviceMode;
  if (!deviceMode) return;
  const multiRun = multiDeviceActive();
  get('device-state-target-field').hidden = !multiRun;
  let next;
  if (multiRun) {
    const activeDevices = activeDeviceEntries();
    options(deviceStateTarget, activeDevices.map((device) => {
      const key = deviceStateKey(device);
      return [key, `${device.name ?? key}${device.address ? ' · ' + device.address : ''}`];
    }), t('common.noDevices'));
    const targetId = deviceStateTarget.value;
    if (targetId !== deviceStateTargetShown) {
      deviceStateTargetShown = targetId;
      deviceStateEdited = false;
    }
    const states = state.deviceStates && typeof state.deviceStates === 'object' && !Array.isArray(state.deviceStates)
      ? state.deviceStates : {};
    next = running ? JSON.stringify(states[targetId] ?? {}, null, 2) : '';
  } else {
    deviceStateTargetShown = '';
    next = running ? JSON.stringify(state.deviceState ?? {}, null, 2) : '';
  }
  if (deviceStateRunning !== running) {
    deviceStateRunning = running;
    deviceStateEdited = false;
  }
  const field = get('device-state');
  if (!deviceStateEdited && field.value !== next) field.value = next;
  deviceStateSynced = next;
  field.disabled = !running;
  get('device-state-apply').disabled = pending || !running;
  deviceStateTarget.disabled = pending || !running;
}

function endpointPreview() {
  get('endpoint').textContent = state?.endpoint ?? `ws://${host.value || '127.0.0.1'}:${port.value || '8765'}/ble`;
}

function renderTraffic() {
  const visible = state.traffic.filter((frame) => filter === 'all' || frame.direction === filter);
  get('traffic-count').textContent = t('traffic.count', { count: visible.length });
  get('traffic-empty').hidden = visible.length > 0;
  const key = `${ui.getLanguage()}:${visible[0]?.id}:${visible.at(-1)?.id}:${visible.length}:${filter}`;
  if (key !== renderedFrames) {
    renderedFrames = key;
    rows.replaceChildren(...visible.slice().reverse().map((frame) => {
      const row = element('tr');
      row.dataset.id = frame.id;
      const operation = element('td');
      const detail = element('button', frame.action, 'mono');
      detail.type = 'button';
      detail.title = t('traffic.viewRawFrame');
      operation.append(detail);
      const session = element('td', frame.sessionId?.slice(0, 8) ?? '—', 'mono');
      session.title = frame.sessionId ?? '';
      row.append(element('td', timeFormat.format(frame.timestamp), 'mono'),
        element('td', directionName(frame.direction), `direction ${frame.direction}`), operation,
        session, element('td', frame.summary || '—'));
      return row;
    }));
  }
  const active = visible.find((frame) => frame.id === selected);
  for (const row of rows.rows) row.classList.toggle('selected', Number(row.dataset.id) === selected);
  let detail = t('traffic.noMessageSelected');
  if (active) {
    try { detail = JSON.stringify(JSON.parse(active.json), null, 2); }
    catch { detail = active.json; }
    if (active.packet) detail = packetPreview(active.packet) + '\n\n' + detail;
  }
  if (get('frame-json').textContent !== detail) get('frame-json').textContent = detail;
}

function render() {
  if (!state) return;
  updateActiveTooling(state.activeTooling);
  get('mock-library').hidden = !state.isolatedMockLibrary;
  const running = Boolean(state.endpoint);
  if (state.profile) profile.value = state.profile;
  const projectMode = profile.value === 'project';
  const deviceMode = profile.value === 'device';
  profile.disabled = pending || running;
  const projectChoices = state.projectChoices ?? [];
  options(projectSource, projectChoices.map(({ id, group }) => [id, group ?? t('live.sharedGroup')]));
  const activeProject = state.activeProject;
  if (activeProject) projectSource.value = activeProject.id;
  const project = activeProject ?? projectChoices.find(({ id }) => id === projectSource.value) ??
    { project: state.project, protocolName: state.protocolName, ...state.mock };
  get('project-source-field').hidden = !projectMode || !projectChoices.length;
  projectSource.disabled = pending || running;
  get('project-summary').hidden = !projectMode;
  if (projectMode) {
    const ecu = project.ecuFormat ? ` · ${project.ecuFormat === 'elm327' ? 'ELM327' : 'OBD-II'} ECU` : '';
    const thinkcar = project.thinkcarProfile ? ` · ${project.thinkcarProfile}` : '';
    get('project-summary').textContent = `${project.protocolName}${ecu}${thinkcar} · ${t('live.projectRules', { count: project.count })}${state.mock.enabled ? '' : t('live.projectMockDisabled')}`;
  }
  get('notify-data-label').textContent = projectMode ? t('notify.dataLabel.project') : t('notify.dataLabel.raw');
  get('notify-hint').hidden = !projectMode;

  const deviceChoices = state.devices ?? [];
  const activeDevice = state.activeDevice ?? null;
  const activeDevices = activeDeviceEntries();
  const multiRun = multiDeviceActive();
  if (multiRun) multiMode.checked = true;
  const multiPicked = multiMode.checked;

  options(deviceSource, deviceChoices.map((device) => [device.id,
    `${device.name}${device.builtin ? t('common.builtinSuffix') : t('common.customSuffix')}`]), t('common.noDevices'));
  if (activeDevice) deviceSource.value = activeDevice.id;
  else if (!restoredDeviceSource && deviceChoices.length) {
    const savedDevice = localStorage.getItem('listener-device-source');
    if (savedDevice && deviceChoices.some(({ id }) => id === savedDevice)) deviceSource.value = savedDevice;
    restoredDeviceSource = true;
  }
  multiOptions(deviceSourceMulti, deviceChoices.map((device) => [device.id,
    `${device.name}${device.builtin ? t('common.builtinSuffix') : t('common.customSuffix')}`]), t('common.noDevices'));
  multiMode.disabled = pending || running;
  get('device-multi-field').hidden = !deviceMode;
  get('device-source-field').hidden = !deviceMode || multiPicked;
  get('device-source-multi-field').hidden = !deviceMode || !multiPicked;
  deviceSource.disabled = pending || running;
  deviceSourceMulti.disabled = pending || running || !deviceChoices.length;
  if (multiRun) {
    const activeOptionIds = new Set(activeDevices.map((device) => device.id));
    for (const option of deviceSourceMulti.options) option.selected = activeOptionIds.has(option.value);
  }
  const pickedMultiDevices = multiPicked
    ? deviceChoices.filter((device) => Array.from(deviceSourceMulti.selectedOptions)
      .some((option) => option.value === device.id))
    : [];
  const chosenDevice = deviceMode
    ? (multiPicked
      ? (multiRun ? activeDevices[0] : pickedMultiDevices[0] ?? deviceChoices[0])
      : activeDevice ?? deviceChoices.find(({ id }) => id === deviceSource.value) ?? deviceChoices[0])
    : undefined;
  get('device-summary').hidden = !deviceMode;
  if (deviceMode) {
    if (multiRun) {
      get('device-summary').textContent = t('live.multiRunning', { count: activeDevices.length }) + activeDevices.map((device) =>
        `${device.name ?? device.id}${device.address ? ' · ' + device.address : ''}`).join(t('common.listSeparator'));
    } else if (multiPicked && !running) {
      get('device-summary').textContent = pickedMultiDevices.length
        ? t('live.multiSelected', { count: pickedMultiDevices.length }) + pickedMultiDevices.map((device) =>
          `${device.name}${device.address ? ' · ' + device.address : ''}`).join(t('common.listSeparator'))
        : t('live.multiSelectAtLeastOne');
    } else {
      const characteristicTotal = chosenDevice?.characteristicCount ??
        (chosenDevice?.services ?? []).reduce((count, service) => count + (service.characteristics?.length ?? 0), 0);
      get('device-summary').textContent = chosenDevice
        ? t('live.deviceSummary', { name: chosenDevice.name, address: chosenDevice.address,
          services: tn('unit.services', chosenDevice.serviceCount ?? chosenDevice.services?.length ?? 0),
          characteristics: tn('unit.characteristics', characteristicTotal) })
        : t('live.noDeviceTemplates');
    }
  }
  get('device-warning').hidden = !deviceMode || !state.deviceWarning;
  get('device-warning').textContent = deviceMode && state.deviceWarning ? state.deviceWarning : '';
  get('devices-warning').hidden = !state.deviceWarning;
  get('devices-warning').textContent = state.deviceWarning ?? '';

  get('fixture-name').value = projectMode ? project.project.name : deviceMode ? chosenDevice?.name ?? '' : 'BLE2WiFi Echo';
  get('fixture-address').value = projectMode ? project.project.address : deviceMode ? chosenDevice?.address ?? '' : '02:00:00:00:00:01';
  options(host, state.interfaces.map(({ address, name }) => [address,
    address === '127.0.0.1' ? t('listener.localInterface', { address }) : t('listener.lanInterface', { name, address })]));
  if (!restoredHost) {
    const savedHost = localStorage.getItem('listener-host');
    const savedInterface = localStorage.getItem('listener-interface');
    const previousAddress = state.interfaces.find(({ address }) => address === savedHost);
    const sameInterface = state.interfaces.filter(({ address, name }) => address !== '127.0.0.1' && name === savedInterface);
    if (previousAddress) host.value = previousAddress.address;
    else if (sameInterface.length === 1) host.value = sameInterface[0].address;
    else if (savedHost && savedHost !== '127.0.0.1') showFeedback(ui.message('feedback.lanUnavailable'), true);
    restoredHost = true;
  }
  host.disabled = port.disabled = pending || running;
  get('start').hidden = running;
  get('stop').hidden = !running;
  get('stop').disabled = pending;
  get('start').disabled = pending;
  const gatt = projectMode ? project.project : undefined;
  if (deviceMode) {
    const services = chosenDevice?.services ?? [];
    const characteristics = deviceCharacteristics(chosenDevice);
    const writable = characteristics.find((characteristic) => characteristicProperties(characteristic)
      .some((property) => property === 'write' || property === 'writeWithoutResponse'));
    const notifiable = characteristics.find((characteristic) => characteristicProperties(characteristic)
      .some((property) => property === 'notify' || property === 'indicate'));
    const service = services[0];
    get('fixture-service').textContent = shortUuid(service?.uuid) ?? '—';
    get('fixture-service').title = service?.uuid ?? '';
    get('fixture-write').textContent = shortUuid(writable?.uuid) ?? '—';
    get('fixture-write').title = writable?.uuid ?? '';
    get('fixture-notify').textContent = shortUuid(notifiable?.uuid) ?? '—';
    get('fixture-notify').title = notifiable?.uuid ?? '';
  } else {
    get('fixture-service').textContent = shortUuid(gatt?.serviceUuid) ?? 'FFF0';
    get('fixture-service').title = '';
    get('fixture-write').textContent = shortUuid(gatt?.writeCharacteristicUuid) ?? 'FFF1';
    get('fixture-write').title = '';
    get('fixture-notify').textContent = shortUuid(gatt?.notifyCharacteristicUuid) ?? 'FFF1';
    get('fixture-notify').title = '';
  }
  get('status').textContent = running ? t('status.listening') : t('status.idle');
  get('status').parentElement.classList.toggle('on', running);
  get('token-field').hidden = !state.token;
  document.querySelector('[data-copy="endpoint"]').disabled = !running;
  endpointPreview();
  get('session-total').textContent = state.sessions.length;
  get('online').textContent = t('sessions.online', { count: state.sessions.length });
  get('in-total').textContent = state.counts.in;
  get('out-total').textContent = state.counts.out;

  const links = state.sessions.flatMap((session) => session.links.map((gatt) => ({
    ...gatt, sessionId: session.id, key: JSON.stringify([session.id, gatt.id]),
  })));
  get('link-total').textContent = links.length;
  get('sessions').replaceChildren(...state.sessions.map((session) => {
    const row = element('div', undefined, 'session');
    row.append(element('strong', `${session.id.slice(0, 8)} · ${session.address}`, 'mono'),
      element('span', t('live.sessionLinks', { state: session.scanning ? t('live.scanning') : t('live.idle'),
        links: tn('unit.gattLinks', session.links.length) }), 'muted'));
    return row;
  }));
  options(link, links.map((gatt) => [gatt.key, `${gatt.sessionId.slice(0, 8)} / ${gatt.id.slice(0, 8)}${gatt.subscribed ? t('common.subscribedSuffix') : ''}`]), t('common.noConnection'));
  const selectedLink = links.find((gatt) => gatt.key === link.value);
  const target = deviceMode && !multiRun ? renderDeviceTargets(chosenDevice, selectedLink) : null;
  get('notify-target-field').hidden = !deviceMode || multiRun;
  get('notify-multi-hint').hidden = !multiRun;
  if (multiRun) {
    notifyTarget.dataset.signature = '';
    link.disabled = true;
    notifyTarget.disabled = true;
    get('encoding').disabled = true;
    get('payload').disabled = true;
    get('notify').disabled = true;
    get('disconnect').disabled = true;
  } else {
    link.disabled = !links.length;
    get('encoding').disabled = false;
    get('payload').disabled = false;
    get('notify').disabled = deviceMode ? !target : !selectedLink?.subscribed;
    get('disconnect').disabled = !link.value;
  }
  renderDeviceState(deviceMode, running);
  if (!get('page-live').hidden) renderTraffic();
  if (!get('page-history').hidden) refreshHistory(state.history);
}

function applyState(snapshot) {
  state = snapshot;
  render();
}

let feedbackEntry = null;
let libraryError = null;

function showFeedback(value, error = false) {
  feedbackEntry = value ? { value, error } : null;
  const feedback = get('feedback');
  const output = ui.text(value);
  feedback.textContent = output;
  feedback.hidden = !output;
  feedback.classList.toggle('error', error);
}

async function execute(action, parameters = [], success = '') {
  try {
    const response = await bridge[action](...parameters);
    state = response.state;
    showFeedback(response.error ?? success, Boolean(response.error));
    render();
    return !response.error;
  } catch (error) { showFeedback(error.message, true); }
  render();
  return false;
}

async function listener(action, parameters) {
  if (pending) return;
  pending = true;
  render();
  try { await execute(action, parameters); }
  finally { pending = false; render(); }
}

get('listener-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  if (pending || !state || state.endpoint) return;
  const multiSelected = profile.value === 'device' && multiMode.checked;
  let source = projectSource.value;
  let selectedDevices = [];
  if (profile.value === 'device') {
    if (multiSelected) {
      selectedDevices = Array.from(deviceSourceMulti.selectedOptions, (option) => option.value).filter(Boolean);
      if (!selectedDevices.length) {
        showFeedback(ui.message('feedback.multiSelectDevice'), true);
        return;
      }
      source = selectedDevices;
    } else {
      if (!deviceSource.value) {
        showFeedback(ui.message('feedback.chooseDevice'), true);
        return;
      }
      source = deviceSource.value;
    }
  }
  await listener('start', [host.value, port.valueAsNumber, profile.value, source]);
  if (state?.endpoint) {
    localStorage.setItem('listener-profile', profile.value);
    localStorage.setItem('listener-host', host.value);
    const selectedInterface = state.interfaces.find(({ address }) => address === host.value);
    if (selectedInterface && host.value !== '127.0.0.1') localStorage.setItem('listener-interface', selectedInterface.name);
    else localStorage.removeItem('listener-interface');
    localStorage.setItem('listener-port', port.value);
    if (profile.value === 'device') {
      localStorage.setItem('listener-device-source', multiSelected
        ? selectedDevices[0] : state.activeDevice?.id ?? deviceSource.value);
    }
  }
});
projectSource.addEventListener('change', () => { showFeedback(); render(); });
profile.addEventListener('change', () => { showFeedback(); render(); });
deviceSource.addEventListener('change', () => {
  notifyTargetChoice = '';
  notifyTarget.dataset.signature = '';
  showFeedback();
  render();
});
multiMode.addEventListener('change', () => {
  if (multiMode.checked) {
    const hasSelection = Array.from(deviceSourceMulti.selectedOptions).some((option) => option.value);
    if (!hasSelection) {
      const choices = Array.from(deviceSourceMulti.options);
      const option = choices.find((candidate) => candidate.value && candidate.value === deviceSource.value)
        ?? choices.find((candidate) => candidate.value);
      if (option) option.selected = true;
    }
  }
  notifyTargetChoice = '';
  notifyTarget.dataset.signature = '';
  showFeedback();
  render();
});
deviceSourceMulti.addEventListener('change', () => {
  showFeedback();
  render();
});
deviceStateTarget.addEventListener('change', () => {
  deviceStateEdited = false;
  render();
});
notifyTarget.addEventListener('change', () => { notifyTargetChoice = notifyTarget.value; render(); });
get('device-state').addEventListener('input', () => { deviceStateEdited = get('device-state').value !== deviceStateSynced; });
get('device-state-apply').addEventListener('click', async () => {
  if (pending) return;
  if (!state?.endpoint || state.profile !== 'device') { showFeedback(ui.message('feedback.startDeviceMode'), true); return; }
  const multiRun = multiDeviceActive();
  const targetId = multiRun ? deviceStateTarget.value : '';
  if (multiRun && !targetId) { showFeedback(ui.message('feedback.chooseStateTarget'), true); return; }
  let next;
  try { next = JSON.parse(get('device-state').value); }
  catch (error) { showFeedback(ui.message('feedback.deviceStateInvalidJson', { message: error.message }), true); return; }
  if (!next || typeof next !== 'object' || Array.isArray(next)) { showFeedback(ui.message('feedback.deviceStateNotObject'), true); return; }
  pending = true;
  render();
  try {
    const response = multiRun ? await bridge.setDeviceState(next, targetId) : await bridge.setDeviceState(next);
    if (response.state) state = response.state;
    if (response.error) showFeedback(response.error, true);
    else { deviceStateEdited = false; showFeedback(ui.message('feedback.deviceStateApplied')); }
  } catch (error) { showFeedback(error.message, true); }
  finally { pending = false; render(); }
});
get('stop').addEventListener('click', () => listener('stop'));
host.addEventListener('change', endpointPreview);
port.addEventListener('input', endpointPreview);
get('clear').addEventListener('click', () => execute('clear'));
get('open-standard-mock-library').addEventListener('click', async (event) => {
  const button = event.currentTarget;
  const feedback = get('mock-library-error');
  button.disabled = feedback.hidden = true;
  libraryError = null;
  try {
    const { error } = await bridge.openStandardMockLibrary();
    if (error) throw new Error(error);
  } catch {
    libraryError = ui.message('feedback.standardLibraryFailed');
    feedback.textContent = ui.text(libraryError);
    feedback.hidden = false;
  } finally { button.disabled = false; }
});
link.addEventListener('change', render);
get('notify-form').addEventListener('submit', (event) => {
  event.preventDefault();
  if (multiDeviceActive()) {
    showFeedback(ui.message('feedback.multiNotifyDisabled'), true);
    return;
  }
  if (!link.value) return;
  const parameters = [...JSON.parse(link.value), get('encoding').value, get('payload').value];
  if (profile.value === 'device') {
    if (!notifyTarget.value) { showFeedback(ui.message('feedback.chooseNotificationCharacteristic'), true); return; }
    parameters.push(JSON.parse(notifyTarget.value));
  }
  execute('notify', parameters, ui.message('feedback.notificationSent'));
});
get('disconnect').addEventListener('click', () => {
  if (link.value) execute('disconnect', JSON.parse(link.value), ui.message('feedback.gattDisconnected'));
});
for (const button of filters) button.addEventListener('click', () => {
  filter = button.dataset.filter;
  for (const option of filters) option.setAttribute('aria-pressed', String(option === button));
  renderTraffic();
});
rows.addEventListener('click', (event) => {
  const row = event.target.closest('tr');
  if (!row) return;
  selected = Number(row.dataset.id);
  renderTraffic();
});
for (const button of document.querySelectorAll('[data-copy]')) {
  button.addEventListener('click', () => execute('copy', [button.dataset.copy], ui.message('feedback.copied')));
}

function syncWorkspaceLabel() {
  const active = navigation.find((button) => button.getAttribute('aria-current') === 'page');
  if (active) document.querySelector('.workspace').textContent = active.textContent.trim();
}

function relocalize() {
  refreshFormatters();
  syncWorkspaceLabel();
  render();
  relocalizeMock();
  relocalizeDevices();
  relocalizeHistory();
  if (feedbackEntry) showFeedback(feedbackEntry.value, feedbackEntry.error);
  if (libraryError && !get('mock-library-error').hidden) get('mock-library-error').textContent = ui.text(libraryError);
}

function switchPage(page) {
  for (const button of navigation) {
    const active = button.dataset.page === page;
    get(`page-${button.dataset.page}`).hidden = !active;
    if (active) {
      button.setAttribute('aria-current', 'page');
      syncWorkspaceLabel();
    } else button.removeAttribute('aria-current');
  }
  if (page === 'mock') openMock();
  if (page === 'devices') openDevices();
  render();
}

for (const button of navigation) button.addEventListener('click', () => switchPage(button.dataset.page));

ui.onChange(relocalize);
bridge.subscribe(applyState);
execute('snapshot');
