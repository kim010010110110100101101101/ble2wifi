'use strict';

const bridge = window.bleBridge;
const get = (id) => document.getElementById(id);
const host = get('host');
const port = get('port');
const profile = get('listener-profile');
const projectSource = get('project-source');
profile.value = localStorage.getItem('listener-profile') ?? 'project';
port.value = localStorage.getItem('listener-port') ?? port.value;
const vciFile = get('vci-file');
const vciSource = get('vci-source');
const vciName = get('vci-name');
const vciAddress = get('vci-address');
vciName.value = localStorage.getItem('vci-name') ?? vciName.value;
vciAddress.value = localStorage.getItem('vci-address') ?? vciAddress.value;
const link = get('link');
const rows = get('rows');
const filters = Array.from(document.querySelectorAll('[data-filter]'));
const navigation = Array.from(document.querySelectorAll('[data-page]'));
const directionNames = { in: '收到', out: '发送', system: '系统' };
const time = new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit', second: '2-digit', fractionalSecondDigits: 3, hourCycle: 'h23' });
let state;
let filter = 'all';
let selected;
let pending = false;
let restoredHost = false;
let selectedVci = localStorage.getItem('vci-source') ?? '';
let renderedFrames;
const openMock = installMock({ get, bridge, element, applyState });
const refreshHistory = installHistory({ get, bridge, element, applyState });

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

function endpointPreview() {
  get('endpoint').textContent = state?.endpoint ?? `ws://${host.value || '127.0.0.1'}:${port.value || '8765'}/ble`;
}

function renderTraffic() {
  const visible = state.traffic.filter((frame) => filter === 'all' || frame.direction === filter);
  get('traffic-count').textContent = `${visible.length} 帧`;
  get('traffic-empty').hidden = visible.length > 0;
  const key = `${visible[0]?.id}:${visible.at(-1)?.id}:${visible.length}:${filter}`;
  if (key !== renderedFrames) {
    renderedFrames = key;
    rows.replaceChildren(...visible.slice().reverse().map((frame) => {
      const row = element('tr');
      row.dataset.id = frame.id;
      const operation = element('td');
      const detail = element('button', frame.action, 'mono');
      detail.type = 'button';
      detail.title = '查看原始帧';
      operation.append(detail);
      const session = element('td', frame.sessionId?.slice(0, 8) ?? '—', 'mono');
      session.title = frame.sessionId ?? '';
      row.append(element('td', time.format(frame.timestamp), 'mono'),
        element('td', directionNames[frame.direction], `direction ${frame.direction}`), operation,
        session, element('td', frame.summary || '—'));
      return row;
    }));
  }
  const active = visible.find((frame) => frame.id === selected);
  for (const row of rows.rows) row.classList.toggle('selected', Number(row.dataset.id) === selected);
  let detail = '未选择消息';
  if (active) {
    try { detail = JSON.stringify(JSON.parse(active.json), null, 2); }
    catch { detail = active.json; }
    if (active.packet) detail = packetPreview(active.packet) + '\n\n' + detail;
  }
  if (get('frame-json').textContent !== detail) get('frame-json').textContent = detail;
}

