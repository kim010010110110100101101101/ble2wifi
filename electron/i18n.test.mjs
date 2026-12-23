import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { createActions } from './actions.mjs';
import { createIpcHandlers } from './ipc.mjs';
import {
  enMessages, getLanguage, localizeActionValue, localizeDeviceLibrary, localizeError,
  localizeErrorMessage, localizeMockConfig, localizeSnapshot, normalizeLanguage, setLanguage, translate,
  unsavedChangesDialog,
} from './i18n.mjs';

const electronDir = dirname(fileURLToPath(import.meta.url));
const script = [
  "import { getLanguage, translate } from './i18n.mjs';",
  "process.stdout.write(JSON.stringify({ language: getLanguage(), translated: translate('设备不存在或已被删除') }));",
].join('\n');

function runProbe(env) {
  return JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e', script], {
    cwd: electronDir, encoding: 'utf8', env,
  }));
}

test('defaults to English without BLE2WIFI_LANG and switches to Chinese with the env var', () => {
  const clean = { ...process.env };
  delete clean.BLE2WIFI_LANG;
  const english = runProbe(clean);
  assert.equal(english.language, 'en');
  assert.equal(english.translated, 'The device does not exist or has already been deleted');
  const chinese = runProbe({ ...clean, BLE2WIFI_LANG: 'zh-CN' });
  assert.equal(chinese.language, 'zh-CN');
  assert.equal(chinese.translated, '设备不存在或已被删除');
  const short = runProbe({ ...clean, BLE2WIFI_LANG: 'zh' });
  assert.equal(short.language, 'zh-CN');
  assert.equal(normalizeLanguage('en-US'), 'en');
  assert.throws(() => normalizeLanguage('fr'), /Unsupported language/);
});

test('setLanguage switches the runtime language at the IPC boundary and restores zh-CN', () => {
  try {
    setLanguage('zh-CN');
    assert.equal(getLanguage(), 'zh-CN');
    assert.equal(translate('设备不存在或已被删除'), '设备不存在或已被删除');
    assert.equal(setLanguage('en'), 'en');
    assert.equal(getLanguage(), 'en');
    assert.equal(translate('设备不存在或已被删除'), 'The device does not exist or has already been deleted');
    assert.equal(translate('设备不存在或已被删除', 'zh-CN'), '设备不存在或已被删除');
    assert.equal(setLanguage('zh'), 'zh-CN');
    assert.equal(translate('设备不存在或已被删除'), '设备不存在或已被删除');
    assert.equal(setLanguage('en-US'), 'en');
    assert.throws(() => setLanguage('fr'), /Unsupported language/);
    assert.equal(getLanguage(), 'en');
  } finally {
    setLanguage('zh-CN');
  }
});

test('localizeError translates only the message and preserves code, gattStatus and name', () => {
  const source = Object.assign(new Error('设备不存在或已被删除'), { code: 'ENOENT', gattStatus: 133, status: 404 });
  const english = localizeError(source, 'en');
  assert.notEqual(english, source);
  assert.equal(english.message, 'The device does not exist or has already been deleted');
  assert.equal(english.code, 'ENOENT');
  assert.equal(english.gattStatus, 133);
  assert.equal(english.status, 404);
  assert.equal(source.message, '设备不存在或已被删除');
  assert.equal(localizeErrorMessage(source, 'en'), 'The device does not exist or has already been deleted');
  assert.equal(localizeErrorMessage(source, 'zh-CN'), '设备不存在或已被删除');
  assert.equal(localizeErrorMessage('设备不存在或已被删除', 'en'), 'The device does not exist or has already been deleted');
  assert.equal(localizeError(undefined, 'en'), undefined);
  assert.equal(localizeErrorMessage(null, 'en'), '');
  const named = Object.assign(new TypeError('设备库数据无效'), { code: 'EINVAL' });
  assert.equal(localizeError(named, 'en').name, 'TypeError');
  assert.equal(localizeError(named, 'en').code, 'EINVAL');
});

