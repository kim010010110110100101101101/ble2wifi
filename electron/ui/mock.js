'use strict';

function installMock({ get, bridge, element, applyState }) {
  const catalog = get('mock-rules');
  const enabled = get('mock-enabled');
  const dialog = get('mock-dialog');
  const fileFormat = get('mock-file-format');
  const fileInput = get('mock-file');
  const fileSource = get('mock-source');
  const hints = { text: '精确匹配 UTF-8 文本，区分大小写与空格。', json: '填写 JSON 对象，指定字段须等值，允许额外字段。', hex: '精确匹配字节，例如 AA 01。' };
  const formats = { text: 'TEXT', json: 'JSON', hex: 'HEX' };
  let groups = [];
  let saved;
  let groupIndex = 0;
  let ruleIndex = -1;
  let editing = false;
  let loading = false;
  let saving = false;
  let previewSequence = 0;
  let ruleLimit;
  let responseLimit;
  let format = 'text';
  let importWarning;

  function setFeedback(message, error = false, target = 'mock-feedback') {
    const output = get(target);
    output.textContent = message ?? '';
    output.hidden = !message;
    output.classList.toggle('error', error);
  }

  const activeGroup = () => groups[groupIndex];
  const activeRule = () => activeGroup()?.rules[ruleIndex];
  const activeTooling = () => activeGroup()?.files?.[ruleIndex - activeGroup().rules.length];
  const countRules = () => groups.reduce((count, group) => count + group.rules.length, 0);
  const countFiles = () => groups.reduce((count, group) => count + (group.files?.length ?? 0), 0);
  const responseType = (group, index) => group.responseTypes[Math.min(index, group.responseTypes.length - 1)];

  function toDraft(imported) {
    const draft = structuredClone(imported);
    for (const group of draft) {
      if (group.matchType === 'json') {
        for (const rule of group.rules) rule.request = JSON.stringify(rule.request, null, 2);
      }
    }
    return draft;
  }

  function source() {
    return JSON.stringify({ groups: groups.map((group) => ({ ...group, rules: group.rules.map((rule) => {
      if (group.matchType !== 'json') return rule;
      try { return { ...rule, request: JSON.parse(rule.request) }; }
      catch { throw new Error(`「${group.name}」中的「${rule.name || '未命名规则'}」需要有效的 JSON 匹配内容`); }
    }) })) });
  }

  function clearPreview() {
    previewSequence++;
    get('mock-result').hidden = true;
  }

  function renderList() {
    const query = get('mock-search').value.trim().toLowerCase();
    const matches = (...values) => values.some((value) => value.toLowerCase().includes(query));
    function entry(groupPosition, rulePosition, name, className) {
      const button = element('button', undefined, `catalog-entry ${className}`);
      button.type = 'button';
      button.dataset.group = groupPosition;
      button.dataset.rule = rulePosition;
      button.disabled = saving || !saved;
      button.setAttribute('aria-pressed', String(groupPosition === groupIndex && rulePosition === ruleIndex));
      button.append(element('span', name, 'entry-title'));
      return button;
    }
    const items = groups.flatMap((group, groupPosition) => {
      const groupMatches = matches(group.name, formats[group.matchType]);
      const children = group.rules.flatMap((rule, rulePosition) => {
        if (!groupMatches && !matches(rule.name, rule.request)) return [];
        const child = element('li');
        child.append(entry(groupPosition, rulePosition, rule.name || '未命名规则', 'rule-entry'));
        return [child];
      });
      for (const [fileIndex, file] of (group.files ?? []).entries()) {
        if (!groupMatches && !matches(file.name)) continue;
        const child = element('li');
        const button = entry(groupPosition, group.rules.length + fileIndex, file.name.split('/').at(-1), 'rule-entry');
        button.title = file.name;
        if (group.activeFile === file.name) button.append(element('span', '当前', 'tag'));
        child.append(button);
        children.push(child);
      }
      if (!groupMatches && !children.length) return [];
      const item = element('li', undefined, 'mock-group-entry');
      const button = entry(groupPosition, -1, group.name || '未命名分组', 'group-entry');
      const icon = element('img', undefined, 'icon');
      icon.src = '../node_modules/lucide-static/icons/folder.svg';
      icon.alt = '';
      button.prepend(icon);
      button.append(element('span', `${group.rules.length + (group.files?.length ?? 0)}`, 'tag'));
      item.append(button);
      if (children.length) {
        const list = element('ul', undefined, 'mock-group-rules');
        list.append(...children);
        item.append(list);
      }
      return [item];
    });
    catalog.replaceChildren(...items);
    const files = countFiles();
    get('mock-rule-count').textContent = files ? `${countRules()} 条 · ${files} TXT` : String(countRules());
    get('mock-empty').hidden = items.length > 0;
    get('mock-empty').textContent = groups.length ? '没有匹配的分组或规则' : '暂无分组';
  }

  function render(syncFields = true) {
    const group = activeGroup();
    const rule = activeRule();
    const file = activeTooling();
    const count = countRules();
    const dirty = saved && (enabled.checked !== saved.enabled || JSON.stringify(groups) !== JSON.stringify(saved.groups));
    renderList();
    get('mock-group-editor').hidden = !group || Boolean(rule || file);
    get('mock-rule-editor').hidden = !rule;
    get('mock-tooling-editor').hidden = !file;
    get('mock-editor-empty').hidden = Boolean(group);
    if (group && !rule && !file && syncFields) {
      get('mock-group-name').value = group.name;
      get('mock-match-type').value = group.matchType;
      renderResponseTypes(group);
    }
    if (rule && syncFields) {
      get('mock-name').value = rule.name;
      get('mock-match').value = rule.request;
      renderResponses(group, rule.responses);
    }
    const current = get('mock-tooling-current');
    current.hidden = !group?.activeFile;
    current.textContent = group?.activeFile ? `当前工装文本 · ${group.activeFile}` : '';
    if (file) {
      const isActive = group.activeFile === file.name;
      get('mock-tooling-name').textContent = file.name;
      get('mock-tooling-status').textContent = isActive ? '当前用于回包的工装文本。' : '设为当前文本并保存后，此文件用于回包。';
      if (syncFields) get('mock-tooling-text').value = file.text;
    } else if (syncFields) get('mock-tooling-text').value = '';
    if (group) get('mock-group-match-hint').textContent = hints[group.matchType];
    if (rule) get('match-hint').textContent = `${group.name} · ${hints[group.matchType]}`;
    renderEditMode();
    get('mock-save-state').textContent = dirty ? '有未保存的更改。' : '按分组及组内顺序匹配，首条命中生效。';
    for (const control of get('page-mock').querySelectorAll('button, input, textarea, select')) control.disabled = saving || !saved;
    get('mock-add-group').disabled ||= groups.length >= ruleLimit;
    get('mock-add').disabled ||= count >= ruleLimit;
    get('mock-group-up').disabled ||= groupIndex <= 0;
    get('mock-group-down').disabled ||= groupIndex >= groups.length - 1;
    get('mock-match-type').disabled ||= Boolean(group?.files?.length);
    for (const select of get('mock-group-response-types').querySelectorAll('select')) select.disabled ||= Boolean(group?.files?.length);
    get('mock-use-tooling').disabled ||= !file || group.activeFile === file.name;
    get('mock-add-response-type').disabled ||= !group || group.responseTypes.length >= responseLimit;
    get('mock-add-response').disabled ||= !rule || rule.responses.length >= responseLimit;
    for (const button of get('page-mock').querySelectorAll('button[data-boundary=true]')) button.disabled = true;
    get('mock-up').disabled ||= !rule || ruleIndex <= 0;
    get('mock-down').disabled ||= !rule || ruleIndex >= group.rules.length - 1;
    get('mock-save').disabled ||= !dirty;
    get('mock-revert').disabled ||= !dirty;
  }

  function renderEditMode() {
    const page = get('page-mock');
    for (const field of page.querySelectorAll('#mock-name, #mock-match, #mock-responses textarea, #mock-tooling-text')) {
      field.readOnly = !editing;
    }
    for (const control of page.querySelectorAll('[data-mock-edit-only]')) control.hidden = !editing;
    for (const id of ['mock-edit-rule', 'mock-edit-tooling']) {
      const button = get(id);
      button.querySelector('span').textContent = editing ? '返回查看' : '修改';
      button.querySelector('img').setAttribute('src', `../node_modules/lucide-static/icons/${editing ? 'eye' : 'pencil'}.svg`);
    }
  }

  function renderResponseTypes(group) {
    get('mock-group-response-types').replaceChildren(...group.responseTypes.map((type, index) => {
      const row = element('div', undefined, 'mock-format-row');
      const label = element('label', index === 0 ? '响应格式' : `第 ${index + 1} 条响应格式`, 'field');
      const select = element('select');
      select.append(new Option('UTF-8 文本', 'text'), new Option('Hex 字节', 'hex'));
      select.value = type;
      select.addEventListener('change', () => { group.responseTypes[index] = select.value; changed(false); });
      label.append(select);
      row.append(label);
      if (index > 0) {
        const remove = element('button', '移除');
        remove.type = 'button';
        remove.setAttribute('aria-label', `移除第 ${index + 1} 条响应格式`);
        remove.addEventListener('click', () => { group.responseTypes.splice(index, 1); changed(); });
        row.append(remove);
      }
      return row;
    }));
  }

  function renderResponses(group, responses) {
    get('mock-responses').replaceChildren(...responses.map((response, index) => {
      const item = element('div', undefined, 'mock-response');
      const heading = element('div', undefined, 'toolbar');
      const actions = element('div', undefined, 'toolbar');
      actions.dataset.mockEditOnly = '';
      for (const [label, text, offset] of [['上移', '↑', -1], ['下移', '↓', 1], ['移除', '移除', 0]]) {
        const button = element('button', text, 'icon-btn');
        button.type = 'button';
        button.title = `${label}响应 ${index + 1}`;
        button.setAttribute('aria-label', button.title);
        const next = index + offset;
        button.dataset.boundary = String(offset ? next < 0 || next >= responses.length : responses.length === 1);
        button.addEventListener('click', () => {
          responses.splice(index, 1);
          if (offset) responses.splice(next, 0, response);
          changed();
        });
        actions.append(button);
      }
      heading.append(element('h3', `响应 ${index + 1} · ${formats[responseType(group, index)]}`), actions);
      const field = element('label', '返回内容', 'field');
      const text = element('textarea');
      text.rows = 3;
      text.maxLength = 4096;
      text.spellcheck = false;
      text.value = response;
      text.addEventListener('input', () => { responses[index] = text.value; changed(false); });
      field.append(text);
      item.append(heading, field);
      return item;
    }));
  }

  function changed(syncFields = true) {
    clearPreview();
    setFeedback();
    render(syncFields);
  }

  catalog.addEventListener('click', (event) => {
    const button = event.target.closest('button[data-group]');
    if (!button) return;
    const nextGroup = Number(button.dataset.group);
    const nextRule = Number(button.dataset.rule);
    if (nextGroup !== groupIndex || nextRule !== ruleIndex) editing = false;
    groupIndex = nextGroup;
    ruleIndex = nextRule;
    render();
    catalog.querySelector(`[data-group="${groupIndex}"][data-rule="${ruleIndex}"]`)?.focus();
  });
  get('mock-search').addEventListener('input', renderList);
  for (const [id, field] of [['mock-edit-rule', 'mock-name'], ['mock-edit-tooling', 'mock-tooling-text']]) {
    get(id).addEventListener('click', () => {
      editing = !editing;
      renderEditMode();
      if (editing) get(field).focus();
    });
  }
  for (const [id, target, key] of [['mock-group-name', activeGroup, 'name'], ['mock-match-type', activeGroup, 'matchType'],
    ['mock-name', activeRule, 'name'], ['mock-match', activeRule, 'request'], ['mock-tooling-text', activeTooling, 'text']]) {
    get(id).addEventListener('input', (event) => {
      target()[key] = event.target.value;
      changed(false);
    });
  }
  enabled.addEventListener('change', () => changed(false));
  get('mock-add-group').addEventListener('click', () => {
    groups.push({ name: '新建分组', matchType: 'text', responseTypes: ['text'], rules: [] });
    groupIndex = groups.length - 1;
    ruleIndex = -1;
    editing = false;
    get('mock-search').value = '';
    changed();
    get('mock-group-name').select();
  });
  async function importTooling(input, directory) {
    const selected = [...input.files];
    input.value = '';
    if (!selected.length) return;
    const files = directory ? selected.filter(({ name }) => /\.txt$/i.test(name)) : selected;
    saving = true;
    clearPreview();
    setFeedback('正在读取工装文本…');
    render(false);
    try {
      if (!files.length) throw new Error('所选目录没有 .txt 文件');
      if (files.length > 32) throw new Error('一次最多选择 32 个工装文件');
      if (files.reduce((total, file) => total + file.size, 0) > 4 * 1024 * 1024) throw new Error('所选工装文件合计超过 4 MiB');
      const inputs = await Promise.all(files.map(async (file) => ({
        name: directory ? file.webkitRelativePath.split('/').slice(1).join('/') || file.name : file.name,
        data: new Uint8Array(await file.arrayBuffer()),
      })));
      const { value, error } = await bridge.importToolingGroup(activeGroup(), inputs);
      if (error) throw new Error(error);
      groups[groupIndex] = value.group;
      get('mock-search').value = '';
      setFeedback(value.added ? `已向「${value.group.name}」添加 ${value.added} 个完整工装文本。` : '所选文本已在分组中。');
    } catch (error) { setFeedback(error.message, true); }
    finally { saving = false; render(); }
  }
  for (const [button, field, directory] of [['mock-import-tooling', 'mock-tooling-files', false],
    ['mock-import-directory', 'mock-tooling-directory', true]]) {
    const input = get(field);
    get(button).addEventListener('click', () => input.click());
    input.addEventListener('change', () => importTooling(input, directory));
  }
  for (const id of ['mock-edit-group', 'mock-tooling-group']) get(id).addEventListener('click', () => {
    ruleIndex = -1;
    editing = false;
    render();
    get('mock-group-name').focus();
  });
  get('mock-use-tooling').addEventListener('click', () => {
    activeGroup().activeFile = activeTooling().name;
    changed(false);
  });
  get('mock-remove-tooling').addEventListener('click', () => {
    const group = activeGroup();
    const file = activeTooling();
    group.files = group.files.filter(({ name }) => name !== file.name);
    if (!group.files.length) {
      delete group.files;
      delete group.activeFile;
    } else if (group.activeFile === file.name) group.activeFile = group.files[0].name;
    ruleIndex = -1;
    editing = false;
    changed();
  });
  get('mock-add').addEventListener('click', () => {
    const group = activeGroup();
    group.rules.push({ name: '', request: group.matchType === 'json' ? '{}' : '', responses: [''] });
    ruleIndex = group.rules.length - 1;
    editing = true;
    get('mock-search').value = '';
    changed();
    get('mock-name').focus();
  });
  get('mock-add-response-type').addEventListener('click', () => {
    const { responseTypes } = activeGroup();
    responseTypes.push(responseTypes.at(-1));
    changed();
    get('mock-group-response-types').querySelector('.mock-format-row:last-child select').focus();
  });
  get('mock-add-response').addEventListener('click', () => {
    activeRule().responses.push('');
    changed();
    get('mock-responses').querySelector('.mock-response:last-child textarea').focus();
  });
  for (const [id, step] of [['mock-group-up', -1], ['mock-group-down', 1]]) get(id).addEventListener('click', () => {
    const next = groupIndex + step;
    const [group] = groups.splice(groupIndex, 1);
    groups.splice(next, 0, group);
    groupIndex = next;
    changed();
  });
  get('mock-remove-group').addEventListener('click', () => {
    groups.splice(groupIndex, 1);
    groupIndex = Math.max(0, Math.min(groupIndex, groups.length - 1));
    changed();
  });
  for (const [id, step] of [['mock-up', -1], ['mock-down', 1]]) get(id).addEventListener('click', () => {
    const { rules } = activeGroup();
    const next = ruleIndex + step;
    const [rule] = rules.splice(ruleIndex, 1);
    rules.splice(next, 0, rule);
    ruleIndex = next;
    changed();
  });
  get('mock-remove').addEventListener('click', () => {
    const { rules } = activeGroup();
    rules.splice(ruleIndex, 1);
    ruleIndex = Math.min(ruleIndex, rules.length - 1);
    editing = false;
    changed();
  });
  get('mock-revert').addEventListener('click', () => {
    const fileName = activeTooling()?.name;
    groups = structuredClone(saved.groups);
    enabled.checked = saved.enabled;
    groupIndex = Math.min(groupIndex, Math.max(0, groups.length - 1));
    const fileIndex = activeGroup()?.files?.findIndex(({ name }) => name === fileName) ?? -1;
    ruleIndex = fileIndex < 0 ? -1 : activeGroup().rules.length + fileIndex;
    editing = false;
    changed();
  });
  const fileFeedback = (message, error) => setFeedback(message, error, 'mock-json-feedback');

  function showFormat(next) {
    format = fileFormat.value = next;
    get('mock-file-hint').textContent = format === 'text' ? 'Group 定义匹配方式和响应格式，组内填写 Req 和 Ans。' : '使用 groups 定义分组，组内填写匹配内容和响应值。';
  }

  async function fileAction(action) {
    const controls = [...dialog.querySelectorAll('button, input, select, textarea')];
    controls.forEach((control) => { control.disabled = true; });
    try { await action(); }
    catch (error) { fileFeedback(error.message, true); }
    finally { controls.forEach((control) => { control.disabled = false; }); }
  }

  async function importSource(kind, data, name) {
    const { value, error } = await bridge.importMock(kind, data, name);
    if (error) throw new Error(error);
    return value;
  }

  async function exportSource(kind, json) {
    const { value, error } = await bridge.exportMock(kind, json);
    if (error) throw new Error(error);
    return value;
  }

  get('mock-json').addEventListener('click', () => {
    fileSource.value = '';
    importWarning = undefined;
    fileFeedback();
    showFormat(countFiles() ? 'json' : 'text');
    dialog.showModal();
    fileAction(async () => { fileSource.value = await exportSource(format, source()); });
  });
  fileFormat.addEventListener('change', () => {
    const next = fileFormat.value;
    fileFormat.value = format;
    fileAction(async () => {
      const current = fileSource.value.trim() ? await importSource(format, fileSource.value) : { groups: [] };
      const text = await exportSource(next, JSON.stringify({ groups: current.groups }));
      showFormat(next);
      fileSource.value = text;
      importWarning = current.warning ?? importWarning;
      fileFeedback(importWarning);
    });
  });
  get('mock-pick-file').addEventListener('click', () => fileInput.click());
  fileInput.addEventListener('change', () => {
    const [file] = fileInput.files;
    fileInput.value = '';
    if (!file) return;
    fileAction(async () => {
      const inputFormat = /\.json$/i.test(file.name) ? 'json' : 'text';
      if (file.size > (inputFormat === 'json' ? 16 : 4) * 1024 * 1024) throw new Error('规则文件超过大小限制');
      const { groups: imported, format: next, warning } = await importSource(inputFormat, new Uint8Array(await file.arrayBuffer()), file.name);
      const text = await exportSource(next, JSON.stringify({ groups: imported }));
      showFormat(next);
      fileSource.value = text;
      importWarning = warning;
      fileFeedback(warning ?? `已读取 ${imported.length} 个分组。`);
    });
  });
  fileSource.addEventListener('input', () => { importWarning = undefined; fileFeedback(); });
  get('mock-json-cancel').addEventListener('click', () => dialog.close());
  dialog.addEventListener('cancel', (event) => { if (fileSource.disabled) event.preventDefault(); });
  get('mock-json-apply').addEventListener('click', () => fileAction(async () => {
    const { groups: imported, warning } = await importSource(format, fileSource.value);
    groups = toDraft(imported);
    groupIndex = 0;
    ruleIndex = -1;
    editing = false;
    get('mock-search').value = '';
    changed();
    setFeedback(warning ?? importWarning ?? `已载入 ${groups.length} 个分组、${countRules()} 条规则和 ${countFiles()} 个工装文本到草稿。`);
    dialog.close();
  }));
  get('mock-export').addEventListener('click', () => fileAction(async () => {
    const { value, error } = await bridge.saveMockFile(format, fileSource.value);
    if (error) throw new Error(error);
    if (value) fileFeedback('规则文件已导出。');
  }));
  get('mock-command').addEventListener('input', clearPreview);
  get('mock-encoding').addEventListener('change', clearPreview);
  get('mock-try').addEventListener('click', async () => {
    clearPreview();
    setFeedback();
    const preview = previewSequence;
    try {
      const { value, error } = await bridge.previewMock(source(), get('mock-encoding').value, get('mock-command').value);
      if (preview !== previewSequence) return;
      if (error) throw new Error(error);
      const output = get('mock-result');
      output.textContent = value ? [`命中：${value.name}`, ...value.responses.map(({ text, hex }, index) =>
        `响应 ${index + 1}\nUTF-8: ${text}\nHex:   ${hex}`)].join('\n\n') : '未命中';
      output.hidden = false;
    } catch (error) { if (preview === previewSequence) setFeedback(error.message, true); }
  });
  get('mock-save').addEventListener('click', async () => {
    saving = true;
    render(false);
    try {
      const response = await bridge.saveMock(enabled.checked, source());
      if (response.error) throw new Error(response.error);
      saved = { groups: structuredClone(groups), enabled: enabled.checked };
      editing = false;
      applyState(response.state);
      setFeedback('Mock 规则已保存并应用。');
    } catch (error) { setFeedback(error.message, true); }
    finally { saving = false; render(false); }
  });

  return async function openMock() {
    if (saved) {
      editing = false;
      renderEditMode();
      return;
    }
    if (loading) return;
    loading = true;
    render();
    try {
      const { value, error } = await bridge.mockConfig();
      if (error) throw new Error(error);
      groups = toDraft(value.groups);
      ruleLimit = value.ruleLimit;
      responseLimit = value.responseLimit;
      enabled.checked = value.enabled;
      saved = { groups: structuredClone(groups), enabled: enabled.checked };
      setFeedback(value.warning, Boolean(value.warning));
    } catch (error) { setFeedback(error.message, true); }
    finally { loading = false; render(); }
  };
}