function render() {
  if (!state) return;
  const running = Boolean(state.endpoint);
  if (state.profile) profile.value = state.profile;
  const projectMode = profile.value === 'project';
  const vciMode = profile.value === 'vci';
  profile.disabled = pending || running;
  const projectChoices = state.projectChoices ?? [];
  options(projectSource, projectChoices.map(({ id, group }) => [id, group ?? '共用配置的分组']));
  const activeProject = state.activeProject;
  if (activeProject) projectSource.value = activeProject.id;
  const project = activeProject ?? projectChoices.find(({ id }) => id === projectSource.value) ??
    { project: state.project, protocolName: state.protocolName, ...state.mock };
  get('project-source-field').hidden = !projectMode || !projectChoices.length;
  projectSource.disabled = pending || running;
  const shortUuid = (uuid) => uuid?.replace(/^0000([\da-f]{4})-0000-1000-8000-00805f9b34fb$/i, '$1').toUpperCase();
  get('project-summary').hidden = !projectMode;
  const ecu = project.ecuFormat ? ` · ${project.ecuFormat === 'elm327' ? 'ELM327' : 'OBD-II'} ECU` : '';
  get('project-summary').textContent = `${project.protocolName}${ecu} · ${project.count} 条指令体规则${state.mock.enabled ? '' : ' · 请在 Mock 管理启用并保存'}`;
  get('vci-source-field').hidden = get('pick-vci').hidden = !vciMode;
  get('notify-data-label').textContent = projectMode ? '响应指令体（自动封装）' : '原始通知字节';
  get('notify-hint').hidden = !projectMode;
  if (projectMode) { vciName.value = project.project.name; vciAddress.value = project.project.address; }
  else if (!vciMode) { vciName.value = 'BLE2WiFi Echo'; vciAddress.value = '02:00:00:00:00:01'; }
  options(host, state.interfaces.map(({ address, name }) => [address,
    address === '127.0.0.1' ? '本机 · 127.0.0.1' : `局域网 · ${name} · ${address}`]));
  if (!restoredHost) {
    const savedHost = localStorage.getItem('listener-host');
    if (state.interfaces.some(({ address }) => address === savedHost)) host.value = savedHost;
    restoredHost = true;
  }
  host.disabled = port.disabled = pending || running;
  get('start').hidden = running;
  get('stop').hidden = !running;
  get('stop').disabled = pending;
  get('start').disabled = pending;
  vciName.disabled = vciAddress.disabled = vciSource.disabled = get('pick-vci').disabled = pending || running;
  vciName.disabled ||= !vciMode;
  vciAddress.disabled ||= !vciMode;
  const sources = running && state.activeVci ? [state.activeVci] : [...state.vciSources];
  if (!running && state.externalVci) sources.push(state.externalVci);
  const entries = sources.map(({ id, name, group }) => [id, group ? `${group} / ${name}` : `文件 · ${name}`]);
  if (!running) entries.unshift(['', sources.length ? '选择 VCI 日志' : '暂无 VCI 日志']);
  options(vciSource, entries);
  const trace = state.activeVci ?? sources.find(({ id }) => id === selectedVci) ?? (sources.length === 1 ? sources[0] : null);
  const gatt = projectMode ? project.project : vciMode ? trace?.gatt : undefined;
  get('fixture-service').textContent = gatt ? shortUuid(gatt.serviceUuid) : 'FFF0';
  get('fixture-channels').textContent = gatt ? `${shortUuid(gatt.writeCharacteristicUuid)} / ${shortUuid(gatt.notifyCharacteristicUuid)}` : vciMode ? 'FFF2 / FFF1' : 'FFF1 / FFF1';
  vciSource.value = trace?.id ?? '';
  const summary = get('vci-summary');
  summary.hidden = !vciMode || !trace;
  summary.textContent = trace ? `${trace.gatt ? 'TC · ' : ''}${trace.count} 条请求` : '';
  summary.title = trace ? `${trace.name}：忽略 ${trace.duplicates} 条相邻重复响应、${trace.unrelated} 条未配对响应` : '';
  get('status').textContent = running ? '监听中' : '未监听';
  get('status').parentElement.classList.toggle('on', running);
  get('token-field').hidden = !state.token;
  document.querySelector('[data-copy="endpoint"]').disabled = !running;
  endpointPreview();
  get('session-total').textContent = state.sessions.length;
  get('online').textContent = `${state.sessions.length} 在线`;
  get('in-total').textContent = state.counts.in;
  get('out-total').textContent = state.counts.out;

  const links = state.sessions.flatMap((session) => session.links.map((gatt) => ({
    ...gatt, sessionId: session.id, key: JSON.stringify([session.id, gatt.id]),
  })));
  get('link-total').textContent = links.length;
  get('sessions').replaceChildren(...(state.sessions.length ? state.sessions.map((session) => {
    const row = element('div', undefined, 'session');
    row.append(element('strong', `${session.id.slice(0, 8)} · ${session.address}`, 'mono'),
      element('span', `${session.scanning ? '扫描中' : '空闲'} · ${session.links.length} 个 GATT 连接`, 'muted'));
    return row;
  }) : [element('p', '暂无在线会话', 'muted')]));
  options(link, links.map((gatt) => [gatt.key, `${gatt.sessionId.slice(0, 8)} / ${gatt.id.slice(0, 8)}${gatt.subscribed ? ' · 已订阅' : ''}`]), '暂无连接');
  link.disabled = !links.length;
  get('notify').disabled = !links.find((gatt) => gatt.key === link.value)?.subscribed;
  get('disconnect').disabled = !link.value;
  if (!get('page-live').hidden) renderTraffic();
  if (!get('page-history').hidden) refreshHistory(state.history);
}