test('translates Electron action diagnostics and interpolated templates to natural English', () => {
  const cases = [
    ['设备不存在或已被删除', 'The device does not exist or has already been deleted'],
    ['所选设备不存在：custom.missing', 'Selected device does not exist: custom.missing'],
    ['设备 ID 已存在：custom.one', 'Device ID already exists: custom.one'],
    ['规则 · 第 3 行', 'Rule · line 3'],
    ['第 2 行的 Req 缺少 Ans', 'Line 2: Req is missing Ans'],
    ['第 3 行：Mock JSON 格式错误：Unexpected token', 'Line 3: Invalid Mock JSON: Unexpected token'],
    ['单条规则最多 8 条响应', 'A rule can have at most 8 responses'],
    ['分组最多支持 8 级', 'Groups support at most 8 levels'],
    ['最多 512 条规则', 'At most 512 rules'],
    ['最多 512 个分组', 'At most 512 groups'],
    ['第 4 行的分组名称格式无效', 'Invalid group name format on line 4'],
    ['第 4 行的 Group 后需要 Match 和 Response', 'The Group on line 4 must be followed by Match and Response'],
    ['「foo」：设备库数据无效', '"foo": Invalid device library data'],
    ['「foo.txt」缺少文本内容', '"foo.txt" is missing text content'],
    ['「foo.txt」的文件类型无效', '"foo.txt" has an invalid file type'],
    ['「foo.txt」缺少 [BASIC SETTING] 工装文件头', '"foo.txt" is missing the [BASIC SETTING] tooling file header'],
    ['一级分组内已有同名文本「foo.txt」', 'The root group already contains a text named "foo.txt"'],
    ['「foo」有 2 处无法解析的指令，顺序场景不能跳过；请检查动态控制标记或 Req/Ans 格式',
      '"foo" has 2 unparseable instructions that cannot be skipped in sequence mode; check dynamic control markers or Req/Ans formatting'],
    ['已保留完整工装文本，可回放 6 条静态请求。', 'Kept the complete tooling text; 6 static requests can be replayed.'],
    ['规则文件必须为 1 字节至 4 MiB', 'The rules file must be between 1 byte and 4 MiB'],
    ['License 校验 21 18 02 · 序号 05 · 526 B · 无校验应答', 'License check 21 18 02 · seq 05 · 526 B · no checksum response'],
    ['12 B 指令体', '12 B command body'],
    ['设备状态手动更新', 'Device state updated manually'],
    ['Enable and save it in Mock management', 'Enable and save it in Mock management'],
  ];
  for (const [source, expected] of cases) assert.equal(translate(source, 'en'), expected, source);
  assert.ok(Object.keys(enMessages).length > 80, 'the Electron catalog is populated');
  assert.match(enMessages['设备不存在或已被删除'], /^[A-Z]/);
});

test('localizeSnapshot translates only diagnostic fields and keeps names, profiles and user content', () => {
  const snapshot = {
    deviceWarning: '未能加载设备库：设备库文件不是有效的 JSON。自定义设备未启用，内置设备仍可用。',
    history: { warning: '无法读取本机请求历史', count: 1 },
    devices: [{ id: 'custom.x', name: '设备状态', profile: { description: '设备状态', address: '02:00:00:00:00:42' } }],
    traffic: [
      { action: 'state.change', summary: '设备状态手动更新', value: 'vXNlcg==' },
      { action: 'mock.hit', summary: '二进制握手', rule: '二进制握手' },
      { action: 'mock.miss', summary: '未能加载设备库（未命中）', fallback: '未命中' },
      { action: 'protocol.request', summary: '12 B 指令体', packet: { body: 'AA' } },
    ],
  };
  const english = localizeSnapshot(snapshot, 'en');
  assert.equal(english.deviceWarning, 'Could not load the device library: The device library file is not valid JSON. Custom devices are disabled; built-in devices are still available.');
  assert.equal(english.history.warning, 'Could not read local request history');
  assert.equal(english.history.count, 1);
  assert.deepEqual(english.devices, snapshot.devices);
  assert.equal(english.devices[0].name, '设备状态');
  assert.equal(english.devices[0].profile.description, '设备状态');
  assert.equal(english.traffic[0].summary, 'Device state updated manually');
  assert.equal(english.traffic[1].summary, '二进制握手');
  assert.equal(english.traffic[1].rule, '二进制握手');
  assert.equal(english.traffic[2].fallback, '未命中');
  assert.equal(english.traffic[3].summary, '12 B command body');
  assert.equal(snapshot.deviceWarning, '未能加载设备库：设备库文件不是有效的 JSON。自定义设备未启用，内置设备仍可用。');
  assert.equal(localizeSnapshot(snapshot, 'zh-CN').deviceWarning, snapshot.deviceWarning);
  assert.equal(localizeSnapshot(snapshot, 'zh-CN').traffic[0].summary, '设备状态手动更新');
});

test('localizeActionValue translates mockConfig, deviceLibrary and importMock warnings only', () => {
  const warning = '未能加载已保存的 Mock 规则。Mock 未启用。';
  const config = { enabled: false, groups: [], warning };
  assert.equal(localizeMockConfig(config, 'en').warning, 'Could not load the saved Mock rules. Mock is disabled.');
  assert.equal(config.warning, warning);
  assert.deepEqual(localizeActionValue('snapshot', { ok: true }, 'en'), { ok: true });
  assert.equal(localizeActionValue('mockConfig', config, 'en').warning, 'Could not load the saved Mock rules. Mock is disabled.');
  const library = { devices: [{ name: '设备状态' }], warning: '无法读取设备库文件' };
  assert.equal(localizeDeviceLibrary(library, 'en').warning, 'Could not read the device library file');
  assert.equal(localizeActionValue('deviceLibrary', library, 'en').devices[0].name, '设备状态');
  const imported = { source: '{}', groups: [], format: 'json', warning: '已保留完整工装文本，可回放 6 条静态请求。' };
  assert.equal(localizeActionValue('importMock', imported, 'en').warning, 'Kept the complete tooling text; 6 static requests can be replayed.');
  assert.equal(localizeActionValue('importMock', imported, 'zh-CN').warning, imported.warning);
});

