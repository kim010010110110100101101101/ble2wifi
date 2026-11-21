'use strict';

const bridge = window.bleBridge;
const get = (id) => document.getElementById(id);
const host = get('host');
const port = get('port');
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
  }
  if (get('frame-json').textContent !== detail) get('frame-json').textContent = detail;
}

function render() {
  if (!state) return;
  const running = Boolean(state.endpoint);
  options(host, state.interfaces.map(({ address, name }) => [address,
    address === '127.0.0.1' ? '本机 · 127.0.0.1' : `${name} · ${address}`]));
  host.disabled = port.disabled = pending || running;
  get('start').hidden = running;
  get('stop').hidden = !running;
  get('start').disabled = get('stop').disabled = pending;
  get('status').textContent = running ? '监听中' : '未监听';
  get('status').parentElement.classList.toggle('on', running);
  get('token-field').hidden = !state.token;
  document.querySelector('[data-copy="endpoint"]').disabled = !running;
  endpointPreview();
  get('echo').checked = state.echo;
  get('mock-status').textContent = state.mock.enabled ? `${state.mock.count} 条已启用` : '未启用';
  get('mock-status').classList.toggle('on', state.mock.enabled);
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
  } catch (error) { showFeedback(error.message, true); }
  render();
}

async function listener(action, parameters) {
  if (pending) return;
  pending = true;
  render();
  try { await execute(action, parameters); }
  finally { pending = false; render(); }
}

get('listener-form').addEventListener('submit', (event) => {
  event.preventDefault();
  listener('start', [host.value, port.valueAsNumber]);
});
get('stop').addEventListener('click', () => listener('stop'));
host.addEventListener('change', endpointPreview);
port.addEventListener('input', endpointPreview);
get('clear').addEventListener('click', () => execute('clear'));
get('echo').addEventListener('change', (event) => execute('echo', [event.target.checked]));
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
get('open-mock').addEventListener('click', () => {
  switchPage('mock');
  get('mock-catalog-heading').focus();
});

bridge.subscribe(applyState);
execute('snapshot');
