'use strict';

function installMock({ get, bridge, element, applyState }) {
  const { t, tn, message } = window.i18n;
  const localize = window.i18n.text;
  const catalog = get('mock-rules');
  const enabled = get('mock-enabled');
  const dialog = get('mock-dialog');
  const fileFormat = get('mock-file-format');
  const fileInput = get('mock-file');
  const fileSource = get('mock-source');
  const hint = (matchType) => t(`mock.hint.${matchType}`);
  const formats = { text: 'TEXT', json: 'JSON', hex: 'HEX' };
  let groups = [];
  let saved;
  let runningTooling;
  let groupPath = [0];
  let ruleIndex = -1;
  let editing = false;
  let loading = false;
  let saving = false;
  let previewSequence = 0;
  let ruleLimit;
  let responseLimit;
  let groupDepthLimit;
  let collapsed = new WeakSet();
  let format = 'text';
  let importWarning;
  let fileEdited = false;
  let fileBaseline = '';
  let savedEntries = new WeakMap();
  let silentResponses = new WeakMap();
  const defaultSettingsKey = {};
  let defaultSettings;
  let presets;
  let settingsDrafts = new WeakMap();
  let displayedSettingsKey;
  let displayedSettingsBaseline;
  let savedSettingsFields;
  const projectSettings = installProjectSettings({ get, bridge, onChange: updateSettingsDraft,
    onError: (message) => setFeedback(message, Boolean(message)) });
  const toolingChanges = installMockChangedLines(get('mock-tooling-text'), get('mock-tooling-lines'));

  let lastFeedback = null;
  let lastFileFeedback = null;
  let confirmText = null;
  const localizedError = (key, params) => {
    const error = new Error(t(key, params));
    error.i18n = message(key, params);
    return error;
  };

  function setFeedback(value, error = false, target = 'mock-feedback') {
    const entry = value ? { value, error } : null;
    if (target === 'mock-json-feedback') lastFileFeedback = entry;
    else lastFeedback = entry;
    const output = get(target);
    const outputText = localize(value);
    output.textContent = outputText;
    output.hidden = !outputText;
    output.classList.toggle('error', error);
  }

  const groupAt = (path) => mockGroupAt(groups, path);
  const activeGroup = () => groupAt(groupPath);
  const activeRoot = () => groups[groupPath[0]];
  const siblings = () => groupPath.length === 1 ? groups : groupAt(groupPath.slice(0, -1)).children;
  const activeRule = () => activeGroup()?.rules[ruleIndex];
  const activeTooling = () => activeGroup()?.files?.[ruleIndex - activeGroup().rules.length];
  const isRunningTooling = (root, file) => Boolean(runningTooling &&
    savedEntries.get(root) === saved?.groups[runningTooling.id] && savedEntries.get(file)?.name === runningTooling.file);
  function* walk(nodes) {
    for (const { node } of walkMockGroups(nodes)) yield node;
  }
  const countRules = () => [...walk(groups)].reduce((count, group) => count + group.rules.length, 0);
  const countFiles = () => [...walk(groups)].reduce((count, group) => count + (group.files?.length ?? 0), 0);
  const activePathName = () => groupPath.map((_, index) => groupAt(groupPath.slice(0, index + 1)).name).join(' / ');
  const responseType = (group, index) => group.responseTypes[Math.min(index, group.responseTypes.length - 1)];
  const settingsEdited = () => settingsDrafts.has(defaultSettingsKey) || groups.some((root) => settingsDrafts.has(root));
  const draftDirty = () => Boolean(saved && (enabled.checked !== saved.enabled || defaultSettings !== saved.settings ||
    settingsEdited() || JSON.stringify(groups) !== JSON.stringify(saved.groups)));
  const sameValues = (a = [], b = []) => a.length === b.length && a.every((value, index) => value === b[index]);
  const sameSettings = (a, b) => a === b || JSON.stringify(a) === JSON.stringify(b);

  function bindSavedEntries(originals, imported = false) {
    savedEntries = new WeakMap();
    function bindList(items = [], savedItems = [], visit = () => {}) {
      const available = new Set(savedItems);
      const matches = imported ? items.map((item) => {
        const match = [...available].find(({ name }) => name === item.name);
        available.delete(match);
        return match;
      }) : savedItems;
      items.forEach((item, index) => {
        const atIndex = savedItems[index];
        const match = matches[index] ?? (available.has(atIndex) ? atIndex : undefined);
        if (!match) return;
        available.delete(match);
        savedEntries.set(item, match);
        visit(item, match);
      });
    }
    function bindChildren(group, original) {
      bindList(group.rules, original.rules);
      bindList(group.files, original.files);
      bindList(group.children, original.children, bindChildren);
    }
    bindList(groups, originals, bindChildren);
  }

  function rememberDraft() {
    const snapshot = { groups: structuredClone(groups), enabled: enabled.checked, settings: defaultSettings };
    bindSavedEntries(snapshot.groups);
    silentResponses = new WeakMap();
    return snapshot;
  }

  function markChange(control, modified) {
    control.toggleAttribute('data-mock-modified', Boolean(modified));
    if (modified) control.setAttribute('aria-description', t('mock.unsavedAria'));
    else control.removeAttribute('aria-description');
  }

  function syncProjectSettings(root) {
    if (!defaultSettings) return;
    const key = root ?? defaultSettingsKey;
    if (key === displayedSettingsKey) return;
    displayedSettingsKey = key;
    const persisted = savedEntries.get(root)?.projectSettings ?? saved?.settings ?? defaultSettings;
    const current = root?.projectSettings ?? defaultSettings;
    projectSettings.load(persisted, presets);
    savedSettingsFields = projectSettings.capture().fields;
    if (!sameSettings(persisted, current)) projectSettings.load(current, presets);
    displayedSettingsBaseline = projectSettings.capture().fields;
    const draft = settingsDrafts.get(key);
    if (draft) projectSettings.restore(draft);
  }

  function markProjectChanges() {
    if (!savedSettingsFields) return;
    const fields = projectSettings.capture().fields;
    const modified = new Set(Object.keys(fields).filter((id) => id !== 'protocol-preset' && fields[id] !== savedSettingsFields[id]));
    if (modified.has('protocol-source') && fields['protocol-preset'] !== 'custom') modified.add('protocol-preset');
    for (const id of Object.keys(fields)) markChange(get(id), modified.has(id));
    for (const section of get('project-settings').querySelectorAll('details')) {
      markChange(section.querySelector('summary'), Boolean(section.querySelector('input[data-mock-modified], textarea[data-mock-modified]')));
    }
    markChange(get('project-settings').querySelector('summary'), modified.size > 0);
  }

  function updateSettingsDraft(refresh = true) {
    const draft = projectSettings.capture();
    if (Object.keys(draft.fields).every((id) => id === 'protocol-preset' || draft.fields[id] === displayedSettingsBaseline[id])) {
      settingsDrafts.delete(displayedSettingsKey);
    }
    else settingsDrafts.set(displayedSettingsKey, draft);
    if (refresh) changed(false);
    else markProjectChanges();
  }

  function settingsFor(root) {
    const draft = settingsDrafts.get(root ?? defaultSettingsKey);
    try { return draft ? projectSettings.read(draft) : root?.projectSettings ?? defaultSettings; }
    catch (error) { throw new Error(root ? t('mock.groupError', { name: root.name, message: error.message }) : error.message); }
  }

  function clearSettingsDrafts() {
    settingsDrafts = new WeakMap();
    displayedSettingsKey = undefined;
  }

  window.addEventListener('beforeunload', (event) => {
    if (!draftDirty() && !(dialog.open && fileEdited)) return;
    event.preventDefault();
    event.returnValue = false;
  });

  function toDraft(imported) {
    const draft = structuredClone(imported);
    for (const root of draft) {
      if (root.matchType !== 'json') continue;
      for (const group of walk([root])) for (const rule of group.rules) rule.request = JSON.stringify(rule.request, null, 2);
    }
    return draft;
  }

  function configuration(roots = groups) {
    function jsonRequests(group) {
      return { ...group, children: group.children?.map(jsonRequests), rules: group.rules.map((rule) => {
        try { return { ...rule, request: JSON.parse(rule.request) }; }
        catch { throw new Error(t('mock.ruleJsonError', { group: group.name, rule: rule.name || t('mock.unnamedRule') })); }
      }) };
    }
    return { version: 2, ...settingsFor(), groups: roots.map((root) => {
      const group = root.matchType === 'json' ? jsonRequests(root) : root;
      if (!settingsDrafts.has(root)) return group;
      const settings = settingsFor(root);
      return { ...group, projectSettings: { ...settings, ecu: settings.ecu ?? null } };
    }) };
  }

  function clearPreview() {
    previewSequence++;
    get('mock-result').hidden = true;
  }

  const ruleFields = { name: 'mock-name', request: 'mock-match', when: 'mock-rule-state',
    nextState: 'mock-rule-next-state', delayMs: 'mock-rule-delay', noResponse: 'mock-rule-silent' };
  const ruleDefaults = { delayMs: 0, noResponse: false };
  const ruleValue = (rule, key) => rule?.[key] ?? ruleDefaults[key];
  const ruleChanged = (rule, original) => !original || Object.keys(ruleFields).some((key) => ruleValue(rule, key) !== ruleValue(original, key)) ||
    !sameValues(rule.responses, original.responses);
  const fileChanged = (file, original) => !original || file.name !== original.name || file.text !== original.text || file.type !== original.type;

  function changedEntries() {
    const modified = new WeakSet();
    const sameOrder = (items = [], originals = []) => items.length === originals.length && items.every((item, index) => savedEntries.get(item) === originals[index]);
    function visit(group, root) {
      const original = savedEntries.get(group);
      for (const rule of group.rules) if (ruleChanged(rule, savedEntries.get(rule))) modified.add(rule);
      const previousFile = savedEntries.get(root)?.activeFile;
      for (const file of group.files ?? []) {
        if (fileChanged(file, savedEntries.get(file)) || (file.name === root.activeFile) !== (file.name === previousFile)) modified.add(file);
      }
      for (const child of group.children ?? []) visit(child, root);
      if (!original || group.name !== original.name || group.matchType !== original.matchType || group.activeFile !== original.activeFile ||
          !sameValues(group.responseTypes, original.responseTypes) || !sameSettings(group.projectSettings, original.projectSettings) ||
          (group === root && (settingsDrafts.has(root) || (!root.projectSettings && !sameSettings(defaultSettings, saved.settings)))) ||
          ['rules', 'files', 'children'].some((key) => !sameOrder(group[key], original[key]) || group[key]?.some((item) => modified.has(item)))) {
        modified.add(group);
      }
    }
    if (saved) for (const root of groups) visit(root, root);
    return modified;
  }

  function markEditorChanges(group, root, rule, file) {
    if (!saved) return;
    const originalGroup = savedEntries.get(group);
    const originalRoot = savedEntries.get(root);
    const originalRule = savedEntries.get(rule);
    const originalFile = savedEntries.get(file);
    const groupVisible = group && !rule && !file;
    markChange(enabled, enabled.checked !== saved.enabled);
    markChange(get('mock-group-name'), groupVisible && group.name !== originalGroup?.name);
    markChange(get('mock-match-type'), groupVisible && group === root && root.matchType !== originalRoot?.matchType);
    markChange(get('mock-tooling-current'), root?.activeFile !== originalRoot?.activeFile);
    markChange(get('mock-tooling-status'), file && (file.name === root.activeFile) !== (file.name === originalRoot?.activeFile));
    markChange(get('mock-tooling-text'), file && fileChanged(file, originalFile));
    toolingChanges(file?.text, originalFile?.text);
    for (const [key, id] of Object.entries(ruleFields)) {
      markChange(get(id), rule && ruleValue(rule, key) !== ruleValue(originalRule, key));
    }
    for (const [container, selector, values, original] of [
      ['mock-group-response-types', 'select', groupVisible && group === root ? root.responseTypes : undefined, originalRoot?.responseTypes],
      ['mock-responses', 'textarea', rule?.responses, originalRule?.responses],
    ]) {
      for (const [index, field] of [...get(container).querySelectorAll(selector)].entries()) {
        markChange(field, values?.[index] !== undefined && values[index] !== original?.[index]);
      }
      markChange(get(container), Boolean(values && original && values.length < original.length));
    }
    markProjectChanges();
  }

  function renderList() {
    const query = get('mock-search').value.trim().toLowerCase();
    const matches = (...values) => values.some((value) => value.toLowerCase().includes(query));
    const current = groupPath.join('.');
    const modified = changedEntries();
    function icon(name) {
      const image = element('img', undefined, 'icon');
      image.src = `../node_modules/lucide-static/icons/${name}.svg`;
      image.alt = '';
      return image;
    }
    function entry(path, rulePosition, name, kind, item) {
      const button = element('button', undefined, `catalog-entry ${kind === 'group' ? 'group-entry' : 'rule-entry'}`);
      button.type = 'button';
      button.dataset.group = path.join('.');
      button.dataset.rule = rulePosition;
      button.dataset.mockKind = kind;
      button.draggable = kind !== 'group' && !saving && Boolean(saved);
      button.setAttribute('aria-haspopup', 'menu');
      button.disabled = saving || !saved;
      button.setAttribute('aria-pressed', String(button.dataset.group === current && rulePosition === ruleIndex));
      markChange(button, modified.has(item));
      button.append(element('span', name, 'entry-title'));
      return button;
    }
    function groupEntry(group, path, root, ancestorMatches) {
      const groupMatches = ancestorMatches || matches(group.name) || (group === root && matches(formats[root.matchType]));
      const expanded = Boolean(query) || !collapsed.has(group);
      const hasChildren = group.rules.length || group.files?.length || group.children?.length;
      const list = element('ul', undefined, 'mock-group-rules');
      if (expanded) {
        const children = group.rules.flatMap((rule, rulePosition) => {
          if (!groupMatches && !matches(rule.name, rule.request)) return [];
          const child = element('li');
          child.append(entry(path, rulePosition, rule.name || t('mock.unnamedRule'), 'rule', rule));
          return [child];
        });
        for (const [fileIndex, file] of (group.files ?? []).entries()) {
          if (!groupMatches && !matches(file.name)) continue;
          const child = element('li');
          const button = entry(path, group.rules.length + fileIndex, file.name.split('/').at(-1), 'file', file);
          button.title = file.name;
          if (isRunningTooling(root, file)) button.append(element('span', t('common.active'), 'tag'));
          child.append(button);
          children.push(child);
        }
        list.append(...children, ...(group.children ?? []).flatMap((child, index) => groupEntry(child, [...path, index], root, groupMatches)));
      }
      if (!groupMatches && !list.children.length) return [];
      const name = group.name || t('mock.unnamedGroup');
      const item = element('li', undefined, path.length === 1 ? 'mock-group-entry' : 'mock-child-entry');
      const row = element('div', undefined, 'mock-group-row');
      const toggle = element('button', undefined, 'mock-group-toggle');
      toggle.type = 'button';
      toggle.dataset.toggleGroup = path.join('.');
      toggle.disabled = saving || !saved || Boolean(query) || !hasChildren;
      toggle.title = expanded ? t('mock.collapse', { name }) : t('mock.expand', { name });
      toggle.setAttribute('aria-label', toggle.title);
      toggle.setAttribute('aria-expanded', String(Boolean(hasChildren && expanded)));
      if (hasChildren) toggle.append(icon('chevron-right'));
      const button = entry(path, -1, name, 'group', group);
      button.title = name;
      button.prepend(icon(hasChildren && expanded ? 'folder-open' : 'folder'));
      const count = [...walk([group])].reduce((sum, node) => sum + node.rules.length + (node.files?.length ?? 0), 0);
      button.append(element('span', String(count), 'tag'));
      row.append(toggle, button);
      item.append(row);
      if (list.children.length) item.append(list);
      return [item];
    }
    const items = groups.flatMap((root, index) => groupEntry(root, [index], root, false));
    catalog.replaceChildren(...items);
    const files = countFiles();
    const ruleTotal = countRules();
    get('mock-rule-count').textContent = files
      ? t('mock.ruleCountWithFiles', { rules: tn('unit.rulesShort', ruleTotal), files: tn('unit.filesShort', files) })
      : String(ruleTotal);
    get('mock-empty').hidden = items.length > 0;
    get('mock-empty').textContent = groups.length ? t('mock.emptyFiltered') : t('mock.emptyNone');
  }

  function render(syncFields = true) {
    const group = activeGroup();
    const root = activeRoot();
    const isChild = groupPath.length > 1;
    const rule = activeRule();
    const file = activeTooling();
    const count = countRules();
    const groupLimitReached = [...walk(groups)].length >= ruleLimit;
    const hasTooling = root && [...walk([root])].some((node) => node.files?.length);
    const dirty = draftDirty();
    syncProjectSettings(root);
    renderList();
    get('mock-group-editor').hidden = !group || Boolean(rule || file);
    get('mock-rule-editor').hidden = !rule;
    get('mock-tooling-editor').hidden = !file;
    get('mock-editor-empty').hidden = Boolean(group);
    if (group && !rule && !file && syncFields) {
      get('mock-group-name').value = group.name;
      if (!isChild) {
        get('mock-match-type').value = root.matchType;
        renderResponseTypes(root);
      }
    }
    if (rule && syncFields) {
      get('mock-name').value = rule.name;
      get('mock-match').value = rule.request;
      get('mock-rule-state').value = rule.when ?? '';
      get('mock-rule-next-state').value = rule.nextState ?? '';
      get('mock-rule-delay').value = rule.delayMs ?? 0;
      get('mock-rule-silent').checked = rule.noResponse ?? false;
      renderResponses(root, rule.responses);
    }
    for (const field of get('mock-group-editor').querySelectorAll('[data-mock-root-only]')) field.hidden = isChild;
    get('mock-group-heading').textContent = t(isChild ? 'mock.subgroupSettings' : 'mock.groupSettings');
    const inheritsSettings = Boolean(root && (isChild || rule || file));
    get('project-settings').hidden = !defaultSettings || inheritsSettings;
    get('mock-group-inheritance').hidden = !inheritsSettings;
    get('mock-project-owner').textContent = inheritsSettings ? t('mock.useRootSettings', { name: root.name }) : '';
    const current = get('mock-tooling-current');
    current.hidden = isChild || !root?.activeFile;
    current.textContent = root?.activeFile ? t('mock.groupReplyFile', { file: root.activeFile }) : '';
    if (file) {
      get('mock-tooling-name').textContent = file.name;
      get('mock-tooling-status').textContent = isRunningTooling(root, file) ? t('mock.toolingUsing') :
        root.activeFile === file.name ? t('mock.toolingSelected') : t('mock.toolingAvailable');
      if (syncFields) get('mock-tooling-text').value = file.text;
    } else if (syncFields) get('mock-tooling-text').value = '';
    if (group) get('mock-group-match-hint').textContent = hint(root.matchType);
    if (rule) get('match-hint').textContent = `${activePathName()} · ${hint(root.matchType)}`;
    renderEditMode();
    markEditorChanges(group, root, rule, file);
    markChange(get('mock-save-state'), dirty);
    get('mock-save-state').textContent = dirty ? t('mock.saveDirty') : get('scenario-mode').value === 'sequence' ?
      t('mock.saveSequence') : t('mock.saveDefault');
    for (const control of get('page-mock').querySelectorAll('button:not([data-toggle-group]), input, textarea, select')) control.disabled = saving || !saved;
    get('mock-add-group').disabled ||= groupLimitReached;
    get('mock-add-child').disabled ||= !group || groupLimitReached || groupPath.length >= groupDepthLimit;
    get('mock-add-child').title = groupPath.length >= groupDepthLimit ? t('mock.groupDepthLimit', { count: groupDepthLimit }) : '';
    get('mock-add').disabled ||= count >= ruleLimit;
    get('mock-group-up').disabled ||= !group || groupPath.at(-1) <= 0;
    get('mock-group-down').disabled ||= !group || groupPath.at(-1) >= siblings().length - 1;
    get('mock-match-type').disabled ||= isChild || Boolean(hasTooling);
    for (const select of get('mock-group-response-types').querySelectorAll('select')) select.disabled ||= isChild || Boolean(hasTooling);
    get('mock-use-tooling').disabled ||= !file || root.activeFile === file.name;
    get('mock-add-response-type').disabled ||= !root || isChild || Boolean(hasTooling) || root.responseTypes.length >= responseLimit;
    get('mock-add-response').disabled ||= !rule || rule.responses.length >= responseLimit;
    get('mock-add-response').disabled ||= Boolean(rule?.noResponse);
    get('mock-rule-silent').disabled ||= !editing;
    for (const button of get('page-mock').querySelectorAll('button[data-boundary=true]')) button.disabled = true;
    get('mock-up').disabled ||= !rule || ruleIndex <= 0;
    get('mock-down').disabled ||= !rule || ruleIndex >= group.rules.length - 1;
    get('mock-save').disabled ||= !dirty;
    get('mock-revert').disabled ||= !dirty;
    projectSettings.render(saving || !saved);
  }

  function renderEditMode() {
    const page = get('page-mock');
    for (const field of page.querySelectorAll('#mock-name, #mock-match, #mock-responses textarea, #mock-tooling-text, #mock-rule-state, #mock-rule-next-state, #mock-rule-delay')) {
      field.readOnly = !editing;
    }
    get('mock-rule-silent').disabled = saving || !saved || !editing;
    for (const control of page.querySelectorAll('[data-mock-edit-only]')) control.hidden = !editing;
    for (const id of ['mock-edit-rule', 'mock-edit-tooling']) {
      const button = get(id);
      button.querySelector('span').textContent = editing ? t('mock.backToView') : t('common.edit');
      button.querySelector('img').setAttribute('src', `../node_modules/lucide-static/icons/${editing ? 'eye' : 'pencil'}.svg`);
    }
  }

  function renderResponseTypes(group) {
    get('mock-group-response-types').replaceChildren(...group.responseTypes.map((type, index) => {
      const row = element('div', undefined, 'mock-format-row');
      const label = element('label', index === 0 ? t('mock.responseFormat') : t('mock.responseFormatIndex', { index: index + 1 }), 'field');
      const select = element('select');
      select.append(new Option(t('mock.utf8Text'), 'text'), new Option(t('mock.hexBytes'), 'hex'));
      select.value = type;
      select.addEventListener('change', () => { group.responseTypes[index] = select.value; changed(false); });
      label.append(select);
      row.append(label);
      if (index > 0) {
        const remove = element('button', t('common.remove'));
        remove.type = 'button';
        remove.setAttribute('aria-label', t('mock.removeResponseFormat', { index: index + 1 }));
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
      for (const [labelKey, text, offset] of [['mock.moveResponseUp', '↑', -1], ['mock.moveResponseDown', '↓', 1],
        ['mock.removeResponse', t('common.remove'), 0]]) {
        const button = element('button', text, 'icon-btn');
        button.type = 'button';
        button.title = t(labelKey, { index: index + 1 });
        button.setAttribute('aria-label', button.title);
        const next = index + offset;
        button.dataset.boundary = String(offset ? next < 0 || next >= responses.length : responses.length === 1);
        button.addEventListener('click', () => {
          const [value] = responses.splice(index, 1);
          if (offset) responses.splice(next, 0, value);
          changed();
        });
        actions.append(button);
      }
      heading.append(element('h3', t('mock.responseItemHeading', { index: index + 1, format: formats[responseType(group, index)] })), actions);
      const field = element('label', t('mock.responseContent'), 'field');
      const text = element('textarea');
      text.rows = 3;
      text.maxLength = 524288;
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

  function selectEntry({ path, index }) {
    if (path.join('.') !== groupPath.join('.') || index !== ruleIndex) {
      editing = false;
      clearPreview();
    }
    groupPath = path;
    ruleIndex = index;
    render();
    catalog.querySelector(`[data-group="${groupPath.join('.')}"][data-rule="${ruleIndex}"]`)?.focus();
  }

  function moveEntry(from, to) {
    try {
      const moved = moveMockText(groups, from, to);
      if (!moved) return;
      groupPath = moved.path;
      ruleIndex = moved.index;
      editing = false;
      for (let depth = 1; depth <= groupPath.length; depth++) collapsed.delete(groupAt(groupPath.slice(0, depth)));
      get('mock-search').value = '';
      changed();
      catalog.querySelector(`[data-group="${groupPath.join('.')}"][data-rule="${ruleIndex}"]`)?.focus();
      setFeedback(message('mock.moved', { name: moved.name, path: activePathName() }));
    } catch (error) { setFeedback(error.i18n ?? error.message, true); }
  }

  const moveDialog = get('mock-move-dialog');
  const moveDestination = get('mock-move-destination');
  let pendingMove;
  function openMove(from) {
    const options = [...walkMockGroups(groups)].filter(({ path }) => path.join('.') !== from.path.join('.'));
    moveDestination.replaceChildren(...options.map(({ path }) => new Option(
      path.map((_, index) => groupAt(path.slice(0, index + 1)).name).join(' / '), path.join('.'))));
    if (!options.length) return;
    pendingMove = from;
    moveDialog.returnValue = '';
    moveDialog.showModal();
  }
  moveDialog.addEventListener('close', () => {
    if (moveDialog.returnValue === 'move' && pendingMove) {
      moveEntry(pendingMove, { path: moveDestination.value.split('.').map(Number), index: -1 });
    }
    pendingMove = undefined;
  });

  const canInteract = () => Boolean(saved) && !saving;
  installMockDrag(catalog, canInteract, moveEntry);
  installMockContextMenu(catalog, get('mock-context-menu'), canInteract, (entry) => {
    const run = (id) => () => {
      selectEntry(entry);
      get(id).click();
    };
    if (entry.index < 0) {
      const nodeCount = [...walk(groups)].length;
      return [
        [t('mock.context.addSubgroup'), 'folder-plus', run('mock-add-child'), entry.path.length >= groupDepthLimit || nodeCount >= ruleLimit],
        [t('mock.context.addMockText'), 'file-plus', run('mock-add'), countRules() >= ruleLimit],
        [t('mock.context.importToolingTxt'), 'file-up', run('mock-import-tooling')],
        [t('mock.context.rename'), 'pencil', () => { selectEntry(entry); get('mock-group-name').select(); }],
        [t('mock.context.deleteGroup'), 'trash-2', run('mock-remove-group')],
      ];
    }
    const isFile = entry.index >= groupAt(entry.path).rules.length;
    return [
      [t('mock.context.edit'), 'pencil', () => { selectEntry(entry); if (!editing) get(isFile ? 'mock-edit-tooling' : 'mock-edit-rule').click(); }],
      [t('mock.context.moveTo'), 'folder-input', () => { selectEntry(entry); openMove(entry); }, ![...walkMockGroups(groups)].some(({ path }) => path.join('.') !== entry.path.join('.'))],
      [t('mock.context.deleteText'), 'trash-2', run(isFile ? 'mock-remove-tooling' : 'mock-remove')],
    ];
  });

  catalog.addEventListener('click', (event) => {
    const toggle = event.target.closest('button[data-toggle-group]');
    if (toggle) {
      const key = toggle.dataset.toggleGroup;
      const group = groupAt(key.split('.').map(Number));
      if (collapsed.has(group)) collapsed.delete(group);
      else collapsed.add(group);
      renderList();
      catalog.querySelector(`[data-toggle-group="${key}"]`)?.focus();
      return;
    }
    const button = event.target.closest('button[data-group]');
    if (button) selectEntry(parseMockEntry(button));
  });
  get('mock-search').addEventListener('input', renderList);
  for (const [id, field] of [['mock-edit-rule', 'mock-name'], ['mock-edit-tooling', 'mock-tooling-text']]) {
    get(id).addEventListener('click', () => {
      editing = !editing;
      renderEditMode();
      get('mock-rule-silent').disabled = !editing || saving;
      if (editing) get(field).focus();
    });
  }
  for (const [id, target, key] of [['mock-group-name', activeGroup, 'name'], ['mock-match-type', activeRoot, 'matchType'],
    ['mock-name', activeRule, 'name'], ['mock-match', activeRule, 'request']]) {
    get(id).addEventListener('input', (event) => {
      target()[key] = event.target.value;
      changed(false);
    });
  }
  get('mock-tooling-text').addEventListener('input', (event) => {
    const file = activeTooling();
    const original = savedEntries.get(file)?.text;
    const value = event.target.value;
    file.text = original !== undefined && mockTextValue(original) === value ? original : value;
    changed(false);
  });
  enabled.addEventListener('change', () => changed(false));
  for (const [id, key] of [['mock-rule-state', 'when'], ['mock-rule-next-state', 'nextState'], ['mock-rule-delay', 'delayMs']]) {
    get(id).addEventListener('input', () => {
      const rule = activeRule();
      const value = get(id).value;
      const original = savedEntries.get(rule)?.[key];
      if (value === '' || key === 'delayMs' && Number(value) === 0 && original === undefined) delete rule[key];
      else rule[key] = key === 'delayMs' ? Number(value) : value;
      changed(false);
    });
  }
  get('mock-rule-silent').addEventListener('change', () => {
    const rule = activeRule();
    if (get('mock-rule-silent').checked) {
      silentResponses.set(rule, rule.responses);
      rule.noResponse = true;
      rule.responses = [];
    } else {
      const original = savedEntries.get(rule);
      if (original?.noResponse === false) rule.noResponse = false;
      else delete rule.noResponse;
      rule.responses = silentResponses.get(rule) ?? [''];
      silentResponses.delete(rule);
    }
    changed();
  });
  get('mock-add-group').addEventListener('click', () => {
    const root = { name: t('mock.newGroupName'), matchType: 'text', responseTypes: ['text'], rules: [] };
    const draft = settingsDrafts.get(defaultSettingsKey);
    if (!groups.length && draft) {
      settingsDrafts.set(root, draft);
      settingsDrafts.delete(defaultSettingsKey);
    }
    groups.push(root);
    groupPath = [groups.length - 1];
    ruleIndex = -1;
    editing = false;
    get('mock-search').value = '';
    changed();
    get('mock-group-name').select();
  });
  get('mock-add-child').addEventListener('click', () => {
    const group = activeGroup();
    group.children ??= [];
    group.children.push({ name: t('mock.newSubgroupName'), rules: [] });
    collapsed.delete(group);
    groupPath = [...groupPath, group.children.length - 1];
    ruleIndex = -1;
    editing = false;
    get('mock-search').value = '';
    changed();
    get('mock-group-name').select();
  });
  async function importFiles(input, directory) {
    const selected = [...input.files];
    input.value = '';
    if (!selected.length) return;
    const files = directory ? selected.filter(({ name }) => /\.txt$/i.test(name)) : selected;
    saving = true;
    clearPreview();
    setFeedback(message('mock.readingTooling'));
    render(false);
    try {
      if (!files.length) throw localizedError('mock.noTxtFiles');
      if (files.length > 32) throw localizedError('mock.tooManyFiles');
      if (files.reduce((total, file) => total + file.size, 0) > 4 * 1024 * 1024) throw localizedError('mock.filesTooLarge');
      const inputs = await Promise.all(files.map(async (file) => ({
        name: directory ? file.webkitRelativePath.split('/').slice(1).join('/') || file.name : file.name,
        data: new Uint8Array(await file.arrayBuffer()),
      })));
      const { value, error } = await bridge.importToolingGroup(activeRoot(), inputs, groupPath.slice(1));
      if (error) throw new Error(error);
      const root = activeRoot();
      const destination = groupPath.slice(1).reduce((node, index) => node.children[index], value.group);
      const group = activeGroup();
      const existing = new Map((group.files ?? []).map((file) => [file.name, file]));
      group.files = destination.files?.map((file) => existing.get(file.name) ?? file);
      root.matchType = value.group.matchType;
      root.responseTypes = value.group.responseTypes;
      if (value.group.activeFile !== undefined) root.activeFile = value.group.activeFile;
      collapsed.delete(activeGroup());
      get('mock-search').value = '';
      setFeedback(value.added ? message('mock.toolingAdded', { count: value.added }) : message('mock.toolingExisting'));
    } catch (error) { setFeedback(error.i18n ?? error.message, true); }
    finally { saving = false; render(); }
  }
  for (const [button, field, directory] of [['mock-import-tooling', 'mock-tooling-files', false],
    ['mock-import-directory', 'mock-tooling-directory', true]]) {
    const input = get(field);
    get(button).addEventListener('click', () => input.click());
    input.addEventListener('change', () => importFiles(input, directory));
  }
  for (const id of ['mock-edit-group', 'mock-tooling-group']) get(id).addEventListener('click', () => {
    ruleIndex = -1;
    editing = false;
    render();
    get('mock-group-name').focus();
  });
  get('mock-root-settings').addEventListener('click', () => {
    selectEntry({ path: [groupPath[0]], index: -1 });
    get('project-settings').open = true;
    get('project-settings').querySelector('summary').focus();
  });
  get('mock-use-tooling').addEventListener('click', () => {
    activeRoot().activeFile = activeTooling().name;
    changed(false);
  });
  get('mock-add').addEventListener('click', () => {
    const group = activeGroup();
    group.rules.push({ name: '', request: activeRoot().matchType === 'json' ? '{}' : '', responses: [''] });
    collapsed.delete(group);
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
    const peers = siblings();
    const index = groupPath.at(-1);
    const next = index + step;
    const [group] = peers.splice(index, 1);
    peers.splice(next, 0, group);
    groupPath[groupPath.length - 1] = next;
    changed();
  });
  function updateActiveFile(root) {
    const files = [...walk([root])].flatMap((node) => node.files ?? []);
    if (!files.length) delete root.activeFile;
    else if (!files.some(({ name }) => name === root.activeFile)) root.activeFile = files[0].name;
  }

  const removeDialog = get('mock-remove-dialog');
  let pendingAction;
  function applyConfirmText() {
    if (!confirmText) return;
    get('mock-remove-heading').textContent = localize(confirmText.heading);
    get('mock-remove-summary').textContent = localize(confirmText.summary);
    get('mock-confirm-action').textContent = localize(confirmText.label);
  }
  function confirmDraftAction(heading, summary, label, action) {
    confirmText = { heading, summary, label };
    applyConfirmText();
    pendingAction = action;
    removeDialog.returnValue = '';
    removeDialog.showModal();
  }
  removeDialog.addEventListener('close', () => {
    const action = pendingAction;
    pendingAction = undefined;
    if (removeDialog.returnValue === 'confirm') action?.();
  });
  function confirmRemoval(heading, summary, remove) {
    confirmDraftAction(heading, summary, message('common.delete'), () => {
      remove();
      editing = false;
      changed();
    });
  }
  get('mock-remove-group').addEventListener('click', () => {
    confirmRemoval(message('mock.confirm.deleteGroupHeading'),
      message('mock.confirm.deleteGroupDetail', { path: activePathName() }), () => {
      const index = groupPath.at(-1);
      siblings().splice(index, 1);
      if (groupPath.length > 1) {
        groupPath.pop();
        if (!activeGroup().children.length) delete activeGroup().children;
        updateActiveFile(activeRoot());
      } else groupPath = [Math.max(0, Math.min(index, groups.length - 1))];
      ruleIndex = -1;
    });
  });
  get('mock-remove-tooling').addEventListener('click', () => {
    const group = activeGroup();
    const file = activeTooling();
    confirmRemoval(message('mock.confirm.deleteTextHeading'),
      message('mock.confirm.deleteTextDetail', { path: activePathName(), name: file.name }), () => {
      group.files = group.files.filter((item) => item !== file);
      if (!group.files.length) delete group.files;
      updateActiveFile(activeRoot());
      ruleIndex = -1;
    });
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
    const name = activeRule().name || t('mock.unnamedRule');
    confirmRemoval(message('mock.confirm.deleteTextHeading'),
      message('mock.confirm.deleteTextDetail', { path: activePathName(), name }), () => {
      rules.splice(ruleIndex, 1);
      ruleIndex = Math.min(ruleIndex, rules.length - 1);
    });
  });
  function revertDraft() {
    const fileName = activeTooling()?.name;
    groups = structuredClone(saved.groups);
    bindSavedEntries(saved.groups);
    enabled.checked = saved.enabled;
    groupPath[0] = Math.min(groupPath[0], Math.max(0, groups.length - 1));
    while (groupPath.length > 1 && !activeGroup()) groupPath.pop();
    const fileIndex = activeGroup()?.files?.findIndex(({ name }) => name === fileName) ?? -1;
    ruleIndex = fileIndex < 0 ? -1 : activeGroup().rules.length + fileIndex;
    editing = false;
    defaultSettings = saved.settings;
    clearSettingsDrafts();
    changed();
  }
  get('mock-revert').addEventListener('click', () => {
    confirmDraftAction(message('mock.confirm.revertHeading'), message('mock.confirm.revertDetail'), message('mock.revert'), revertDraft);
  });
  const fileFeedback = (value, error) => setFeedback(value, error, 'mock-json-feedback');

  function loadFileSource(text) {
    fileSource.value = text;
    fileBaseline = fileSource.value;
    fileEdited = false;
    markChange(fileSource, false);
  }

  function showFormat(next) {
    format = fileFormat.value = next;
    get('mock-file-hint').textContent = t(format === 'text' ? 'mock.fileHint.text' : 'mock.fileHint.json');
  }

  async function fileAction(action) {
    const controls = [...dialog.querySelectorAll('button, input, select, textarea')];
    controls.forEach((control) => { control.disabled = true; });
    try { await action(); }
    catch (error) { fileFeedback(error.i18n ?? error.message, true); }
    finally { controls.forEach((control) => { control.disabled = false; }); }
  }

  async function importSource(kind, data, name) {
    const context = kind === 'text' ? textImportContext() : {};
    const { value, error } = await bridge.importMock(kind, data, name, context);
    if (error) throw new Error(error);
    return kind === 'text' ? { ...value, importedDefaults: context } : value;
  }

  function textImportContext() {
    const { ecu, ...settings } = settingsFor(activeRoot());
    return { version: 2, ...settings, ...(ecu ? { ecu } : {}) };
  }

  async function exportSource(kind, json) {
    const { value, error } = await bridge.exportMock(kind, json, { bodyOnly: kind === 'text' });
    if (error) throw new Error(error);
    return value;
  }

  get('mock-json').addEventListener('click', () => {
    loadFileSource('');
    importWarning = undefined;
    fileFeedback();
    showFormat('json');
    dialog.showModal();
    fileAction(async () => { loadFileSource(await exportSource(format, JSON.stringify(configuration()))); });
  });
  fileFormat.addEventListener('change', () => {
    const next = fileFormat.value;
    fileFormat.value = format;
    fileAction(async () => {
      const current = fileSource.value.trim() ? await importSource(format, fileSource.value) : { groups: [] };
      const text = await exportSource(next, current.source ?? JSON.stringify({ groups: current.groups }));
      showFormat(next);
      if (fileEdited) fileSource.value = text;
      else loadFileSource(text);
      importWarning = current.warning ?? importWarning;
      fileFeedback(importWarning);
    });
  });
  get('mock-pick-file').addEventListener('click', () => fileInput.click());
  fileInput.addEventListener('change', () => {
    const [file] = fileInput.files;
    fileInput.value = '';
    if (!file) return;
    const load = () => fileAction(async () => {
      const inputFormat = /\.json$/i.test(file.name) ? 'json' : 'text';
      if (file.size > (inputFormat === 'json' ? 16 : 4) * 1024 * 1024) throw localizedError('mock.fileTooLarge');
      const importedConfig = await importSource(inputFormat, new Uint8Array(await file.arrayBuffer()), file.name);
      const { groups: imported, format: next, warning } = importedConfig;
      const text = await exportSource(next, importedConfig.source);
      showFormat(next);
      loadFileSource(text);
      importWarning = warning;
      fileFeedback(warning ?? message('mock.fileLoadedGroups', { count: imported.length }));
    });
    if (fileEdited) {
      confirmDraftAction(message('mock.confirm.openNewHeading'), message('mock.confirm.openNewDetail'), message('mock.openFile'), load);
    } else load();
  });
  fileSource.addEventListener('input', () => {
    importWarning = undefined;
    fileEdited = fileSource.value !== fileBaseline;
    markChange(fileSource, fileEdited);
    fileFeedback();
  });
  function closeRuleFile() {
    if (fileSource.disabled) return;
    if (fileEdited) {
      confirmDraftAction(message('mock.confirm.closeHeading'), message('mock.confirm.closeDetail'), message('mock.confirm.discardAction'), () => dialog.close());
    } else dialog.close();
  }
  get('mock-json-cancel').addEventListener('click', closeRuleFile);
  dialog.addEventListener('cancel', (event) => { event.preventDefault(); closeRuleFile(); });
  get('mock-json-apply').addEventListener('click', () => fileAction(async () => {
    const { groups: imported, warning, settings, defaults, importedDefaults } = await importSource(format, fileSource.value);
    const draft = toDraft(imported);
    const nextDefaults = importedDefaults ?? (Object.keys(settings ?? {}).length ? defaults : defaultSettings);
    const replacesSettings = JSON.stringify(nextDefaults) !== JSON.stringify(defaultSettings);
    const apply = () => {
      groups = draft;
      bindSavedEntries(saved.groups, true);
      groupPath = [0];
      collapsed = new WeakSet();
      ruleIndex = -1;
      editing = false;
      if (replacesSettings) defaultSettings = nextDefaults;
      clearSettingsDrafts();
      get('mock-search').value = '';
      changed();
      setFeedback(warning ?? importWarning ?? message('mock.loadedDraft', {
        groups: tn('unit.groups', groups.length), rules: tn('unit.rules', countRules()), files: tn('unit.files', countFiles()) }));
      dialog.close();
    };
    if ((groups.length || draftDirty()) && (JSON.stringify(draft) !== JSON.stringify(groups) || replacesSettings || settingsEdited())) {
      const summary = draftDirty() ? message('mock.confirm.replaceDirtyDetail') : message('mock.confirm.replaceCleanDetail');
      confirmDraftAction(message('mock.confirm.replaceHeading'), summary, message('mock.confirm.replaceAction'), apply);
    } else apply();
  }));
  get('mock-export').addEventListener('click', () => fileAction(async () => {
    const { value, error } = await bridge.saveMockFile(format, fileSource.value, format === 'text' ? textImportContext() : {});
    if (error) throw new Error(error);
    if (value) fileFeedback(message('mock.exported'));
  }));
  get('mock-command').addEventListener('input', clearPreview);
  get('mock-encoding').addEventListener('change', clearPreview);
  let lastPreviewValue;
  function previewText(value) {
    if (!value) return t('mock.previewNoMatch');
    return [t('mock.previewMatched', { name: value.name, state: value.state }),
      `${t('mock.previewRequest')}\n${packetPreview(value.request)}`,
      ...value.responses.map(({ hex, packet }, index) => {
        const payload = payloadViews(packet.body);
        return [t('mock.previewResponseBody', { index: index + 1 }),
          ...(payload?.readable && payload.text ? [`UTF-8: ${payload.text}`] : []),
          `Hex: ${hex || t('common.emptyShort')}`, packetPreview(packet)].join('\n');
      }),
      ...(value.responses.length ? [] : [t('mock.previewNoResponse')])].join('\n\n');
  }
  get('mock-try').addEventListener('click', async () => {
    clearPreview();
    setFeedback();
    const preview = previewSequence;
    try {
      const root = activeRoot();
      const source = JSON.stringify(configuration(root ? [root] : []));
      const { value, error } = await bridge.previewMock(source, get('mock-encoding').value, get('mock-command').value, root ? '0' : '');
      if (preview !== previewSequence) return;
      if (error) throw new Error(error);
      const output = get('mock-result');
      lastPreviewValue = value ?? null;
      output.textContent = previewText(value);
      output.hidden = false;
    } catch (error) { if (preview === previewSequence) setFeedback(error.i18n ?? error.message, true); }
  });
  get('mock-save').addEventListener('click', async () => {
    saving = true;
    render(false);
    try {
      const config = configuration();
      const response = await bridge.saveMock(enabled.checked, JSON.stringify(config));
      if (response.error) throw new Error(response.error);
      defaultSettings = settingsFor();
      for (const [index, root] of groups.entries()) {
        if (settingsDrafts.has(root)) root.projectSettings = config.groups[index].projectSettings;
      }
      clearSettingsDrafts();
      saved = rememberDraft();
      editing = false;
      applyState(response.state);
      setFeedback(message('mock.saved'));
    } catch (error) { setFeedback(error.i18n ?? error.message, true); }
    finally { saving = false; render(false); }
  });

  async function openMock() {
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
      groupDepthLimit = value.groupDepthLimit;
      enabled.checked = value.enabled;
      const { project, protocol, scenario, ecu } = value;
      defaultSettings = { project, protocol, scenario, ecu };
      presets = value.presets;
      saved = rememberDraft();
      setFeedback(value.warning, Boolean(value.warning));
    } catch (error) { setFeedback(error.message, true); }
    finally { loading = false; render(); }
  }

  function updateActiveTooling(next) {
    if (next?.id === runningTooling?.id && next?.file === runningTooling?.file) return;
    runningTooling = next;
    if (saved) render(false);
  }

  function relocalize() {
    if (removeDialog.open) applyConfirmText();
    if (dialog.open) showFormat(format);
    if (saved || groups.length) render();
    if (lastFeedback) setFeedback(lastFeedback.value, lastFeedback.error);
    if (lastFileFeedback) setFeedback(lastFileFeedback.value, lastFileFeedback.error, 'mock-json-feedback');
    for (const control of document.querySelectorAll('[data-mock-modified]')) control.setAttribute('aria-description', t('mock.unsavedAria'));
    if (lastPreviewValue !== undefined) get('mock-result').textContent = previewText(lastPreviewValue);
  }

  return { openMock, updateActiveTooling, relocalize };
}
