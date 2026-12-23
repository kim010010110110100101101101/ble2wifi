'use strict';

function installDevices({ get, bridge, element, applyState, getState }) {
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

  function setFeedback(text, error = false) {
    feedback.textContent = text ?? '';
    feedback.hidden = !text;
    feedback.classList.toggle('error', Boolean(error));
  }

  function setJsonError(text) {
    jsonError.textContent = text ?? '';
    jsonError.hidden = !text;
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
    gattCount.textContent = `${services.length} 个服务 · ${total} 个特征`;
    gattSummary.replaceChildren();
    if (!services.length) gattSummary.append(element('p', '暂无 GATT 服务。', 'muted'));
    services.forEach((service, index) => {
      const block = element('div', undefined, 'device-service');
      const head = element('div', undefined, 'device-service-head');
      const uuid = element('code', shortUuid(service?.uuid) || '（缺少 UUID）', 'mono');
      uuid.title = service?.uuid ?? '';
      head.append(uuid, element('span', `服务 ${index + 1} · ${(service?.characteristics ?? []).length} 个特征`, 'muted'));
      block.append(head);
      const list = element('ul', undefined, 'device-characteristics');
      for (const characteristic of service?.characteristics ?? []) {
        const item = element('li');
        const code = element('code', shortUuid(characteristic?.uuid) || '（缺少 UUID）', 'mono');
        code.title = characteristic?.uuid ?? '';
        item.append(code);
        const props = propertiesOf(characteristic);
        if (!props.length) item.append(element('span', '无属性', 'property none'));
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
      (typeof rule?.name === 'string' && rule.name.trim() ? rule.name.trim() : `规则 ${index + 1}`));
    behaviorSummary.textContent = `行为：${streamList.length} 条流 · ${ruleList.length} 条规则 · ${stateCount} 项初始状态` +
      ` · 流：${streamNames.join('、') || '无'} · 规则：${ruleNames.join('、') || '无'}`;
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
        if (device.id === activeId) button.append(element('span', '运行中', 'tag device-running'));
        if (source === 'pack') {
          const hookNames = Array.isArray(device.hookNames) ? device.hookNames : [];
          const hookCount = Number.isInteger(device.hookCount) ? device.hookCount : hookNames.length;
          button.append(element('span', 'Pack', 'tag device-pack'));
          if (hookCount > 0) button.append(element('span', `hooks ${hookCount}`, 'tag device-hooks'));
          button.title = `${device.name ?? device.id}${device.address ? ` · ${device.address}` : ''} · 外部 Pack（只读）` +
            (hookCount > 0 ? ` · hooks：${hookNames.join('、') || `${hookCount} 个`}` : ' · 无 hooks') + ' · 仅本次会话有效';
        } else {
          button.append(element('span', device.builtin ? '内置' : '自定义', 'tag'));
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
    heading.textContent = editorOpen ? displayName || '新建设备模板' : '设备模板';
    kind.hidden = !editorOpen;
    const packRecord = isPackRecord(record);
    kind.textContent = !editorOpen ? '' : readonly ? (packRecord ? '外部 Pack · 只读' : '内置 · 只读') : record ? '自定义' : '未保存草稿';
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
    if (!editorOpen) message = '选择设备或新建模板后编辑 Profile JSON。';
    else if (readonly) message = packRecord ? '外部 Pack 只读：复制为自定义仅复制 profile（不含 hooks），或新建模板后可编辑；仅本次会话有效。' : '内置设备只读：复制为自定义或新建模板后可编辑。';
    else if (runningHere) message = '该设备正在模拟中，停止监听后可修改。';
    else if (dirtyNow) message = '有未保存的更改。';
    else message = '已保存。';
    saveState.textContent = message;
    saveButton.title = runningHere ? '该设备正在模拟中，停止监听后可修改' : '';
  }

  function renderEditor() {
    editor.hidden = !editorOpen;
    empty.hidden = editorOpen;
    if (!editorOpen) {
      heading.textContent = '设备模板';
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
    if (!isPlainObject(profile)) return 'DeviceProfile 必须是一个 JSON 对象';
    if (profile.schemaVersion !== 3) return 'schemaVersion 必须为 3';
    if (typeof profile.id !== 'string' || !/^[a-z0-9][a-z0-9._-]{0,63}$/.test(profile.id)) return 'id 必须为 1–64 位的 [a-z0-9._-]，首字符为小写字母或数字';
    if (typeof profile.name !== 'string' || !profile.name.trim()) return 'name 必填';
    if (profile.name.length > 64) return 'name 不能超过 64 个字符';
    if (profile.description !== undefined && (typeof profile.description !== 'string' || profile.description.length > 256)) return 'description 必须为不超过 256 字符的字符串';
    if (profile.category !== undefined && (typeof profile.category !== 'string' || profile.category.length > 32)) return 'category 必须为不超过 32 字符的字符串';
    if (!isPlainObject(profile.peripheral)) return 'peripheral 必填且应为对象';
    if (typeof profile.peripheral.address !== 'string' || !/^(?:[\dA-F]{2}:){5}[\dA-F]{2}$/.test(profile.peripheral.address.trim().toUpperCase())) return 'peripheral.address 必须为有效的 MAC 地址，例如 02:00:00:00:00:42';
    if (!isPlainObject(profile.gatt) || !Array.isArray(profile.gatt.services)) return 'gatt.services 必须为数组';
    for (const [index, service] of profile.gatt.services.entries()) {
      if (!isPlainObject(service) || typeof service.uuid !== 'string' || !service.uuid) return `gatt.services[${index}].uuid 必填`;
      if (!Array.isArray(service.characteristics)) return `gatt.services[${index}].characteristics 必须为数组`;
      for (const [charIndex, characteristic] of service.characteristics.entries()) {
        if (!isPlainObject(characteristic) || typeof characteristic.uuid !== 'string' || !characteristic.uuid) return `gatt.services[${index}].characteristics[${charIndex}].uuid 必填`;
        if (!Array.isArray(characteristic.properties) || !characteristic.properties.length) return `gatt.services[${index}].characteristics[${charIndex}].properties 必须为非空数组`;
      }
    }
    if (profile.state !== undefined && !isPlainObject(profile.state)) return 'state 必须为对象';
    return null;
  }

  function refreshFromText() {
    try {
      parsed = JSON.parse(draftText);
      parseError = null;
    } catch (error) {
      parsed = null;
      parseError = `Profile JSON 无效：${error.message}`;
    }
    setJsonError(parseError ?? '');
    if (isPlainObject(parsed)) fillIdentity(parsed);
    renderGatt(isPlainObject(parsed) ? parsed : currentRecord()?.profile ?? null);
    updateChrome();
    if (parseError) setFeedback(parseError, true);
    else if (feedback.classList.contains('error') && feedback.textContent.startsWith('Profile JSON 无效')) setFeedback('');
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
    while (names.has("写规则 " + index)) index++;
    return "写规则 " + index;
  }

  function behaviorArray(behavior, key, label) {
    if (behavior[key] === undefined) behavior[key] = [];
    if (!Array.isArray(behavior[key])) throw new Error(label + " 必须为数组，无法插入行为模板。");
    return behavior[key];
  }

  function editableBehaviorProfile(label) {
    if (readonly) {
      setFeedback("内置设备只读，请先复制为自定义设备或新建模板后再插入行为。", true);
      return null;
    }
    const profile = parsedProfile();
    if (!profile) {
      setFeedback(parseError ? "当前 Profile JSON 无效，无法" + label + "：" + parseError : "当前 Profile JSON 无效，无法" + label + "。", true);
      return null;
    }
    if (profile.behavior !== undefined && !isPlainObject(profile.behavior)) {
      setFeedback("behavior 必须为对象，无法插入行为模板。", true);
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
    const profile = editableBehaviorProfile("插入通知流模板");
    if (!profile) return;
    const { notifiable } = behaviorTargets(profile);
    if (!notifiable) return setFeedback("当前 GATT 没有 notify 或 indicate 特征，无法插入通知流模板。", true);
    if (profile.behavior === undefined) profile.behavior = {};
    let streams;
    try { streams = behaviorArray(profile.behavior, "streams", "behavior.streams"); }
    catch (error) { return setFeedback(error.message, true); }
    const id = nextStreamId(streams);
    streams.push({ id, characteristic: notifiable.ref, everyMs: 1000, start: "subscribe", value: "00" });
    insertedTemplates.push({ kind: "stream", key: id });
    syncBehaviorDraft();
    setFeedback("已插入通知流模板（" + id + "），尚未保存。");
  }

  function insertRuleTemplate() {
    if (busy || loading || !editorOpen) return;
    const profile = editableBehaviorProfile("插入写规则模板");
    if (!profile) return;
    const { notifiable, writable } = behaviorTargets(profile);
    if (!writable) return setFeedback("当前 GATT 没有 write 或 writeWithoutResponse 特征，无法插入写规则模板。", true);
    if (!notifiable) return setFeedback("当前 GATT 没有 notify 或 indicate 特征，无法插入写规则模板的通知目标。", true);
    if (profile.behavior === undefined) profile.behavior = {};
    let rules;
    try { rules = behaviorArray(profile.behavior, "rules", "behavior.rules"); }
    catch (error) { return setFeedback(error.message, true); }
    const name = nextRuleName(rules);
    rules.push({ name, on: "write", characteristic: writable.ref, match: { type: "any" },
      notify: { characteristic: notifiable.ref, value: "00" } });
    insertedTemplates.push({ kind: "rule", key: name });
    syncBehaviorDraft();
    setFeedback("已插入写规则模板（" + name + "），尚未保存。");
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
    if (readonly) return setFeedback("内置设备只读，请先复制为自定义设备或新建模板后再修改行为。", true);
    if (!parsedProfile()) return setFeedback("当前 Profile JSON 无效，无法删除行为模板。", true);
    const found = findInsertedTemplate();
    if (!found) return setFeedback("没有可删除的已插入行为模板。", true);
    found.list.splice(found.index, 1);
    insertedTemplates.splice(found.at, 1);
    syncBehaviorDraft();
    setFeedback("已删除最后插入的" + (found.entry.kind === "stream" ? "通知流" : "写规则") + "模板（" + found.entry.key + "），尚未保存。");
  }

  function exportProfile() {
    if (busy || loading || !editorOpen) return;
    let profile;
    try { profile = JSON.parse(draftText); }
    catch (error) { setFeedback("无法导出：Profile JSON 无效：" + error.message, true); return; }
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
    setFeedback("已导出 " + filename + "（当前草稿保持不变）。");
  }

  async function importSelectedFile() {
    const file = importFile.files?.[0];
    if (!file) return;
    let text;
    try { text = await file.text(); }
    catch (error) { importFile.value = ""; setFeedback("导入失败：无法读取文件（" + error.message + "）。", true); return; }
    importFile.value = "";
    if (busy || loading) return;
    let profile;
    try { profile = JSON.parse(text); }
    catch (error) { setFeedback("导入失败：Profile JSON 无效：" + error.message + "。", true); return; }
    const invalid = validateProfile(profile);
    if (invalid) { setFeedback("导入失败：" + invalid + "。", true); return; }
    if (editorOpen && isDirty() && !window.confirm("当前设备有未保存的更改，导入将放弃这些更改。")) return;
    loadDraft(profile);
    setFeedback("已导入设备草稿" + (file.name ? "「" + file.name + "」" : "") + "，尚未保存。编辑后点击“保存设备”。");
    renderAll();
  }

  async function importPackSelectedFile() {
    const file = importPackFile.files?.[0];
    importPackFile.value = '';
    if (!file || busy || loading || importingPack) return;
    let text;
    try { text = await file.text(); }
    catch (error) { setFeedback(`导入 Pack 失败：无法读取文件「${file.name}」（${error.message}）。`, true); return; }
    if (!window.confirm(`Pack 是受信任的本地 ESM 代码，会在 Electron 主进程以你的用户权限执行任意 Node.js 代码（无沙箱）。\n只应导入你信任的文件。是否继续导入「${file.name}」？`)) {
      setFeedback('已取消导入 Pack。');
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
        ? `hooks：${hookNames.length ? hookNames.join('、') : `${hookCount} 个`}`
        : '无 hooks';
      setFeedback(`已加载 Pack「${name}」（${hooks}），已加入内置设备列表；只读，仅本次会话有效。`);
    } catch (error) {
      const detail = String(error?.message ?? error).replace(/[。.]+$/, '');
      setFeedback(`导入 Pack 失败：${detail}。`, true);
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
    catch (error) { setFeedback(`导入抓包失败：无法读取文件「${file.name}」（${error.message}）。`, true); return; }
    let capture;
    try { capture = JSON.parse(text); }
    catch (error) { setFeedback(`导入抓包失败：抓包 JSON 无效：${error.message}。`, true); return; }
    importingCapture = true;
    updateChrome();
    try {
      const response = await bridge.captureToProfile(capture);
      if (response?.error) throw new Error(response.error);
      const profile = response?.value?.profile;
      if (!isPlainObject(profile)) throw new Error('后端未返回有效的设备 Profile');
      const invalid = validateProfile(profile);
      if (invalid) throw new Error(invalid);
      const services = Array.isArray(profile.gatt?.services) ? profile.gatt.services : [];
      const characteristics = services.reduce((count, service) =>
        count + (Array.isArray(service?.characteristics) ? service.characteristics.length : 0), 0);
      if (editorOpen && isDirty() && !window.confirm('当前设备有未保存的更改，导入抓包将放弃这些更改。')) return;
      loadDraft(profile);
      setFeedback(`已从抓包「${profile.name}」生成 GATT 骨架草稿（${services.length} 个服务 / ${characteristics} 个特征，含抓包当前值），` +
        '尚未保存；请补充 behavior 后点击“保存设备”。');
    } catch (error) {
      const detail = String(error?.message ?? error).replace(/[。.]+$/, '');
      setFeedback(`导入抓包失败：${detail}。`, true);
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
    if (editorOpen && isDirty() && !window.confirm('当前设备有未保存的更改，新建模板将放弃这些更改。')) return;
    let index = 1;
    while (devices.some((device) => device.id === `custom.template-${index}`)) index++;
    const profile = {
      schemaVersion: 3,
      id: `custom.template-${index}`,
      name: '新设备模板',
      description: '新建的通用设备模板',
      category: 'custom',
      peripheral: { deviceId: randomDeviceId(), address: '02:00:00:00:00:77', name: 'New Device' },
      gatt: { services: [{ uuid: 'FFF0', characteristics: [{ uuid: 'FFF1', properties: ['read', 'write', 'notify'] }] }] },
      state: {},
    };
    loadDraft(profile);
    setFeedback('已创建空白模板，编辑后点击“保存设备”。');
    renderAll();
  }

  function copy() {
    if (busy || loading || !editorOpen) return;
    const profile = parsedProfile();
    if (!isPlainObject(profile)) {
      setFeedback(parseError ? '当前 Profile JSON 无效，无法复制：' + parseError : '当前 Profile JSON 无效，无法复制，请先修正 JSON。', true);
      return;
    }
    const clone = JSON.parse(JSON.stringify(profile));
    const originalId = typeof clone.id === 'string' && clone.id ? clone.id : currentRecord()?.id ?? 'device';
    const stem = originalId.startsWith('custom.') ? originalId : `custom.${originalId.replace(/[^a-z0-9._-]/gi, '-').toLowerCase()}`;
    clone.id = uniqueId(`${stem.slice(0, 53)}-copy`);
    if (!isPlainObject(clone.peripheral)) clone.peripheral = {};
    clone.peripheral.deviceId = randomDeviceId();
    if (typeof clone.name === 'string' && clone.name) clone.name = `${clone.name} 副本`.slice(0, 64);
    const copiedFromPack = isPackRecord(currentRecord());
    loadDraft(clone);
    setFeedback(copiedFromPack ? '已复制为自定义设备草稿（仅复制 profile，不包含 Pack 的 hooks）；编辑后点击“保存设备”。需要 hooks 请继续使用原 Pack 或代码加载。' : '已复制为自定义设备草稿，编辑后点击“保存设备”。');
    renderAll();
  }

  async function save() {
    if (busy || loading || !editorOpen) return;
    const record = currentRecord();
    if (readonly) return setFeedback(isPackRecord(record) ? '外部 Pack 只读，请先复制为自定义设备。' : '内置设备只读，请先复制为自定义设备。', true);
    let profile;
    try { profile = JSON.parse(draftText); }
    catch (error) {
      const message = `Profile JSON 无效：${error.message}`;
      setFeedback(message, true);
      setJsonError(message);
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
      setFeedback('设备已保存。');
    } catch (error) { setFeedback(error.message ?? String(error), true); }
    finally { busy = false; renderAll(); }
  }

  async function remove() {
    if (busy || loading || !selectedId) return;
    const record = currentRecord();
    if (!record) return;
    if (isReadonlyRecord(record)) return setFeedback(isPackRecord(record) ? '外部 Pack 只读且不可删除，请复制为自定义设备。' : '内置设备不可删除，请复制为自定义设备。', true);
    if (getState()?.activeDevice?.id === record.id) return setFeedback('该设备正在模拟中，请先停止监听再删除。', true);
    if (!window.confirm(`确定删除自定义设备「${record.name ?? record.id}」？`)) return;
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
      setFeedback(`已删除设备「${record.name ?? record.id}」。`);
    } catch (error) { setFeedback(error.message ?? String(error), true); }
    finally { busy = false; renderAll(); }
  }

  async function validate() {
    if (!editorOpen || busy) return;
    let profile;
    try { profile = JSON.parse(draftText); }
    catch (error) {
      const message = `Profile JSON 无效：${error.message}`;
      setJsonError(message);
      setFeedback(message, true);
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
        setFeedback(`后端校验失败：${response.error}`, true);
        return;
      }
      const summary = response?.value ?? {};
      const services = Number.isInteger(summary.services) ? summary.services : '?';
      const characteristics = Number.isInteger(summary.characteristics) ? summary.characteristics : '?';
      setFeedback(`校验通过：后端编译成功（${services} 个服务 / ${characteristics} 个特征）；保存将写入设备库。`);
    } catch (error) {
      setJsonError(error.message ?? String(error));
      setFeedback(`后端校验失败：${error.message ?? String(error)}`, true);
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
    } catch (error) { setFeedback(error.message ?? String(error), true); }
    finally { loading = false; renderAll(); }
  }

  function choose(id) {
    if (busy || loading) return;
    const record = devices.find((device) => device.id === id);
    if (!record) return;
    if (selectedId === id) return;
    if (editorOpen && isDirty() && !window.confirm('当前设备有未保存的更改，切换将放弃这些更改。')) {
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

  return { openDevices };
}