test('IPC setLanguage uses the trusted sender path, updates the backend and localizes later errors', async () => {
  try {
    setLanguage('zh-CN');
    const pageHref = 'file:///app/ui/index.html';
    const mainFrame = { url: pageHref };
    const webContents = { mainFrame };
    const window = { webContents };
    const trusted = { sender: webContents, senderFrame: mainFrame };
    const foreign = { sender: {}, senderFrame: { url: pageHref } };
    const changes = [];
    const actions = {
      ...createActions({ bridge: {}, onChange: () => changes.push('change') }),
      fail: () => {
        const error = new Error('设备不存在或已被删除');
        error.code = 'ENOENT';
        error.gattStatus = 133;
        throw error;
      },
    };
    const snapshot = { endpoint: null, deviceWarning: null, history: { warning: null } };
    const handlers = createIpcHandlers({ actions, snapshot: () => snapshot, getWindow: () => window, pageHref });
    assert.equal(typeof handlers.setLanguage, 'function');
    await assert.rejects(() => handlers.setLanguage(foreign, 'en'), /Invalid IPC source/);
    assert.equal(getLanguage(), 'zh-CN');
    const switched = await handlers.setLanguage(trusted, 'en');
    assert.equal(switched.error, undefined);
    assert.equal(switched.value, 'en');
    assert.deepEqual(switched.state, snapshot);
    assert.equal(getLanguage(), 'en');
    assert.equal(changes.length, 1);
    const failedEnglish = await handlers.fail(trusted);
    assert.equal(failedEnglish.error, 'The device does not exist or has already been deleted');
    assert.deepEqual(failedEnglish.state, snapshot);
    const backToChinese = await handlers.setLanguage(trusted, 'zh-CN');
    assert.equal(backToChinese.value, 'zh-CN');
    assert.equal((await handlers.fail(trusted)).error, '设备不存在或已被删除');
    const invalid = await handlers.setLanguage(trusted, 'fr');
    assert.match(invalid.error, /Unsupported language/);
    assert.equal(getLanguage(), 'zh-CN');
  } finally {
    setLanguage('zh-CN');
  }
});

test('preload exposes setLanguage and main uses the shared validated IPC boundary', () => {
  const preload = readFileSync(join(electronDir, 'preload.cjs'), 'utf8');
  const main = readFileSync(join(electronDir, 'main.mjs'), 'utf8');
  assert.match(preload, /setLanguage:\s*call\('setLanguage'\)/);
  assert.match(main, /createIpcHandlers/);
  assert.match(main, /ipcMain\.handle\(`bridge:\$\{name\}`, handler\)/);
  assert.match(main, /localizeSnapshot\(/);
  assert.match(main, /unsavedChangesDialog\(\)/);
});

test('native unsaved-changes dialog and save dialog labels follow the current language', async () => {
  try {
    setLanguage('en');
    const english = unsavedChangesDialog();
    assert.deepEqual(english.buttons, ['Keep editing', 'Discard changes']);
    assert.equal(english.message, 'Unsaved changes');
    assert.equal(english.detail, 'Closing the window will discard unsaved Mock or device draft changes.');
    const seen = [];
    const actions = createActions({ bridge: {}, showSaveDialog: async (options) => { seen.push(options); return { canceled: true }; } });
    await actions.saveMockFile('json', JSON.stringify({ groups: [] }));
    assert.equal(seen.at(-1).title, 'Export Mock rules');
    assert.equal(seen.at(-1).filters[0].name, 'Mock rules');
    setLanguage('zh-CN');
    const chinese = unsavedChangesDialog();
    assert.deepEqual(chinese.buttons, ['继续编辑', '放弃更改']);
    assert.equal(chinese.message, '有未保存的更改');
    assert.equal(chinese.detail, '关闭窗口会丢弃尚未保存的 Mock 或设备草稿更改。');
    await actions.saveMockFile('json', JSON.stringify({ groups: [] }));
    assert.equal(seen.at(-1).title, '导出 Mock 规则');
    assert.equal(seen.at(-1).filters[0].name, 'Mock 规则');
  } finally {
    setLanguage('zh-CN');
  }
});
