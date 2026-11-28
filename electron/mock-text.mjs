import { compileMock, groupMock, mockResponseLimit, mockRuleLimit, mockSourceLimit, payloadBytes, responseTypeAt } from 'ble2wifi-simulator/mock.mjs';
import { decodeVciTrace, parseVciTrace } from 'ble2wifi-simulator/vci-replay.mjs';
import { compileProject } from 'ble2wifi-simulator/project.mjs';
import { createScenario } from 'ble2wifi-simulator/scenario.mjs';

export const mockFileLimit = 4 * 1024 * 1024;
export const mockConfigLimit = 16 * 1024 * 1024;
export const mockGroupDepthLimit = 8;
const legacyHeader = /^\s*\[BASIC SETTING\][\t ]*$/im;
const settingsKeys = ['version', 'project', 'protocol', 'scenario', 'ecu'];

function decodeFile(bytes, limit = mockFileLimit) {
  if (!(bytes instanceof Uint8Array) || !bytes.length || bytes.length > limit) throw new Error(`规则文件必须为 1 字节至 ${limit / 1024 ** 2} MiB`);
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le', { fatal: true }).decode(bytes);
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be', { fatal: true }).decode(bytes);
  try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
  catch { return new TextDecoder('gb18030', { fatal: true }).decode(bytes); }
}

function parseValue(input, match, inheritedType, maxBytes = 512, allowEmpty = false) {
  const typed = inheritedType ? null : /^(TEXT|HEX|JSON)\s+(.+)$/i.exec(input);
  const type = inheritedType ?? (typed ? typed[1].toLowerCase() : 'hex');
  if (type === 'json' && !match) throw new Error('JSON 响应请用 TEXT 加 JSON 字符串表示');
  const raw = typed ? typed[2] : input;
  if (type === 'hex') {
    payloadBytes('hex', raw, maxBytes, allowEmpty);
    return { type, value: raw.replace(/\s/g, '').toUpperCase().match(/../g)?.join(' ') ?? '' };
  }
  let value;
  try { value = JSON.parse(raw); }
  catch { throw new Error(type === 'text' ? 'TEXT 后需填写带双引号的 JSON 字符串' : 'JSON 后需填写有效的 JSON 对象'); }
  if (type === 'text') payloadBytes('text', value, maxBytes, allowEmpty);
  else if (value === null || typeof value !== 'object' || Array.isArray(value) || !Object.keys(value).length) {
    throw new Error('JSON 匹配需要非空对象');
  }
  return { type, value };
}

