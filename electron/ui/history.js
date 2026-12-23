'use strict';

function installHistory({ get, bridge, element, applyState }) {
  const { t } = window.i18n;
  const currentList = get('history-current');
  const list = get('history-entries');
  const search = get('history-search');
  const dialog = get('history-dialog');
  const frames = get('history-frames');
  const frameView = frames.parentElement;
  const frameSearch = get('history-frame-search');
  const previousMatch = get('history-previous-match');
  const nextMatch = get('history-next-match');
  let date;
  let titleDate;
  let clock;
  function buildFormatters() {
    const locale = window.i18n.locale();
    date = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'medium', hourCycle: 'h23' });
    titleDate = new Intl.DateTimeFormat(locale, {
      month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
    });
    clock = new Intl.DateTimeFormat(locale, {
      hour: '2-digit', minute: '2-digit', second: '2-digit', fractionalSecondDigits: 3, hourCycle: 'h23',
    });
  }
  buildFormatters();
  const statusLabel = (status) => t(`history.status.${status}`);
  const directionLabel = (direction) => {
    if (direction === 'in') return 'App → PC';
    if (direction === 'out') return 'PC → App';
    return t('direction.system');
  };
  const pageSize = 60;
  let entries = [];
  let selected;
  let revision = -1;
  let loadedQuery;
  let fetching = false;
  let latest;
  let page = 0;
  let pageKey;
  let detailSequence = 0;
  let loadingFrames = false;
  let detailEntry;
  let pageFrames = [];
  let format = 'content';
  let matchPositions = [];
  let matchCursor = -1;
  let scanned = 0;
  let finding = false;
  let findTimer;
  let findSequence = 0;
  let scrollTarget;
  let limit = 60;
  const currentQuery = () => search.value.trim().toLowerCase();
  const lastPage = (entry) => Math.max(0, Math.ceil((entry?.frameCount ?? 0) / pageSize) - 1);
  const atBottom = () => frameView.scrollHeight - frameView.clientHeight - frameView.scrollTop <= 2;

  let lastWarning = '';
  function warning(message) {
    lastWarning = message ?? '';
    const output = get('history-warning');
    output.textContent = lastWarning;
    output.hidden = !lastWarning;
  }

  function entryTitle(entry) {
    if (!entry) return t('history.recordDetails');
    if (entry.type !== 'listener') return entry.action;
    return `${titleDate.format(new Date(entry.timestamp))} · ${entry.mockTextName ?? t('history.noMockText')}`;
  }

  function renderMetadata(entry) {
    const metadata = get('history-meta');
    const status = get('history-status');
    metadata.hidden = status.hidden = !entry;
    get('history-placeholder').hidden = Boolean(entry);
    get('history-detail-heading').textContent = entryTitle(entry);
    get('history-time').textContent = entry ? date.format(new Date(entry.timestamp)) : '';
    metadata.replaceChildren();
    if (!entry) return;

    status.textContent = statusLabel(entry.status);
    status.className = `tag history-status ${entry.status}`;
    const fields = entry.type === 'listener' ? [
      [t('history.listenAddress'), entry.endpoint],
      [t('history.endedAt'), entry.endedAt === undefined ? '—' : date.format(new Date(entry.endedAt))],
      [t('history.messagesLabel'), entry.frameCount],
    ] : [
      [t('history.session'), entry.sessionId], [t('history.requestId'), entry.requestId],
      [t('history.gattConnection'), entry.connectionId], [t('history.mockRule'), entry.rule],
      [t('history.fallback'), entry.fallback && (entry.fallback === 'echo' ? t('history.fallback.echo') : t('history.fallback.readValue'))],
    ];
    for (const [name, value] of fields) {
      if (value === undefined) continue;
      const field = element('div');
      field.append(element('dt', name), element('dd', value));
      metadata.append(field);
    }
  }

  function highlight(node, value, hex = false) {
    const query = frameSearch.value.trim().toLowerCase();
    const needle = hex ? query.replace(/\s+/g, '') : query;
    const haystack = hex ? value.replaceAll(' ', '') : value;
    const start = haystack.toLowerCase().indexOf(needle);
    if (!needle || start === -1) {
      node.textContent = value;
      return;
    }
    const last = start + needle.length - 1;
    const displayed = (index) => hex ? Math.floor(index / 2) * 3 + index % 2 : index;
    node.append(value.slice(0, displayed(start)),
      element('mark', value.slice(displayed(start), displayed(last) + 1)),
      value.slice(displayed(last) + 1));
  }

  function renderFrame(frame, index) {
    const match = matchPositions[matchCursor];
    const field = match?.index === index ? match.field : undefined;
    const item = element('li', undefined, field ? 'history-frame located' : 'history-frame');
    const heading = element('div', undefined, 'history-frame-info');
    heading.append(element('span', '#' + (index + 1), 'history-frame-number muted mono'));
    const timestamp = new Date(frame.timestamp);
    if (Number.isFinite(timestamp.getTime())) heading.append(element('time', clock.format(timestamp), 'muted mono'));
    heading.append(element('span', directionLabel(frame.direction), 'tag direction ' + frame.direction));
    const action = element('h3', undefined, 'mono');
    if (field === 'action') highlight(action, frame.action);
    else action.textContent = frame.action;
    heading.append(action);
    if (frame.sessionId) {
      const session = element('span', undefined, 'muted mono');
      if (field === 'sessionId') highlight(session, frame.sessionId);
      else session.textContent = frame.sessionId.slice(0, 8);
      session.title = frame.requestId ? frame.sessionId + '\n' + t('history.requestId') + ' ' + frame.requestId : frame.sessionId;
      heading.append(session);
    }
    item.append(heading);

    function appendContent(label, value, marked, hex = false) {
      const line = element('div', undefined, 'history-frame-content');
      const body = element('code');
      if (marked) highlight(body, value, hex);
      else body.textContent = value;
      line.append(element('span', label, 'muted'), body);
      item.append(line);
    }

    if (format === 'json') {
      appendContent('JSON', frame.json, Boolean(field));
      return item;
    }
    if (format === 'hex') {
      const bytes = payloadViews(frame.packet?.raw ?? frame.value);
      if (bytes) appendContent('Hex', bytes.hex || t('common.emptyPayload'), Boolean(field), true);
      return item;
    }

    const payload = payloadViews(frame.value);
    const contentType = payload ? (payload.readable ? 'text' : 'hex') : 'json';
    const content = {
      json: ['JSON', frame.json],
      text: ['UTF-8', payload?.text ?? ''],
      hex: ['Hex', payload?.hex ?? ''],
    };
    if ((!frame.packet || field === 'json') && (frame.json !== '{}' || payload || field === 'json')) {
      const [label, value] = content[contentType];
      appendContent(label, value || t('common.emptyPayload'), field === contentType, contentType === 'hex');
    }
    if (Object.hasOwn(content, field) && field !== contentType) {
      const [label, value] = content[field];
      appendContent(label, value, true, field === 'hex');
    } else if (field === 'requestId' || field === 'connectionId' || field === 'rule') {
      const label = { requestId: t('history.requestId'), connectionId: t('history.gattConnection'), rule: t('history.mockRule') }[field];
      appendContent(label, frame[field], true);
    }
    if (frame.packet) {
      appendContent(t('history.protocolFrame'), packetPreview(frame.packet), field === 'packet');
      if (frame.state !== undefined) appendContent(t('history.scenario'),
        t('history.scenarioValue', { step: (frame.step ?? 0) + 1, state: frame.state }), false);
    }
    return item;
  }

  function scrollToMatch() {
    if (scrollTarget === undefined) return;
    const item = frames.children[scrollTarget - page * pageSize];
    if (!item) return;
    scrollTarget = undefined;
    const target = item.querySelector('mark') ?? item;
    target.scrollIntoView({ block: 'center', inline: 'nearest' });
  }

  function renderPage() {
    frames.replaceChildren(...pageFrames.map((frame, index) => renderFrame(frame, page * pageSize + index)));
    scrollToMatch();
  }

  function renderMatchCount() {
    let label = '';
    if (matchPositions.length) label = (matchCursor + 1) + ' / ' + matchPositions.length;
    else if (frameSearch.value.trim()) label = finding || findTimer ? t('history.searching') : t('history.noMatch');
    const count = get('history-frame-match-count');
    if (count.textContent !== label) count.textContent = label;
    previousMatch.disabled = nextMatch.disabled = !matchPositions.length;
  }

  function resetFrameSearch() {
    clearTimeout(findTimer);
    findTimer = undefined;
    findSequence++;
    finding = false;
    scanned = 0;
    matchPositions = [];
    matchCursor = -1;
    scrollTarget = undefined;
  }

  function locateMatch(cursor) {
    const match = matchPositions[cursor];
    if (!match) return;
    matchCursor = cursor;
    scrollTarget = match.index;
    const nextPage = Math.floor(match.index / pageSize);
    if (page === nextPage) renderPage();
    else {
      page = nextPage;
      updateDetail(detailEntry);
    }
    renderMatchCount();
  }

  async function refreshFrameSearch() {
    const query = frameSearch.value.trim();
    if (!query || !detailEntry || findTimer || finding || scanned >= detailEntry.frameCount) return;
    const sequence = findSequence;
    const offset = scanned;
    finding = true;
    renderMatchCount();
    try {
      const { value, error } = await bridge.historyFindFrames(detailEntry.id, query, offset);
      if (sequence !== findSequence) return;
      if (error) throw new Error(error);
      scanned = value.scanned;
      for (const match of value.matches) matchPositions.push(match);
      if (matchCursor === -1 && matchPositions.length) locateMatch(0);
    } catch (error) {
      if (sequence === findSequence) warning(error.message);
      return;
    } finally {
      if (sequence === findSequence) {
        finding = false;
        renderMatchCount();
      }
    }
    if (sequence === findSequence && scanned > offset && scanned < detailEntry.frameCount) refreshFrameSearch();
  }

  async function updateDetail(entry) {
    const newestPage = lastPage(entry);
    const followedLive = detailEntry?.status === 'listening' && page === lastPage(detailEntry) &&
      !frameSearch.value.trim() && atBottom();
    if (detailEntry?.id !== entry?.id) {
      page = entry?.status === 'listening' ? newestPage : 0;
      frameSearch.value = '';
      resetFrameSearch();
      renderMatchCount();
    } else if (followedLive) {
      page = newestPage;
    }
    detailEntry = entry;
    const nextPageKey = entry ? `${entry.id}:${page}` : '';
    if (pageKey !== nextPageKey) {
      pageKey = nextPageKey;
      loadingFrames = false;
      detailSequence++;
      pageFrames = [];
      frames.replaceChildren();
      frameView.scrollTop = 0;
    }
    renderMetadata(entry);
    get('history-frame-toolbar').hidden = !entry;
    const pageCount = newestPage + 1;
    get('history-frame-pages').hidden = pageCount <= 1;
    get('history-frame-page').textContent = `${page + 1} / ${pageCount}`;
    get('history-previous-page').disabled = page === 0;
    get('history-next-page').disabled = page + 1 >= pageCount;
    if (!entry) return;
    refreshFrameSearch();
    const offset = page * pageSize + pageFrames.length;
    const size = Math.min((page + 1) * pageSize, entry.frameCount) - offset;
    if (size <= 0 || loadingFrames) return;
    loadingFrames = true;
    const sequence = detailSequence;
    try {
      const { value, error } = await bridge.historyDetail(entry.id, offset, size);
      if (sequence !== detailSequence) return;
      if (error) throw new Error(error);
      if (!value?.frames.length) return;
      const scrollToLatest = (detailEntry.status === 'listening' || followedLive) && page === lastPage(detailEntry) &&
        !frameSearch.value.trim() && atBottom();
      pageFrames.push(...value.frames);
      frames.append(...value.frames.map((frame, index) => renderFrame(frame, offset + index)));
      if (scrollToLatest) frameView.scrollTop = frameView.scrollHeight;
      scrollToMatch();
    } catch (error) {
      if (sequence === detailSequence) warning(error.message);
      return;
    } finally {
      if (sequence === detailSequence) loadingFrames = false;
    }
    if (entry.frameCount < detailEntry.frameCount) updateDetail(detailEntry);
  }

  function renderEntry(entry) {
    const item = element('li');
    const button = element('button', undefined, 'catalog-entry history-entry');
    button.type = 'button';
    button.dataset.id = entry.id;
    button.setAttribute('aria-pressed', String(entry.id === selected));
    const heading = element('span', undefined, 'history-entry-heading');
    const title = entryTitle(entry);
    heading.append(element('strong', title, 'entry-title mono'));
    button.title = title;
    const status = statusLabel(entry.status);
    let description;
    if (entry.type === 'listener') {
      description = [t('unit.messages', { count: entry.frameCount }), entry.endpoint];
      if (entry.status === 'listening') heading.append(element('span', status, 'tag history-status listening'));
      else description.unshift(status);
    } else {
      heading.append(element('span', date.format(new Date(entry.timestamp)), 'muted mono'));
      const views = payloadViews(entry.payload);
      const preview = (views?.text || views?.hex)?.replace(/\s+/g, ' ').slice(0, 96);
      description = [t('history.legacy'), status, entry.rule ?? preview, entry.sessionId.slice(0, 8)];
    }
    button.append(heading, element('span', description.filter(Boolean).join(' · '), 'entry-description muted'));
    item.append(button);
    return item;
  }

  function renderList() {
    const current = entries.find((entry) => entry.status === 'listening');
    const visible = entries.filter((entry) => entry !== current && entry.matches);
    const selectedEntry = visible.find((entry) => entry.id === selected) ?? current ?? visible[0];
    selected = selectedEntry?.id;
    const displayed = visible.slice(0, limit);
    if (selectedEntry && selectedEntry !== current && !displayed.includes(selectedEntry)) displayed.push(selectedEntry);
    const focused = document.activeElement.closest('#history-current, #history-entries') && document.activeElement.dataset.id;
    currentList.hidden = !current;
    currentList.replaceChildren(...(current ? [renderEntry(current)] : []));
    list.replaceChildren(...displayed.map(renderEntry));
    if (focused) get('page-history').querySelector(`button[data-id="${CSS.escape(focused)}"]`)?.focus({ preventScroll: true });
    const visibleCount = visible.length + Number(Boolean(current));
    get('history-count').textContent = visibleCount === entries.length ? t('history.count', { count: entries.length }) : `${visibleCount} / ${entries.length}`;
    get('history-empty').hidden = Boolean(visibleCount);
    get('history-empty').textContent = entries.length ? t('history.emptyFiltered') : t('history.empty');
    get('history-more').hidden = visible.length <= limit;
    updateDetail(selectedEntry);
  }

  search.addEventListener('input', () => {
    limit = 60;
    list.scrollTop = 0;
    refreshHistory(latest);
  });
  frameSearch.addEventListener('input', () => {
    resetFrameSearch();
    if (frameSearch.value.trim()) {
      findTimer = setTimeout(() => {
        findTimer = undefined;
        refreshFrameSearch();
      }, 150);
    }
    renderPage();
    renderMatchCount();
  });
  function stepMatch(step) {
    if (!matchPositions.length) return;
    locateMatch((matchCursor + step + matchPositions.length) % matchPositions.length);
  }
  previousMatch.addEventListener('click', () => stepMatch(-1));
  nextMatch.addEventListener('click', () => stepMatch(1));
  frameSearch.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && !event.isComposing) {
      event.preventDefault();
      stepMatch(event.shiftKey ? -1 : 1);
    }
  });
  const formatButtons = document.querySelectorAll('[data-history-format]');
  for (const button of formatButtons) {
    button.addEventListener('click', () => {
      format = button.dataset.historyFormat;
      for (const option of formatButtons) option.setAttribute('aria-pressed', String(option === button));
      renderPage();
    });
  }
  get('history-more').addEventListener('click', () => { limit += 60; renderList(); });
  for (const [id, step] of [['history-previous-page', -1], ['history-next-page', 1]]) {
    get(id).addEventListener('click', () => {
      page += step;
      scrollTarget = undefined;
      updateDetail(detailEntry);
    });
  }
  for (const group of [currentList, list]) {
    group.addEventListener('click', (event) => {
      const button = event.target.closest('button[data-id]');
      if (!button) return;
      selected = button.dataset.id;
      renderList();
    });
  }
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

  async function refreshHistory(info) {
    latest = info;
    warning(info?.warning);
    get('history-clear').disabled = !info || info.count <= Number(info.listening);
    get('history-clear-detail').textContent = info?.listening ? t('history.clearDetailActive') : t('history.clearDetail');
    const query = currentQuery();
    if (!info || fetching || (revision >= info.revision && loadedQuery === query) || get('page-history').hidden) return;
    fetching = true;
    try {
      const { value, error } = await bridge.historyList(query);
      if (error) throw new Error(error);
      revision = value.revision;
      loadedQuery = query;
      if (query === currentQuery()) {
        entries = value.entries;
        renderList();
      }
    } catch (error) { warning(error.message); return; }
    finally { fetching = false; }
    if (latest?.revision > revision || loadedQuery !== currentQuery()) refreshHistory(latest);
  }

  function relocalize() {
    buildFormatters();
    if (latest) {
      warning(lastWarning);
      get('history-clear-detail').textContent = latest.listening ? t('history.clearDetailActive') : t('history.clearDetail');
    }
    if (detailEntry) renderMetadata(detailEntry);
    renderList();
    renderPage();
    renderMatchCount();
  }

  return { refreshHistory, relocalize };
}
