'use strict';

function installHistory({ get, bridge, element, applyState }) {
  const list = get('history-entries');
  const operation = get('history-operation');
  const dialog = get('history-dialog');
  const date = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium', timeStyle: 'medium', hourCycle: 'h23' });
  const clock = new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' });
  const statuses = { success: '成功', error: '失败', pending: '等待响应', incomplete: '未完成', event: '事件' };
  const directions = { in: 'App → PC', out: 'PC → App', system: '系统' };
  let entries = [];
  let selected;
  let revision = -1;
  let fetching = false;
  let latest;
  let detailSequence = 0;
  let detailKey;
  let limit = 60;

  function payloadViews(value) {
    if (value === undefined) return null;
    try {
      const bytes = Uint8Array.from(atob(value), (char) => char.charCodeAt(0));
      let text;
      try { text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes); } catch {}
      const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0').toUpperCase()).join(' ');
      return { text, hex, length: bytes.length };
    } catch { return null; }
  }

  function warning(message) {
    const output = get('history-warning');
    output.textContent = message ?? '';
    output.hidden = !message;
  }

  function renderDetail(entry) {
    const metadata = get('history-meta');
    const frames = get('history-frames');
    const status = get('history-status');
    metadata.hidden = status.hidden = !entry;
    get('history-placeholder').hidden = Boolean(entry);
    get('history-detail-heading').textContent = entry?.action ?? '交互详情';
    get('history-time').textContent = entry ? date.format(entry.timestamp) : '';
    metadata.replaceChildren();
    frames.replaceChildren();
    if (!entry) return;

    status.textContent = statuses[entry.status];
    status.className = `tag history-status ${entry.status}`;
    const fields = [['会话', entry.sessionId], ['请求 ID', entry.requestId], ['GATT 连接', entry.connectionId],
      ['Mock 规则', entry.rule], ['未命中处理', entry.fallback && (entry.fallback === 'echo' ? '自动回显' : '仅更新读回值')]];
    for (const [name, value] of fields) {
      if (value === undefined) continue;
      const field = element('div');
      field.append(element('dt', name), element('dd', value));
      metadata.append(field);
    }
    for (const frame of entry.frames) {
      const item = element('li', undefined, 'panel history-frame');
      const heading = element('div', undefined, 'panel-header');
      heading.append(element('h3', frame.action, 'mono'), element('span', directions[frame.direction], `tag direction ${frame.direction}`));
      const content = element('div', undefined, 'panel-body');
      const payload = payloadViews(frame.value);
      if (payload) {
        const views = element('div', undefined, 'payload-views');
        for (const [label, value] of [['UTF-8', payload.text], ['Hex', payload.hex]]) {
          const view = element('div');
          view.append(element('h3', `${label} · ${payload.length} B`), element('pre', value ?? '无有效 UTF-8 文本'));
          views.append(view);
        }
        content.append(views);
      }
      const disclosure = element('details');
      let json = frame.json;
      try { json = JSON.stringify(JSON.parse(json), null, 2); } catch {}
      disclosure.append(element('summary', '原始帧 JSON'), element('pre', json));
      content.append(disclosure);
      item.append(heading, content);
      frames.append(item);
    }
  }

  async function updateDetail(entry) {
    const key = entry ? `${entry.id}:${entry.frameCount}:${entry.status}` : '';
    if (detailKey === key) return;
    const replace = !detailKey?.startsWith(`${entry?.id}:`);
    detailKey = key;
    const sequence = ++detailSequence;
    if (replace) renderDetail();
    if (!entry) return;
    try {
      const { value, error } = await bridge.historyDetail(entry.id);
      if (sequence !== detailSequence) return;
      if (error) throw new Error(error);
      renderDetail(value);
    } catch (error) {
      if (sequence !== detailSequence) return;
      detailKey = undefined;
      warning(error.message);
    }
  }

  function renderList() {
    const filter = operation.value;
    const query = get('history-search').value.trim().toLowerCase();
    const visible = entries.filter((entry) => {
      if (filter && entry.action !== filter) return false;
      if (!query) return true;
      return [entry.action, entry.sessionId, entry.connectionId, entry.rule, entry.payloadText, entry.payloadHex]
        .some((value) => value?.toLowerCase().includes(query));
    });
    if (!visible.some((entry) => entry.id === selected)) selected = visible[0]?.id;
    const active = visible.find((entry) => entry.id === selected);
    const displayed = visible.slice(0, limit);
    if (active && !displayed.includes(active)) displayed.push(active);
    const items = displayed.map((entry) => {
      const item = element('li');
      const button = element('button', undefined, 'catalog-entry history-entry');
      button.type = 'button';
      button.dataset.id = entry.id;
      button.setAttribute('aria-pressed', String(entry.id === selected));
      const heading = element('span', undefined, 'history-entry-heading');
      heading.append(element('strong', entry.action, 'entry-title mono'), element('span', clock.format(entry.timestamp), 'muted mono'));
      const preview = (entry.payloadText || entry.payloadHex)?.replace(/\s+/g, ' ').slice(0, 96);
      button.append(heading, element('span', [statuses[entry.status], entry.rule ?? preview, entry.sessionId.slice(0, 8)]
        .filter(Boolean).join(' · '), 'entry-description muted'));
      item.append(button);
      return item;
    });
    const focused = list.contains(document.activeElement) && document.activeElement.dataset.id;
    list.replaceChildren(...items);
    if (focused) list.querySelector(`button[data-id="${CSS.escape(focused)}"]`)?.focus({ preventScroll: true });
    get('history-count').textContent = visible.length === entries.length ? `${entries.length} 条` : `${visible.length} / ${entries.length}`;
    get('history-empty').hidden = Boolean(visible.length);
    get('history-empty').textContent = entries.length ? '没有匹配的记录' : '暂无蓝牙交互记录';
    get('history-more').hidden = visible.length <= limit;
    updateDetail(active);
  }

  function resetFilter() {
    limit = 60;
    list.scrollTop = 0;
    renderList();
  }

  get('history-search').addEventListener('input', resetFilter);
  operation.addEventListener('change', resetFilter);
  get('history-more').addEventListener('click', () => { limit += 60; renderList(); });
  list.addEventListener('click', (event) => {
    const button = event.target.closest('button[data-id]');
    if (!button) return;
    selected = button.dataset.id;
    renderList();
  });
  get('history-clear').addEventListener('click', () => dialog.showModal());
  get('history-cancel').addEventListener('click', () => dialog.close());
  get('history-confirm').addEventListener('click', async () => {
    dialog.close();
    try {
      const { state, error } = await bridge.clearHistory();
      applyState(state);
      if (error) throw new Error(error);
    } catch (error) { warning(error.message); }
  });

  return async function refreshHistory(info) {
    latest = info;
    warning(info?.warning);
    get('history-clear').disabled = !info?.count;
    if (!info || fetching || revision >= info.revision || get('page-history').hidden) return;
    fetching = true;
    try {
      const { value, error } = await bridge.historyList();
      if (error) throw new Error(error);
      revision = value.revision;
      entries = value.entries.map(({ payload, ...entry }) => {
        const views = payloadViews(payload);
        return { ...entry, payloadText: views?.text, payloadHex: views?.hex };
      });
      const current = operation.value;
      const actions = Array.from(new Set(entries.map((entry) => entry.action))).sort();
      operation.replaceChildren(new Option('全部操作', ''), ...actions.map((action) => new Option(action, action)));
      operation.value = actions.includes(current) ? current : '';
      renderList();
    } catch (error) { warning(error.message); return; }
    finally { fetching = false; }
    if (latest?.revision > revision) refreshHistory(latest);
  };
}
