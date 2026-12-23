'use strict';

function installDevices({ get, bridge, element, applyState, getState }) {
  const { t, tn, message: msg } = window.i18n;
  const localize = window.i18n.text;
  const jsonField = get('device-profile-json');
  const nameField = get('device-name');
  const descriptionField = get('device-description');
  const addressField = get('device-address');
  const categoryField = get('device-category');
  const identityFields = [nameField, descriptionField, addressField, categoryField];
  const feedback = get('device-feedback');
  const jsonError = get('device-json-error');
  const editor = get('device-editor');
  const empty = get('device-empty');
  const heading = get('device-heading');
  const kind = get('device-kind');
  const saveState = get('device-save-state');
  const idLabel = get('device-id-label');
  const gattSummary = get('device-gatt-summary');
  const gattCount = get('device-gatt-count');
  const behaviorSummary = get('device-behavior-summary');
  const builtinList = get('device-builtin-list');
  const customList = get('device-custom-list');
  const builtinCount = get('device-builtin-count');
  const customCount = get('device-custom-count');
  const listEmpty = get('device-list-empty');
  const saveButton = get('device-save');
  const deleteButton = get('device-delete');
  const copyButton = get('device-copy');
  const validateButton = get('device-validate');
  const importButton = get('device-import');
  const exportButton = get('device-export');
  const importFile = get('device-import-file');
  const importPackButton = get('device-import-pack');
  const importPackFile = get('device-import-pack-file');
  const importCaptureButton = get('device-import-capture');
  const importCaptureFile = get('device-import-capture-file');
  const insertStreamButton = get('device-insert-stream');
  const insertRuleButton = get('device-insert-rule');
  const removeTemplateButton = get('device-remove-template');

  let devices = [];
  let selectedId = null;
  let editorOpen = false;
  let draftText = '';
  let baselineText = null;
  let parsed = null;
  let parseError = null;
  let readonly = false;
  let busy = false;
  let loading = false;
  let importingPack = false;
  let importingCapture = false;
  let insertedTemplates = [];

  const isPlainObject = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
  const parsedProfile = () => (isPlainObject(parsed) ? parsed : null);
  const currentRecord = () => devices.find((device) => device.id === selectedId) ?? null;
  const isPackRecord = (record) => Boolean(record) && (record.source === 'pack' || record.external === true);
  const isReadonlyRecord = (record) => Boolean(record) && (record.builtin === true || isPackRecord(record));
  const isDirty = () => editorOpen && (baselineText === null || draftText !== baselineText);
  const shortUuid = (uuid) => (typeof uuid === 'string'
    ? uuid.replace(/^0000([\da-f]{4})-0000-1000-8000-00805f9b34fb$/i, '$1').toUpperCase()
    : '');

  window.addEventListener('beforeunload', (event) => {
    if (!isDirty()) return;
    event.preventDefault();
    event.returnValue = false;
  });

  let feedbackEntry = null;
  let jsonErrorEntry = null;
  const localizedError = (key, params) => {
    const error = new Error(t(key, params));
    error.i18n = msg(key, params);
    return error;
  };

  function setFeedback(value, error = false) {
    feedbackEntry = value ? { value, error } : null;
    const output = localize(value);
    feedback.textContent = output;
    feedback.hidden = !output;
    feedback.classList.toggle('error', Boolean(error));
  }

  function setJsonError(value) {
    jsonErrorEntry = value || null;
    const output = localize(value);
    jsonError.textContent = output;
    jsonError.hidden = !output;
  }

  function propertiesOf(characteristic) {
    const names = [];
    const list = Array.isArray(characteristic?.properties) ? characteristic.properties : [];
    for (const property of list) {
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
    return [...new Set(names)];
  }

  function renderGatt(source) {
    const services = Array.isArray(source?.gatt?.services) ? source.gatt.services
      : Array.isArray(source?.services) ? source.services : [];
    const total = services.reduce((count, service) => count + (Array.isArray(service?.characteristics) ? service.characteristics.length : 0), 0);
    gattCount.textContent = t('devices.gattCount', { services: tn('unit.services', services.length), characteristics: tn('unit.characteristics', total) });
    gattSummary.replaceChildren();
    if (!services.length) gattSummary.append(element('p', t('devices.noGattServices'), 'muted'));
    services.forEach((service, index) => {
      const block = element('div', undefined, 'device-service');
      const head = element('div', undefined, 'device-service-head');
      const uuid = element('code', shortUuid(service?.uuid) || t('devices.missingUuid'), 'mono');
      uuid.title = service?.uuid ?? '';
      head.append(uuid, element('span', t('devices.serviceSummary', { index: index + 1,
        characteristics: tn('unit.characteristics', (service?.characteristics ?? []).length) }), 'muted'));
      block.append(head);
      const list = element('ul', undefined, 'device-characteristics');
      for (const characteristic of service?.characteristics ?? []) {
        const item = element('li');
        const code = element('code', shortUuid(characteristic?.uuid) || t('devices.missingUuid'), 'mono');
        code.title = characteristic?.uuid ?? '';
        item.append(code);
        const props = propertiesOf(characteristic);
        if (!props.length) item.append(element('span', t('devices.noProperties'), 'property none'));
        for (const property of props) item.append(element('span', property, 'property'));
        list.append(item);
      }
      block.append(list);
      gattSummary.append(block);
    });
    const behavior = source?.behavior;
    const streamList = Array.isArray(behavior?.streams) ? behavior.streams : [];
    const ruleList = Array.isArray(behavior?.rules) ? behavior.rules : [];
    const stateCount = isPlainObject(source?.state) ? Object.keys(source.state).length : 0;
    const streamNames = streamList.map((stream, index) => {
      if (typeof stream?.id === 'string' && stream.id.trim()) return stream.id.trim();
      if (typeof stream?.name === 'string' && stream.name.trim()) return stream.name.trim();
      return `stream[${index + 1}]`;
    });
    const ruleNames = ruleList.map((rule, index) =>
      (typeof rule?.name === 'string' && rule.name.trim() ? rule.name.trim() : t('devices.defaultRuleName', { index: index + 1 })));
    behaviorSummary.textContent = t('devices.behaviorSummary', {
      streams: tn('unit.streams', streamList.length), rules: tn('unit.rules', ruleList.length), states: tn('unit.states', stateCount),
      streamNames: streamNames.join(t('common.listJoin')) || t('common.none'),
      ruleNames: ruleNames.join(t('common.listJoin')) || t('common.none'),
    });
  }

  function renderList() {
    const activeId = getState()?.activeDevice?.id ?? null;
    const fill = (list, entries) => {
      list.replaceChildren(...entries.map((device) => {
        const li = element('li');
        const button = element('button', undefined, 'catalog-entry device-entry');
        button.type = 'button';
        button.dataset.deviceId = device.id;
        const source = isPackRecord(device) ? 'pack' : device.builtin ? 'builtin' : 'custom';
        button.dataset.source = source;
        button.setAttribute('aria-pressed', String(device.id === selectedId));
        button.append(element('span', device.name ?? device.id, 'entry-title'));
        if (device.id === activeId) button.append(element('span', t('devices.runningTag'), 'tag device-running'));
        if (source === 'pack') {
          const hookNames = Array.isArray(device.hookNames) ? device.hookNames : [];
          const hookCount = Number.isInteger(device.hookCount) ? device.hookCount : hookNames.length;
          button.append(element('span', 'Pack', 'tag device-pack'));
          if (hookCount > 0) button.append(element('span', `hooks ${hookCount}`, 'tag device-hooks'));
          button.title = `${device.name ?? device.id}${device.address ? ` · ${device.address}` : ''}${t('devices.externalPackReadonly')}` +
            (hookCount > 0 ? t('devices.hooksPrefix', { hooks: hookNames.join(t('common.listJoin')) || tn('unit.hooks', hookCount) }) : t('devices.noHooks')) +
            t('devices.sessionOnly');
        } else {
          button.append(element('span', device.builtin ? t('devices.builtinTag') : t('devices.customTag'), 'tag'));
          button.title = `${device.name ?? device.id}${device.address ? ` · ${device.address}` : ''}`;
        }
        li.append(button);
        return li;
      }));
    };
    const builtin = devices.filter((device) => device.builtin || isPackRecord(device));
    const custom = devices.filter((device) => !device.builtin && !isPackRecord(device));
    fill(builtinList, builtin);
    fill(customList, custom);
    builtinCount.textContent = String(builtin.length);
    customCount.textContent = String(custom.length);
    listEmpty.hidden = custom.length > 0;
  }

  function fillIdentity(profile) {
    nameField.value = typeof profile?.name === 'string' ? profile.name : '';
    descriptionField.value = typeof profile?.description === 'string' ? profile.description : '';
    addressField.value = typeof profile?.peripheral?.address === 'string' ? profile.peripheral.address : '';
    categoryField.value = typeof profile?.category === 'string' ? profile.category : '';
  }

  function updateChrome() {
    const record = currentRecord();
    const activeId = getState()?.activeDevice?.id ?? null;
    const profile = parsedProfile() ?? record?.profile ?? null;
    const displayName = profile && typeof profile.name === 'string' && profile.name.trim() ? profile.name : record?.name;
    heading.textContent = editorOpen ? displayName || t('devices.newTemplateHeading') : t('devices.editorHeading');
    kind.hidden = !editorOpen;
    const packRecord = isPackRecord(record);
    kind.textContent = !editorOpen ? '' : readonly ? (packRecord ? t('devices.kind.externalPack') : t('devices.kind.builtin')) : record ? t('devices.kind.custom') : t('devices.kind.unsaved');
    idLabel.textContent = editorOpen && typeof profile?.id === 'string' ? profile.id : '';
    const runningHere = Boolean(record) && activeId === record.id;
    const locked = busy || loading || importingPack || importingCapture;
    const dirtyNow = isDirty();
    saveButton.disabled = !editorOpen || readonly || locked || !dirtyNow || runningHere;
    deleteButton.disabled = !record || readonly || locked || runningHere;
    copyButton.disabled = !editorOpen || locked;
    validateButton.disabled = !editorOpen || locked;
    importButton.disabled = locked;
    importPackButton.disabled = locked;
    importCaptureButton.disabled = locked;
    exportButton.disabled = !editorOpen || locked;
    const canInsert = editorOpen && !readonly && !locked;
    insertStreamButton.disabled = !canInsert;
    insertRuleButton.disabled = !canInsert;
    removeTemplateButton.disabled = !canInsert || !findInsertedTemplate();
    let message;
    if (!editorOpen) message = t('devices.state.select');
    else if (readonly) message = packRecord ? t('devices.state.packReadonly') : t('devices.state.builtinReadonly');
    else if (runningHere) message = t('devices.state.running');
    else if (dirtyNow) message = t('devices.state.dirty');
    else message = t('devices.state.saved');
    saveState.textContent = message;
    saveButton.title = runningHere ? t('devices.state.runningTitle') : '';
  }

  function renderEditor() {
    editor.hidden = !editorOpen;
    empty.hidden = editorOpen;
    if (!editorOpen) {
      heading.textContent = t('devices.editorHeading');
      kind.hidden = true;
      idLabel.textContent = '';
      return;
    }
    const record = currentRecord();
    const profile = parsedProfile() ?? record?.profile ?? null;
    jsonField.value = draftText;
    jsonField.readOnly = readonly;
    for (const field of identityFields) {
      field.readOnly = readonly;
      field.disabled = !parsedProfile();
    }
    fillIdentity(profile);
    renderGatt(profile);
  }

  function renderAll() {
    renderList();
    renderEditor();
    updateChrome();
  }

  function selectRecord(record) {
    selectedId = record.id;
    editorOpen = true;
    readonly = isReadonlyRecord(record);
    draftText = JSON.stringify(record.profile ?? record, null, 2);
    baselineText = draftText;
    parsed = JSON.parse(draftText);
    parseError = null;
    insertedTemplates = [];
    setJsonError('');
    setFeedback('');
  }

  function loadDraft(profile) {
    selectedId = null;
    editorOpen = true;
    readonly = false;
    draftText = JSON.stringify(profile, null, 2);
    baselineText = null;
    parsed = profile;
    parseError = null;
    insertedTemplates = [];
    setJsonError('');
  }

  function validateProfile(profile) {
    if (!isPlainObject(profile)) return msg('devices.validation.notObject');
    if (profile.schemaVersion !== 3) return msg('devices.validation.schemaVersion');
    if (typeof profile.id !== 'string' || !/^[a-z0-9][a-z0-9._-]{0,63}$/.test(profile.id)) return msg('devices.validation.id');
    if (typeof profile.name !== 'string' || !profile.name.trim()) return msg('devices.validation.nameRequired');
    if (profile.name.length > 64) return msg('devices.validation.nameLength');
    if (profile.description !== undefined && (typeof profile.description !== 'string' || profile.description.length > 256)) return msg('devices.validation.description');
    if (profile.category !== undefined && (typeof profile.category !== 'string' || profile.category.length > 32)) return msg('devices.validation.category');
    if (!isPlainObject(profile.peripheral)) return msg('devices.validation.peripheral');
    if (typeof profile.peripheral.address !== 'string' || !/^(?:[\dA-F]{2}:){5}[\dA-F]{2}$/.test(profile.peripheral.address.trim().toUpperCase())) return msg('devices.validation.address');
    if (!isPlainObject(profile.gatt) || !Array.isArray(profile.gatt.services)) return msg('devices.validation.gatt');
    for (const [index, service] of profile.gatt.services.entries()) {
      if (!isPlainObject(service) || typeof service.uuid !== 'string' || !service.uuid) return msg('devices.validation.serviceUuid', { index });
      if (!Array.isArray(service.characteristics)) return msg('devices.validation.characteristicsArray', { index });
      for (const [charIndex, characteristic] of service.characteristics.entries()) {
        if (!isPlainObject(characteristic) || typeof characteristic.uuid !== 'string' || !characteristic.uuid) return msg('devices.validation.characteristicUuid', { index, charIndex });
        if (!Array.isArray(characteristic.properties) || !characteristic.properties.length) return msg('devices.validation.properties', { index, charIndex });
      }
    }
    if (profile.state !== undefined && !isPlainObject(profile.state)) return msg('devices.validation.state');
    return null;
  }

  function refreshFromText() {
    try {
      parsed = JSON.parse(draftText);
      parseError = null;
    } catch (error) {
      parsed = null;
      parseError = msg('devices.profileJsonInvalid', { message: error.message });
    }
    setJsonError(parseError ?? '');
    if (isPlainObject(parsed)) fillIdentity(parsed);
    renderGatt(isPlainObject(parsed) ? parsed : currentRecord()?.profile ?? null);
    updateChrome();
    if (parseError) setFeedback(parseError, true);
    else if (feedbackEntry?.error && feedbackEntry.value?.key === 'devices.profileJsonInvalid') setFeedback('');
  }

  function behaviorTargets(profile) {
    const entries = [];
    for (const service of Array.isArray(profile?.gatt?.services) ? profile.gatt.services : []) {
      if (!isPlainObject(service) || typeof service.uuid !== "string" || !service.uuid.trim()) continue;
      for (const characteristic of Array.isArray(service.characteristics) ? service.characteristics : []) {
        if (!isPlainObject(characteristic) || typeof characteristic.uuid !== "string" || !characteristic.uuid.trim()) continue;
        entries.push({ ref: service.uuid.trim() + "/" + characteristic.uuid.trim(), properties: propertiesOf(characteristic) });
      }
    }
    return {
      notifiable: entries.find((entry) => entry.properties.includes("notify") || entry.properties.includes("indicate")) ?? null,
      writable: entries.find((entry) => entry.properties.includes("write") || entry.properties.includes("writeWithoutResponse")) ?? null,
    };
  }

  function nextStreamId(streams) {
    const ids = new Set(streams.map((stream) => (isPlainObject(stream) ? stream.id : undefined)).filter((id) => typeof id === "string"));
    let index = 1;
    while (ids.has("stream-" + index)) index++;
    return "stream-" + index;
  }

  function nextRuleName(rules) {
    const names = new Set(rules.map((rule) => (isPlainObject(rule) ? rule.name : undefined)).filter((name) => typeof name === "string"));
    let index = 1;
    while (names.has(t('devices.behavior.defaultRuleName', { index }))) index++;
    return t('devices.behavior.defaultRuleName', { index });
  }

  function behaviorArray(behavior, key, label) {
    if (behavior[key] === undefined) behavior[key] = [];
    if (!Array.isArray(behavior[key])) throw localizedError('devices.behavior.arrayRequired', { field: label });
    return behavior[key];
  }

  function editableBehaviorProfile(label) {
    if (readonly) {
      setFeedback(msg('devices.behavior.readonlyInsert'), true);
      return null;
    }
    const profile = parsedProfile();
    if (!profile) {
      setFeedback(parseError ? msg('devices.behavior.invalidWithLabel', { label, error: parseError })
        : msg('devices.behavior.invalid', { label }), true);
      return null;
    }
    if (profile.behavior !== undefined && !isPlainObject(profile.behavior)) {
      setFeedback(msg('devices.behavior.invalidBehavior'), true);
      return null;
    }
    return profile;
  }

  function syncBehaviorDraft() {
    draftText = JSON.stringify(parsed, null, 2);
    jsonField.value = draftText;
    setJsonError("");
    renderGatt(parsed);
    updateChrome();
  }

  function insertStreamTemplate() {
    if (busy || loading || !editorOpen) return;
    const profile = editableBehaviorProfile(msg('devices.behavior.insertStreamLabel'));
    if (!profile) return;
    const { notifiable } = behaviorTargets(profile);
    if (!notifiable) return setFeedback(msg('devices.behavior.noNotifiableStream'), true);
    if (profile.behavior === undefined) profile.behavior = {};
    let streams;
    try { streams = behaviorArray(profile.behavior, "streams", "behavior.streams"); }
    catch (error) { return setFeedback(error.i18n ?? error.message, true); }
    const id = nextStreamId(streams);
    streams.push({ id, characteristic: notifiable.ref, everyMs: 1000, start: "subscribe", value: "00" });
    insertedTemplates.push({ kind: "stream", key: id });
    syncBehaviorDraft();
    setFeedback(msg('devices.behavior.streamInserted', { id }));
  }

  function insertRuleTemplate() {
    if (busy || loading || !editorOpen) return;
    const profile = editableBehaviorProfile(msg('devices.behavior.insertRuleLabel'));
    if (!profile) return;
    const { notifiable, writable } = behaviorTargets(profile);
    if (!writable) return setFeedback(msg('devices.behavior.noWritableRule'), true);
    if (!notifiable) return setFeedback(msg('devices.behavior.noNotifiableTarget'), true);
    if (profile.behavior === undefined) profile.behavior = {};
    let rules;
    try { rules = behaviorArray(profile.behavior, "rules", "behavior.rules"); }
    catch (error) { return setFeedback(error.i18n ?? error.message, true); }
    const name = nextRuleName(rules);
    rules.push({ name, on: "write", characteristic: writable.ref, match: { type: "any" },
      notify: { characteristic: notifiable.ref, value: "00" } });
    insertedTemplates.push({ kind: "rule", key: name });
    syncBehaviorDraft();
    setFeedback(msg('devices.behavior.ruleInserted', { name }));
  }

  function findInsertedTemplate() {
    const profile = parsedProfile();
    if (!profile) return null;
    for (let at = insertedTemplates.length - 1; at >= 0; at--) {
      const entry = insertedTemplates[at];
      const list = entry.kind === "stream" ? profile.behavior?.streams : profile.behavior?.rules;
      if (!Array.isArray(list)) continue;
      const index = list.findIndex((item) => entry.kind === "stream" ? item?.id === entry.key : item?.name === entry.key);
      if (index !== -1) return { at, entry, list, index };
    }
    return null;
  }

  function removeLastTemplate() {
    if (busy || loading || !editorOpen) return;
    if (readonly) return setFeedback(msg('devices.behavior.readonlyModify'), true);
    if (!parsedProfile()) return setFeedback(msg('devices.behavior.invalidDelete'), true);
    const found = findInsertedTemplate();
    if (!found) return setFeedback(msg('devices.behavior.noTemplateToDelete'), true);
    found.list.splice(found.index, 1);
    insertedTemplates.splice(found.at, 1);
    syncBehaviorDraft();
    setFeedback(msg('devices.behavior.templateRemoved', {
      kind: msg(found.entry.kind === "stream" ? 'devices.behavior.kind.stream' : 'devices.behavior.kind.rule'), key: found.entry.key }));
  }

  function exportProfile() {
    if (busy || loading || !editorOpen) return;
    let profile;
    try { profile = JSON.parse(draftText); }
    catch (error) { setFeedback(msg('devices.behavior.exportInvalid', { message: error.message }), true); return; }
    const rawId = isPlainObject(profile) && typeof profile.id === "string" ? profile.id.trim() : "";
    const filename = (rawId || "device-profile").replace(/[^a-zA-Z0-9._-]/g, "_") + ".json";
    const url = URL.createObjectURL(new Blob([draftText], { type: "application/json" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = filename;
    link.rel = "noopener";
    link.style.display = "none";
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    setFeedback(msg('devices.behavior.exported', { name: filename }));
  }

  async function importSelectedFile() {
    const file = importFile.files?.[0];
    if (!file) return;
    let text;
    try { text = await file.text(); }
    catch (error) { importFile.value = ""; setFeedback(msg('devices.import.readFailed', { message: error.message }), true); return; }
    importFile.value = "";
    if (busy || loading) return;
    let profile;
    try { profile = JSON.parse(text); }
    catch (error) { setFeedback(msg('devices.import.invalidJson', { message: error.message }), true); return; }
    const invalid = validateProfile(profile);
    if (invalid) { setFeedback(msg('devices.import.invalid', { message: invalid }), true); return; }
    if (editorOpen && isDirty() && !window.confirm(t('devices.import.discardConfirm'))) return;
    loadDraft(profile);
    setFeedback(file.name ? msg('devices.import.draftLoadedNamed', { name: file.name }) : msg('devices.import.draftLoaded'));
    renderAll();
  }

  async function importPackSelectedFile() {
    const file = importPackFile.files?.[0];
    importPackFile.value = '';
    if (!file || busy || loading || importingPack) return;
    let text;
    try { text = await file.text(); }
    catch (error) { setFeedback(msg('devices.pack.readFailed', { name: file.name, message: error.message }), true); return; }
    if (!window.confirm(t('devices.pack.confirm', { name: file.name }))) {
      setFeedback(msg('devices.pack.cancelled'));
      return;
    }
    importingPack = true;
    updateChrome();
    try {
      const response = await bridge.importPackSource(text, file.name);
      if (response?.error) throw new Error(response.error);
      if (response?.state) applyState(response.state);
      const library = await bridge.deviceLibrary();
      if (library?.error) throw new Error(library.error);
      devices = library?.value?.devices ?? devices;
      const imported = response?.value ?? {};
      const record = devices.find((device) => device.id === imported.id);
      const name = record?.name ?? imported.name ?? imported.id ?? file.name;
      const hookNames = Array.isArray(record?.hookNames) ? record.hookNames
        : Array.isArray(imported.hookNames) ? imported.hookNames : [];
      const hookCount = Number.isInteger(record?.hookCount) ? record.hookCount
        : Number.isInteger(imported.hookCount) ? imported.hookCount : hookNames.length;
      const hooks = hookCount > 0
        ? msg('devices.hooksLabel', { hooks: hookNames.length ? hookNames.join(t('common.listJoin')) : tn('unit.hooks', hookCount) })
        : msg('devices.noHooksLabel');
      setFeedback(msg('devices.pack.loaded', { name, hooks }));
    } catch (error) {
      const detail = error?.i18n ?? String(error?.message ?? error).replace(/[。.]+$/, '');
      setFeedback(msg('devices.pack.failed', { detail }), true);
    } finally {
      importingPack = false;
      renderAll();
    }
  }

  async function importCaptureSelectedFile() {
    const file = importCaptureFile.files?.[0];
    importCaptureFile.value = '';
    if (!file || busy || loading || importingPack || importingCapture) return;
    let text;
    try { text = await file.text(); }
    catch (error) { setFeedback(msg('devices.capture.readFailed', { name: file.name, message: error.message }), true); return; }
    let capture;
    try { capture = JSON.parse(text); }
    catch (error) { setFeedback(msg('devices.capture.invalidJson', { message: error.message }), true); return; }
    importingCapture = true;
    updateChrome();
    try {
      const response = await bridge.captureToProfile(capture);
      if (response?.error) throw new Error(response.error);
      const profile = response?.value?.profile;
      if (!isPlainObject(profile)) throw localizedError('devices.capture.noProfile');
      const invalid = validateProfile(profile);
      if (invalid) { const error = new Error(localize(invalid)); error.i18n = invalid; throw error; }
      const services = Array.isArray(profile.gatt?.services) ? profile.gatt.services : [];
      const characteristics = services.reduce((count, service) =>
        count + (Array.isArray(service?.characteristics) ? service.characteristics.length : 0), 0);
      if (editorOpen && isDirty() && !window.confirm(t('devices.capture.discardConfirm'))) return;
      loadDraft(profile);
      setFeedback(msg('devices.capture.loaded', { name: profile.name, services: tn('unit.services', services.length),
        characteristics: tn('unit.characteristics', characteristics) }));
    } catch (error) {
      const detail = error?.i18n ?? String(error?.message ?? error).replace(/[。.]+$/, '');
      setFeedback(msg('devices.capture.failed', { detail }), true);
    } finally {
      importingCapture = false;
      renderAll();
    }
  }

  function uniqueId(base) {
    let id = base;
    let index = 2;
    while (devices.some((device) => device.id === id)) id = `${base}-${index++}`;
    return id;
  }

  function randomDeviceId() {
    const bytes = new Uint8Array(16);
    crypto.getRandomValues(bytes);
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    const hex = [...bytes].map((value) => value.toString(16).padStart(2, '0')).join('');
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  }

  function newTemplate() {
    if (busy || loading) return;
    if (editorOpen && isDirty() && !window.confirm(t('devices.newTemplate.discardConfirm'))) return;
    let index = 1;
    while (devices.some((device) => device.id === `custom.template-${index}`)) index++;
    const profile = {
      schemaVersion: 3,
      id: `custom.template-${index}`,
      name: t('devices.newTemplate.name'),
      description: t('devices.newTemplate.description'),
      category: 'custom',
      peripheral: { deviceId: randomDeviceId(), address: '02:00:00:00:00:77', name: 'New Device' },
      gatt: { services: [{ uuid: 'FFF0', characteristics: [{ uuid: 'FFF1', properties: ['read', 'write', 'notify'] }] }] },
      state: {},
    };
    loadDraft(profile);
    setFeedback(msg('devices.newTemplate.created'));
    renderAll();
  }

  function copy() {
    if (busy || loading || !editorOpen) return;
    const profile = parsedProfile();
    if (!isPlainObject(profile)) {
      setFeedback(parseError ? msg('devices.copy.invalid', { message: parseError }) : msg('devices.copy.invalidPlain'), true);
      return;
    }
    const clone = JSON.parse(JSON.stringify(profile));
    const originalId = typeof clone.id === 'string' && clone.id ? clone.id : currentRecord()?.id ?? 'device';
    const stem = originalId.startsWith('custom.') ? originalId : `custom.${originalId.replace(/[^a-z0-9._-]/gi, '-').toLowerCase()}`;
    clone.id = uniqueId(`${stem.slice(0, 53)}-copy`);
    if (!isPlainObject(clone.peripheral)) clone.peripheral = {};
    clone.peripheral.deviceId = randomDeviceId();
    if (typeof clone.name === 'string' && clone.name) clone.name = t('devices.copyName', { name: clone.name }).slice(0, 64);
    const copiedFromPack = isPackRecord(currentRecord());
    loadDraft(clone);
    setFeedback(copiedFromPack ? msg('devices.copy.pack') : msg('devices.copy.custom'));
    renderAll();
  }

  async function save() {
    if (busy || loading || !editorOpen) return;
    const record = currentRecord();
    if (readonly) return setFeedback(isPackRecord(record) ? msg('devices.save.packReadonly') : msg('devices.save.builtinReadonly'), true);
    let profile;
    try { profile = JSON.parse(draftText); }
    catch (error) {
      const problem = msg('devices.profileJsonInvalid', { message: error.message });
      setFeedback(problem, true);
      setJsonError(problem);
      return;
    }
    const invalid = validateProfile(profile);
    if (invalid) { setFeedback(invalid, true); setJsonError(invalid); return; }
    busy = true;
    updateChrome();
    try {
      const response = await bridge.saveDevice(profile);
      if (response?.state) applyState(response.state);
      if (response?.error) throw new Error(response.error);
      const library = await bridge.deviceLibrary();
      if (library?.error) throw new Error(library.error);
      devices = library?.value?.devices ?? devices;
      const savedId = response?.value?.id ?? profile.id;
      const saved = devices.find((device) => device.id === savedId) ?? devices.find((device) => device.id === profile.id);
      if (saved) selectRecord(saved);
      else { selectedId = savedId; baselineText = draftText; }
      setFeedback(msg('devices.save.saved'));
    } catch (error) { setFeedback(error.i18n ?? error.message ?? String(error), true); }
    finally { busy = false; renderAll(); }
  }

  async function remove() {
    if (busy || loading || !selectedId) return;
    const record = currentRecord();
    if (!record) return;
    if (isReadonlyRecord(record)) return setFeedback(isPackRecord(record) ? msg('devices.delete.packReadonly') : msg('devices.delete.builtinReadonly'), true);
    if (getState()?.activeDevice?.id === record.id) return setFeedback(msg('devices.delete.running'), true);
    if (!window.confirm(t('devices.delete.confirm', { name: record.name ?? record.id }))) return;
    busy = true;
    updateChrome();
    try {
      const response = await bridge.deleteDevice(record.id);
      if (response?.state) applyState(response.state);
      if (response?.error) throw new Error(response.error);
      const library = await bridge.deviceLibrary();
      if (library?.error) throw new Error(library.error);
      devices = library?.value?.devices ?? [];
      selectedId = null;
      editorOpen = false;
      const activeId = getState()?.activeDevice?.id;
      const pick = devices.find((device) => device.id === activeId) ?? devices[0];
      if (pick) selectRecord(pick);
      setFeedback(msg('devices.delete.deleted', { name: record.name ?? record.id }));
    } catch (error) { setFeedback(error.i18n ?? error.message ?? String(error), true); }
    finally { busy = false; renderAll(); }
  }

  async function validate() {
    if (!editorOpen || busy) return;
    let profile;
    try { profile = JSON.parse(draftText); }
    catch (error) {
      const problem = msg('devices.profileJsonInvalid', { message: error.message });
      setJsonError(problem);
      setFeedback(problem, true);
      return;
    }
    const invalid = validateProfile(profile);
    if (invalid) { setJsonError(invalid); setFeedback(invalid, true); return; }
    setJsonError('');
    busy = true;
    renderAll();
    try {
      const response = await bridge.validateDevice(profile);
      if (response?.error) {
        setJsonError(response.error);
        setFeedback(msg('devices.validate.backendFailed', { error: response.error }), true);
        return;
      }
      const summary = response?.value ?? {};
      const services = Number.isInteger(summary.services) ? summary.services : '?';
      const characteristics = Number.isInteger(summary.characteristics) ? summary.characteristics : '?';
      setFeedback(msg('devices.validate.passed', { services: tn('unit.services', services), characteristics: tn('unit.characteristics', characteristics) }));
    } catch (error) {
      const detail = error.i18n ?? error.message ?? String(error);
      setJsonError(detail);
      setFeedback(msg('devices.validate.backendFailed', { error: detail }), true);
    } finally {
      busy = false;
      renderAll();
    }
  }

  async function openDevices() {
    if (loading) return;
    loading = true;
    updateChrome();
    try {
      const response = await bridge.deviceLibrary();
      if (response?.error) throw new Error(response.error);
      devices = response?.value?.devices ?? [];
      if (!editorOpen) {
        const activeId = getState()?.activeDevice?.id;
        const pick = devices.find((device) => device.id === activeId) ?? devices[0];
        if (pick) selectRecord(pick);
      } else if (selectedId && !devices.some((device) => device.id === selectedId)) {
        const activeId = getState()?.activeDevice?.id;
        const pick = devices.find((device) => device.id === activeId) ?? devices[0];
        if (pick) selectRecord(pick);
        else { selectedId = null; editorOpen = false; }
      }
    } catch (error) { setFeedback(error.i18n ?? error.message ?? String(error), true); }
    finally { loading = false; renderAll(); }
  }

  function choose(id) {
    if (busy || loading) return;
    const record = devices.find((device) => device.id === id);
    if (!record) return;
    if (selectedId === id) return;
    if (editorOpen && isDirty() && !window.confirm(t('devices.switchDiscardConfirm'))) {
      renderList();
      return;
    }
    selectRecord(record);
    renderAll();
  }

  for (const list of [builtinList, customList]) {
    list.addEventListener('click', (event) => {
      const button = event.target.closest('[data-device-id]');
      if (button) choose(button.dataset.deviceId);
    });
  }
  get('device-new').addEventListener('click', newTemplate);
  copyButton.addEventListener('click', copy);
  validateButton.addEventListener('click', validate);
  saveButton.addEventListener('click', () => { void save(); });
  deleteButton.addEventListener('click', () => { void remove(); });
  importButton.addEventListener('click', () => {
    if (busy || loading) return;
    importFile.value = '';
    importFile.click();
  });
  importFile.addEventListener('change', () => { void importSelectedFile(); });
  importPackButton.addEventListener('click', () => {
    if (busy || loading || importingPack) return;
    importPackFile.value = '';
    importPackFile.click();
  });
  importPackFile.addEventListener('change', () => { void importPackSelectedFile(); });
  importCaptureButton.addEventListener('click', () => {
    if (busy || loading || importingPack || importingCapture) return;
    importCaptureFile.value = '';
    importCaptureFile.click();
  });
  importCaptureFile.addEventListener('change', () => { void importCaptureSelectedFile(); });
  exportButton.addEventListener('click', exportProfile);
  insertStreamButton.addEventListener('click', insertStreamTemplate);
  insertRuleButton.addEventListener('click', insertRuleTemplate);
  removeTemplateButton.addEventListener('click', removeLastTemplate);
  jsonField.addEventListener('input', () => {
    draftText = jsonField.value;
    refreshFromText();
  });
  nameField.addEventListener('input', () => {
    if (readonly || !isPlainObject(parsed)) return;
    parsed.name = nameField.value;
    draftText = JSON.stringify(parsed, null, 2);
    jsonField.value = draftText;
    updateChrome();
  });
  descriptionField.addEventListener('input', () => {
    if (readonly || !isPlainObject(parsed)) return;
    if (descriptionField.value) parsed.description = descriptionField.value;
    else delete parsed.description;
    draftText = JSON.stringify(parsed, null, 2);
    jsonField.value = draftText;
    updateChrome();
  });
  addressField.addEventListener('input', () => {
    if (readonly || !isPlainObject(parsed)) return;
    if (!isPlainObject(parsed.peripheral)) parsed.peripheral = {};
    parsed.peripheral.address = addressField.value;
    draftText = JSON.stringify(parsed, null, 2);
    jsonField.value = draftText;
    updateChrome();
  });
  categoryField.addEventListener('input', () => {
    if (readonly || !isPlainObject(parsed)) return;
    if (categoryField.value) parsed.category = categoryField.value;
    else delete parsed.category;
    draftText = JSON.stringify(parsed, null, 2);
    jsonField.value = draftText;
    updateChrome();
  });

  function relocalize() {
    renderAll();
    if (feedbackEntry) setFeedback(feedbackEntry.value, feedbackEntry.error);
    if (jsonErrorEntry) setJsonError(jsonErrorEntry.value);
  }

  return { openDevices, relocalize };
}