function applyState(snapshot) {
  state = snapshot;
  render();
}

function showFeedback(text, error = false) {
  const feedback = get('feedback');
  feedback.textContent = text;
  feedback.hidden = !text;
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
  if (profile.value === 'vci' && !vciSource.value) {
    showFeedback('请在模拟外设中选择已保存的 VCI 日志，或打开日志文件。', true);
    vciSource.focus();
    return;
  }
  const name = vciName.value.trim();
  const address = vciAddress.value.toUpperCase();
  selectedVci = vciSource.value;
  await listener('start', [host.value, port.valueAsNumber, name, address, selectedVci, profile.value, projectSource.value]);
  if (state?.endpoint) {
    vciName.value = name;
    vciAddress.value = address;
    if (profile.value === 'vci') {
      localStorage.setItem('vci-name', name);
      localStorage.setItem('vci-address', address);
    }
    localStorage.setItem('listener-profile', profile.value);
    localStorage.setItem('vci-source', selectedVci);
    localStorage.setItem('listener-host', host.value);
    localStorage.setItem('listener-port', port.value);
  }
});
projectSource.addEventListener('change', () => { showFeedback(); render(); });
profile.addEventListener('change', () => {
  if (profile.value === 'vci') {
    vciName.value = localStorage.getItem('vci-name') ?? 'BLE2WiFi VCI';
    vciAddress.value = localStorage.getItem('vci-address') ?? '02:00:00:00:00:01';
  }
  showFeedback();
  render();
});
vciSource.addEventListener('change', () => { selectedVci = vciSource.value; showFeedback(); render(); });
get('pick-vci').addEventListener('click', () => vciFile.click());
vciFile.addEventListener('change', async () => {
  const [file] = vciFile.files;
  vciFile.value = '';
  if (!file || pending) return;
  if (file.size > 4 * 1024 * 1024) return showFeedback('VCI 日志超过 4 MiB', true);
  pending = true;
  render();
  try {
    if (await execute('loadVciTrace', [file.name, new Uint8Array(await file.arrayBuffer())], 'VCI 日志已载入。')) selectedVci = 'external';
  }
  catch (error) { showFeedback(error.message, true); }
  finally { pending = false; render(); }
});
get('stop').addEventListener('click', () => listener('stop'));
host.addEventListener('change', endpointPreview);
port.addEventListener('input', endpointPreview);
get('clear').addEventListener('click', () => execute('clear'));
link.addEventListener('change', render);
get('notify-form').addEventListener('submit', (event) => {
  event.preventDefault();
  if (link.value) execute('notify', [...JSON.parse(link.value), get('encoding').value, get('payload').value], '通知已发送');
});
get('disconnect').addEventListener('click', () => {
  if (link.value) execute('disconnect', JSON.parse(link.value), 'GATT 连接已断开');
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
  button.addEventListener('click', () => execute('copy', [button.dataset.copy], '已复制'));
}

function switchPage(page) {
  for (const button of navigation) {
    const active = button.dataset.page === page;
    get(`page-${button.dataset.page}`).hidden = !active;
    if (active) {
      button.setAttribute('aria-current', 'page');
      document.querySelector('.workspace').textContent = button.textContent.trim();
    } else button.removeAttribute('aria-current');
  }
  if (page === 'mock') openMock();
  render();
}

for (const button of navigation) button.addEventListener('click', () => switchPage(button.dataset.page));

bridge.subscribe(applyState);
execute('snapshot');