function readText(text, { group, lineOffset = 0, legacyMatches, maxBytes = 512, maxResponseBytes = maxBytes, allowEmpty = false } = {}) {
  const legacy = Boolean(legacyMatches);
  const rules = [];
  let skipped = 0;
  let inCommands = !legacy;
  let block;
  let name;

  function finish() {
    if (!block) return;
    const { match, responses, line, error } = block;
    const rule = { name: block.name ?? `规则 · 第 ${line} 行`, match, responses,
      ...Object.fromEntries(['when', 'nextState', 'delayMs', 'noResponse'].filter((key) => block[key] !== undefined).map((key) => [key, block[key]])) };
    block = undefined;
    if (error || !responses.length && !rule.noResponse) {
      if (!legacy) throw new Error(`第 ${line} 行的 Req 缺少 Ans`);
      skipped++;
      return;
    }
    rules.push(rule);
    if (!legacy) return;
    const key = match.value;
    const signature = JSON.stringify(responses);
    const previous = legacyMatches.get(key);
    if (previous) {
      previous.count++;
      previous.conflict ||= previous.signature !== signature;
    } else {
      legacyMatches.set(key, { signature, rule, count: 1, conflict: false });
    }
  }

  const lines = text.split(/\r\n|\n|\r/);
  for (const [index, original] of lines.entries()) {
    const line = (legacy ? original.split(';', 1)[0] : original).trim();
    if (!line || /^[;#]/.test(line)) continue;
    if (legacy && /^\[.*\]$/.test(line)) {
      finish();
      inCommands = /^\[COMMAND\]$/i.test(line);
      continue;
    }
    if (!inCommands || /^\[COMMAND\]$/i.test(line)) continue;

    const parsed = /^(Name|Req|Ans|State|NextState|Delay|NoResponse)\s*:\s*(.*)$/i.exec(line);
    const field = parsed?.[1].toLowerCase();
    const input = parsed?.[2];
    if (field === 'req' || field === 'name' && !legacy) finish();
    try {
      if (field === 'name' && !legacy) {
        if (name !== undefined) throw new Error('上一条 Name 缺少 Req');
        name = input.startsWith('"') ? JSON.parse(input) : input;
        if (typeof name !== 'string' || !name.trim() || name.length > 64) throw new Error('规则名称必须为 1–64 个字符');
      } else if (field === 'req') {
        block = { name, line: lineOffset + index + 1, responses: [] };
        name = undefined;
        block.match = parseValue(input, true, group?.matchType, maxBytes, allowEmpty);
        if (legacy && block.match.type !== 'hex') throw new Error('旧格式仅提取 Hex 请求');
      } else if (field === 'ans' && block) {
        if (block.error) continue;
        if (block.responses.length >= mockResponseLimit) throw new Error(`单条规则最多 ${mockResponseLimit} 条响应`);
        const inheritedType = group && responseTypeAt(group.responseTypes, block.responses.length);
        const response = parseValue(input, false, inheritedType, maxResponseBytes, allowEmpty);
        if (legacy && response.type !== 'hex') throw new Error('旧格式仅提取 Hex 响应');
        block.responses.push(response);
      } else if (block && ['state', 'nextstate', 'delay', 'noresponse'].includes(field)) {
        if (field === 'state' || field === 'nextstate') block[field === 'state' ? 'when' : 'nextState'] = input;
        else if (field === 'delay') block.delayMs = Number(input);
        else {
          if (input !== 'true') throw new Error('NoResponse 需要填写 true');
          block.noResponse = true;
        }
      } else {
        throw new Error('此处应填写 Name、Req 或跟在 Req 后的 Ans');
      }
    } catch (error) {
      if (!legacy) throw new Error(`第 ${lineOffset + index + 1} 行：${error.message}`);
      if (block) block.error = true;
      else skipped++;
    }
  }
  finish();
  if (name !== undefined) throw new Error('文件末尾的 Name 缺少 Req');
  return { rules, skipped };
}

function compileTooling({ name, text }, options = {}, sequence = false) {
  const legacyMatches = new Map();
  const { skipped, rules } = readText(text, { legacyMatches, maxBytes: options.maxPayloadBytes,
    maxResponseBytes: options.maxResponsePayloadBytes, allowEmpty: options.allowEmpty });
  if (sequence) {
    if (skipped) throw new Error(`「${name}」有 ${skipped} 处无法解析的指令，顺序场景不能跳过；请检查动态控制标记或 Req/Ans 格式`);
    const compiled = compileMock(JSON.stringify(rules), { ...options, maxRules: 65536 });
    return { ...compiled, name, skipped: 0, duplicate: 0, conflict: 0 };
  }
  let duplicate = 0;
  let conflict = 0;
  const valuesByRequest = new Map();
  for (const [request, entry] of legacyMatches) {
    if (entry.conflict) {
      conflict += entry.count;
      continue;
    }
    duplicate += entry.count - 1;
    valuesByRequest.set(request.replaceAll(' ', '').toLowerCase(),
      entry.rule.responses.map(({ value }) => Buffer.from(value.replaceAll(' ', ''), 'hex').toString('base64')));
  }
  return {
    name, count: valuesByRequest.size, skipped, duplicate, conflict,
    entries: Array.from(valuesByRequest, ([hex, values]) => ({ name, values, matches: (bytes) => bytes.toString('hex') === hex })),
    match(bytes) {
      const values = valuesByRequest.get(bytes.toString('hex'));
      return values ? { name, values } : null;
    },
  };
}

function validateFiles(group) {
  const { files, activeFile, matchType, responseTypes } = group;
  const names = new Set();
  const tooling = [];
  const vci = [];
  let total = 0;
  for (const file of files) {
    if (typeof file?.name !== 'string' || !file.name.trim() || file.name.length > 512 || names.has(file.name)) {
      throw new Error('文件名称缺失、重复或过长');
    }
    if (typeof file.text !== 'string') throw new Error(`「${file.name}」缺少文本内容`);
    names.add(file.name);
    total += Buffer.byteLength(file.text);
    if (total > mockFileLimit) throw new Error('分组内文件合计超过 4 MiB');
    if (file.type === 'vci') {
      try { vci.push({ name: file.name, trace: parseVciTrace(file.text) }); }
      catch (error) { throw new Error(`「${file.name}」：${error.message}`); }
    } else {
      if (file.type !== undefined) throw new Error(`「${file.name}」的文件类型无效`);
      if (!legacyHeader.test(file.text)) throw new Error(`「${file.name}」缺少 [BASIC SETTING] 工装文件头`);
      tooling.push(file);
    }
  }
  if (tooling.length && (matchType !== 'hex' || responseTypes.some((type) => type !== 'hex'))) {
    throw new Error('工装文本分组需要使用 Hex 匹配及响应');
  }
  if ((tooling.length || activeFile !== undefined) && !tooling.some(({ name }) => name === activeFile)) {
    throw new Error('请选择分组中用于回包的工装文本');
  }
  return { tooling, vci };
}

function projectGroup(root, visitGroup = () => {}) {
  const rules = [];
  const files = [];
  let hasFiles = false;
  function visit(group, level) {
    if (level > mockGroupDepthLimit) throw new Error(`分组最多支持 ${mockGroupDepthLimit} 级`);
    visitGroup();
    if (typeof group?.name !== 'string' || !group.name.trim() || group.name.length > 64) throw new Error('分组名称必须为 1–64 个字符');
    if (level > 1 && ['matchType', 'responseTypes', 'activeFile', 'projectSettings'].some((key) => Object.hasOwn(group, key))) {
      throw new Error('子分组必须继承一级分组的匹配方式、响应格式、当前工装文本和项目协议');
    }
    if (!Array.isArray(group.rules)) throw new Error('分组需要 rules 数组');
    if (rules.length + group.rules.length > mockRuleLimit) throw new Error(`最多 ${mockRuleLimit} 条规则`);
    rules.push(...group.rules);
    if (group.files !== undefined) {
      if (!Array.isArray(group.files) || !group.files.length || files.length + group.files.length > 32) {
        throw new Error('每个一级分组和其子分组合计最多 32 个文件');
      }
      hasFiles = true;
      files.push(...group.files);
    }
    if (group.children !== undefined) {
      if (!Array.isArray(group.children)) throw new Error('子分组需要 children 数组');
      for (const child of group.children) visit(child, level + 1);
    }
  }
  visit(root, 1);
  const { name, matchType, responseTypes, activeFile } = root;
  return { name, matchType, responseTypes, rules, files: hasFiles ? files : undefined, activeFile };
}

export function projectSettingsConfig({ project, protocol, scenario, ecu }) {
  return { project, protocol, scenario, ecu: ecu?.config };
}

function compileGroupSettings(base, overrides) {
  if (!overrides || typeof overrides !== 'object' || Array.isArray(overrides)) {
    throw new Error('一级分组的 projectSettings 需要为对象');
  }
  return compileProject({ ...base, ...overrides, project: { ...base.project, ...overrides.project },
    scenario: { ...base.scenario, ...overrides.scenario }, ecu: overrides.ecu === null ? undefined : overrides.ecu ?? base.ecu });
}

function mockOptions({ codec }) {
  return { maxPayloadBytes: codec.requestBodyLimit, maxResponsePayloadBytes: codec.responseBodyLimit,
    maxSourceLength: mockConfigLimit, allowEmpty: codec.framed };
}

function compileMatchers(settings, matchers) {
  const entries = matchers.flatMap((matcher) => matcher.entries);
  return { ...settings, entries, count: entries.length,
    createSession: (options = settings.scenario) => createScenario(entries, options),
    match(bytes) {
      for (const matcher of matchers) {
        const result = matcher.match(bytes);
        if (result) return result;
      }
      return null;
    },
  };
}

export function compileDesktopMock(source) {
  if (typeof source !== 'string' || Buffer.byteLength(source) > mockConfigLimit) throw new Error('Mock 配置超过大小限制');
  let data;
  try { data = JSON.parse(source); }
  catch (error) { throw new Error(`Mock JSON 格式错误：${error.message}`); }
  const base = compileProject(Array.isArray(data) ? {} : data ?? {});
  const baseOptions = mockOptions(base);
  if (!Array.isArray(data?.groups)) {
    const rules = compileMock(source, baseOptions);
    const { groups } = groupMock(source, baseOptions);
    return { ...compileMatchers(base, [rules]), groups, projects: [] };
  }
  const { groups } = data;
  let groupCount = 0;
  let ruleCount = 0;
  const sharedMatchers = [];
  const tooling = [];
  const vciTraces = new Map();
  const projects = groups.map((root, index) => {
    const group = projectGroup(root, () => {
      if (++groupCount > mockRuleLimit) throw new Error(`最多 ${mockRuleLimit} 个分组`);
    });
    ruleCount += group.rules.length;
    if (ruleCount > mockRuleLimit) throw new Error(`最多 ${mockRuleLimit} 条规则`);
    const scoped = Object.hasOwn(root, 'projectSettings');
    try {
      const settings = scoped ? compileGroupSettings(data, root.projectSettings) : base;
      const options = scoped ? mockOptions(settings) : baseOptions;
      const { files, activeFile, ...manual } = group;
      const matchers = [compileMock(JSON.stringify({ groups: [manual] }), options)];
      if (files) {
        const validated = validateFiles(group);
        if (validated.tooling.length) {
          // A desktop save adds a version even when the user only toggles Mock.
          if (data.version === undefined && settings.scenario.mode !== 'sequence') {
            for (const file of validated.tooling) file.toolingMode = 'legacy';
          }
          const file = validated.tooling.find(({ name }) => name === activeFile);
          const strict = settings.scenario.mode === 'sequence' || (data.version === 2 && file.toolingMode !== 'legacy');
          const active = compileTooling(file, options, strict);
          matchers.push(active);
          const { name, count, skipped, duplicate, conflict } = active;
          tooling.push({ name, count, skipped, duplicate, conflict });
        }
        for (const { name, trace } of validated.vci) {
          const id = JSON.stringify([index, group.name, name]);
          vciTraces.set(id, { name, group: group.name, trace });
        }
      }
      if (scoped) root.projectSettings = { ...projectSettingsConfig(settings), ecu: settings.ecu?.config ?? null };
      else sharedMatchers.push(...matchers);
      return { ...compileMatchers(settings, matchers), group: group.name, id: String(index), scoped };
    } catch (error) {
      throw new Error(`「${group.name}」：${error.message}`);
    }
  });
  return { ...compileMatchers(base, sharedMatchers), groups, projects, tooling, vciTraces };
}

function importGroupFiles(target, files, path, vci) {
  if (!Array.isArray(files) || !files.length || files.length > 32) throw new Error('请选择 1–32 个文本文件');
  const root = projectGroup(target);
  if (!Array.isArray(path) || path.length >= mockGroupDepthLimit ||
      path.some((index) => !Number.isInteger(index) || index < 0)) throw new Error('无效的子分组路径');
  const group = structuredClone(target);
  const destination = path.reduce((node, index) => node?.children?.[index], group);
  if (!destination) throw new Error('目标子分组不存在');
  const known = new Map((root.files ?? []).map((file) => [file.name, file]));
  const additions = [];
  let total = 0;
  for (const { name, data } of files) {
    total += data?.byteLength ?? 0;
    if (total > mockFileLimit) throw new Error('所选文件合计超过 4 MiB');
    let file;
    if (vci) {
      try { file = { name, type: 'vci', text: parseVciTrace(decodeVciTrace(data)).source }; }
      catch (error) { throw new Error(`「${name}」：${error.message}`); }
    } else {
      file = { name, text: decodeFile(data) };
    }
    if (known.has(name)) {
      const existing = known.get(name);
      if (file.text !== existing.text || file.type !== existing.type) throw new Error(`一级分组内已有同名文本「${name}」`);
      continue;
    }
    known.set(name, file);
    additions.push(file);
  }
  if (!additions.length) return { group: target, added: 0 };
  if (!vci) {
    if (root.rules.length && (root.matchType !== 'hex' || root.responseTypes.some((type) => type !== 'hex'))) {
      throw new Error('工装文本需要 Hex 匹配及响应的分组');
    }
    group.matchType = 'hex';
    if (!root.rules.length) group.responseTypes = ['hex'];
    group.activeFile ??= additions[0].name;
  }
  destination.files = [...(destination.files ?? []), ...additions];
  validateFiles(projectGroup(group));
  return { group, added: additions.length };
}

export function importToolingGroup(target, files, path = []) {
  return importGroupFiles(target, files, path, false);
}

export function importVciGroup(target, files, path = []) {
  return importGroupFiles(target, files, path, true);
}

function readGroupedText(text, { maxBytes = 512, maxResponseBytes = maxBytes, allowEmpty = false } = {}) {
  const lines = text.split(/\r\n|\n|\r/);
  const headers = lines.flatMap((line, index) => /^\s*Group\s*:/i.test(line) ? [index] : []);
  if (!headers.length) return null;
  if (lines.slice(0, headers[0]).some((line) => !/^\s*(?:[;#].*|\[COMMAND\])?\s*$/i.test(line))) {
    throw new Error('分组文件的规则必须位于 Group 下');
  }
  const groups = headers.map((start, index) => {
    const end = headers[index + 1] ?? lines.length;
    const rawName = lines[start].replace(/^\s*Group\s*:\s*/i, '').trim();
    let name;
    try { name = rawName.startsWith('"') ? JSON.parse(rawName) : rawName; }
    catch { throw new Error(`第 ${start + 1} 行的分组名称格式无效`); }
    const match = /^\s*Match\s*:\s*(TEXT|HEX|JSON)\s*$/i.exec(lines[start + 1] ?? '');
    const response = /^\s*Response\s*:\s*((?:TEXT|HEX)(?:[\t ]+(?:TEXT|HEX))*)\s*$/i.exec(lines[start + 2] ?? '');
    if (!match || !response || start + 2 >= end) throw new Error(`第 ${start + 1} 行的 Group 后需要 Match 和 Response`);
    const group = { name, matchType: match[1].toLowerCase(), responseTypes: response[1].toLowerCase().split(/\s+/) };
    const { rules } = readText(lines.slice(start + 3, end).join('\n'), { group, lineOffset: start + 3, maxBytes, maxResponseBytes, allowEmpty });
    return { ...group, rules: rules.map(({ match, responses, ...metadata }) => ({ ...metadata, request: match.value, responses: responses.map(({ value }) => value) })) };
  });
  return { groups };
}

export function importMock(format, data, name = '工装文本.txt', context = {}) {
  const limit = format === 'json' ? mockConfigLimit : mockFileLimit;
  const text = (typeof data === 'string' ? data : decodeFile(data, limit)).replace(/^\ufeff/, '');
  if (text.length > limit) throw new Error('规则文件超过大小限制');
  if (format === 'json') {
    const parsed = JSON.parse(text);
    const compiled = compileDesktopMock(text);
    const settings = Array.isArray(parsed) ? {} : Object.fromEntries(settingsKeys.filter((key) => parsed[key] !== undefined).map((key) => [key, parsed[key]]));
    if (compiled.ecu && !settings.protocol) settings.protocol = compiled.protocol;
    return { source: text, groups: compiled.groups, settings, defaults: projectSettingsConfig(compiled), format };
  }
  if (format !== 'text') throw new Error('规则文件格式无效');
  if (legacyHeader.test(text)) {
    const groups = [{ name: '工装文本', matchType: 'hex', responseTypes: ['hex'], rules: [], files: [{ name, text }], activeFile: name }];
    const source = JSON.stringify({ ...context, groups });
    const { tooling: [profile] } = compileDesktopMock(source);
    const warning = `已保留完整工装文本，可回放 ${profile.count} 条静态请求。`;
    return { source, groups, format: 'json', warning };
  }
  if (text.length > mockSourceLimit && context.version !== 2) throw new Error('Mock 规则文本太长');
  const codec = compileProject(context).codec;
  const options = { maxPayloadBytes: codec.requestBodyLimit, maxResponsePayloadBytes: codec.responseBodyLimit,
    maxSourceLength: mockConfigLimit, allowEmpty: codec.framed };
  const limits = { maxBytes: options.maxPayloadBytes, maxResponseBytes: options.maxResponsePayloadBytes, allowEmpty: options.allowEmpty };
  const grouped = readGroupedText(text, limits);
  if (grouped) {
    const source = JSON.stringify({ ...context, ...grouped });
    compileMock(source, options);
    return { source, ...grouped, format };
  }
  const { rules } = readText(text, limits);
  const source = JSON.stringify(rules);
  compileMock(source, options);
  const groupedRules = groupMock(source, options);
  return { source: Object.keys(context).length ? JSON.stringify({ ...context, ...groupedRules }) : source, ...groupedRules, format };
}

export function exportMock(format, source, { bodyOnly = false } = {}) {
  const { tooling, groups, vciTraces } = compileDesktopMock(source);
  const nested = groups.some(({ children }) => children?.length);
  const hasFiles = tooling?.length || vciTraces?.size;
  const hasGroupSettings = groups.some(({ projectSettings }) => projectSettings);
  const rules = JSON.parse(source);
  if (format === 'json') {
    const formatted = JSON.stringify(rules, null, 2);
    const limit = hasFiles || nested || hasGroupSettings || rules.version === 2 ? mockConfigLimit : mockSourceLimit;
    return Buffer.byteLength(formatted) <= limit ? formatted : source;
  }
  if (format !== 'text') throw new Error('规则文件格式无效');
  if (hasGroupSettings && (!bodyOnly || groups.length !== 1)) throw new Error('含一级分组项目协议的配置请使用 JSON 备份');
  if (!bodyOnly && !Array.isArray(rules) && settingsKeys.slice(1).some((key) => rules[key] !== undefined)) throw new Error('包含项目、协议、场景或 ECU 设置，请使用 JSON 备份');
  if (rules.ecu && !groups.length) throw new Error('此项目只有 ECU 配置，请使用 JSON 备份');
  if (hasFiles) throw new Error('含工装文本或 VCI 日志的分组请使用 JSON 备份');
  if (nested) throw new Error('含子分组的配置请使用 JSON 备份');
  if (!Array.isArray(rules)) {
    const encodeValue = (type, value) => type === 'hex' ? value.trim().replace(/\s+/g, ' ') : JSON.stringify(value);
    const lines = ['[COMMAND]'];
    for (const group of rules.groups) {
      lines.push('', `Group: ${JSON.stringify(group.name)}`, `Match: ${group.matchType.toUpperCase()}`,
        `Response: ${group.responseTypes.join(' ').toUpperCase()}`);
      for (const rule of group.rules) {
        lines.push('', `Name: ${JSON.stringify(rule.name)}`, `Req: ${encodeValue(group.matchType, rule.request)}`);
        for (const [key, label] of [['when', 'State'], ['nextState', 'NextState'], ['delayMs', 'Delay'], ['noResponse', 'NoResponse']]) {
          if (rule[key] !== undefined) lines.push(`${label}: ${rule[key]}`);
        }
        rule.responses.forEach((value, index) => lines.push(`Ans: ${encodeValue(responseTypeAt(group.responseTypes, index), value)}`));
      }
    }
    return [...lines, ''].join('\n');
  }
  const encode = ({ type, value }) => `${type.toUpperCase()} ${type === 'hex' ? value.replace(/\s+/g, ' ').trim() : JSON.stringify(value)}`;
  return ['[COMMAND]', ...rules.map(({ name, match, response, responses }) =>
    ['', `Name: ${JSON.stringify(name)}`, `Req: ${encode(match)}`, ...(responses ?? [response]).map((item) => `Ans: ${encode(item)}`)].join('\n')), ''].join('\n');
}
