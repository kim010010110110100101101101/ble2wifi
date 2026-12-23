import { test, expect } from '@playwright/test';
import { LANGUAGE_STORAGE_KEY } from './language.mjs';

// Browser-level checks for the renderer language contract. No init script sets the language
// here: each test starts from a fresh context, so the stored preference starts empty.
test.beforeEach(async ({ page, request }) => {
  await request.post('/__test/reset');
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => { if (message.type() === 'error') errors.push(message.text()); });
  page.on('dialog', (dialog) => dialog.accept());
  page.__errors = errors;
});
test.afterEach(async ({ page }) => { expect(page.__errors).toEqual([]); });

test('defaults to English with html lang=en, English title, navigation and dynamic labels', async ({ page }) => {
  await page.goto('/ui/index.html');
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');
  await expect(page).toHaveTitle('BLE2WiFi · Workbench');
  await expect(page.locator('h1')).toHaveText('BLE2WiFi');
  await expect(page.locator('.workspace')).toHaveText('Workbench');
  await expect(page.locator('#status')).toHaveText('Not listening');
  for (const name of ['Workbench', 'Mock', 'Devices', 'History']) {
    await expect(page.getByRole('button', { name, exact: true })).toBeVisible();
  }
  await expect(page.getByRole('navigation', { name: 'Workspace' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Message stream', exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Simulated peripheral', exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Manual notification', exact: true })).toBeVisible();
  await expect(page.locator('#listener-profile option')).toHaveText([
    'Project protocol simulation', 'Generic device simulation', 'Raw bytes / Echo',
  ]);
  await expect(page.locator('#traffic-count')).toHaveText('0 frames');
  await expect(page.locator('#traffic-empty')).toHaveText('No records yet');
  await expect(page.locator('#frame-json')).toHaveText('No message selected');
  await expect(page.locator('#online')).toHaveText('0 online');
  await expect(page.locator('#notify-data-label')).toHaveText('Response command body (auto-encapsulated)');
  await expect(page.locator('#project-summary')).toContainText('0 command-body rules');
  await expect(page.locator('#project-summary')).toContainText('Enable and save it in Mock management');
  await expect(page.locator('#language-switch')).toBeVisible();
  await expect(page.locator('#language-english')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('#language-chinese')).toHaveAttribute('aria-pressed', 'false');
  expect(await page.evaluate((key) => localStorage.getItem(key), LANGUAGE_STORAGE_KEY)).toBeNull();

  // Visible static chrome and localizable attributes must carry no Chinese copy.
  const staticChrome = await page.evaluate(() => {
    const selector = '.masthead .identity, .masthead .pill, .navigation, #listener-form, .overview, #page-live .panel-header, .filters, .table-scroll thead, #page-live footer';
    return [...document.querySelectorAll(selector)].map((element) => element.innerText).join('\n');
  });
  expect(staticChrome).not.toMatch(/[\u4e00-\u9fff]/);
  const localizedAttributes = await page.evaluate(() => [...document.querySelectorAll('[placeholder], [aria-label], [title]')]
    .flatMap((element) => ['placeholder', 'aria-label', 'title'].map((name) => element.getAttribute(name)))
    .filter(Boolean).join('\n'));
  expect(localizedAttributes).not.toMatch(/[\u4e00-\u9fff]/);

  // Dynamic JS-rendered copy is English too before any switch.
  await page.getByRole('button', { name: 'Mock', exact: true }).click();
  await expect(page.locator('#mock-heading')).toHaveText('Rule editor');
  await expect(page.locator('#mock-json')).toHaveText('Rules file');
  await expect(page.locator('#mock-save-state')).toContainText('Matches in directory order and current state');
  await expect(page.locator('#mock-search')).toHaveAttribute('placeholder', 'Search groups or rules');
  await page.getByRole('button', { name: 'Devices', exact: true }).click();
  await expect(page.locator('#devices-catalog-heading')).toHaveText('Device library');
  await expect(page.locator('#device-builtin-list .device-entry[data-source="builtin"] .tag').first()).toHaveText('Built-in');
  await expect(page.locator('#device-kind')).toHaveText('Built-in · Read-only');
  await expect(page.locator('#device-save-state')).toContainText('Built-in device is read-only');
  await page.getByRole('button', { name: 'History', exact: true }).click();
  await expect(page.locator('#history-heading')).toHaveText('Request history');
  await expect(page.locator('#history-search')).toHaveAttribute('placeholder', 'Search text name, payload, or session');
  await expect(page.locator('#history-search')).toHaveAttribute('aria-label', 'Search history');
  await expect(page.locator('#history-empty')).toHaveText('No listening records yet');

  // The first-load default can immediately switch to Chinese and persist the choice.
  await page.locator('#language-chinese').click();
  await expect(page.locator('html')).toHaveAttribute('lang', 'zh-CN');
  await expect(page).toHaveTitle('BLE2WiFi · 联调台');
  await expect(page.locator('#history-heading')).toHaveText('请求历史');
  await expect(page.locator('#history-search')).toHaveAttribute('placeholder', '搜索文本名、载荷或会话');
  await expect(page.locator('#history-empty')).toHaveText('暂无监听记录');
  expect(await page.evaluate((key) => localStorage.getItem(key), LANGUAGE_STORAGE_KEY)).toBe('zh-CN');
});

test('masthead switch applies Simplified Chinese immediately without reload and persists the choice', async ({ page }) => {
  await page.goto('/ui/index.html');
  await page.evaluate(() => { window.__languageSwitchMarker = 'same document'; });
  await expect(page.locator('#language-chinese')).toHaveText('简体中文');
  await page.locator('#language-chinese').click();
  await expect(page.locator('html')).toHaveAttribute('lang', 'zh-CN');
  await expect(page).toHaveTitle('BLE2WiFi · 联调台');
  await expect(page.locator('.workspace')).toHaveText('联调台');
  await expect(page.locator('#status')).toHaveText('未监听');
  for (const name of ['联调台', 'Mock 管理', '设备库', '请求历史']) {
    await expect(page.getByRole('button', { name, exact: true })).toBeVisible();
  }
  await expect(page.getByRole('navigation', { name: '工作区' })).toBeVisible();
  await expect(page.getByRole('heading', { name: '消息流', exact: true })).toBeVisible();
  await expect(page.locator('#traffic-count')).toHaveText('0 帧');
  await expect(page.locator('#traffic-empty')).toHaveText('暂无记录');
  await expect(page.locator('#frame-json')).toHaveText('未选择消息');
  await expect(page.locator('#online')).toHaveText('0 在线');
  await expect(page.locator('#notify-data-label')).toHaveText('响应指令体（自动封装）');
  await expect(page.locator('#listener-profile option')).toHaveText([
    '项目指令体模拟', '通用设备模拟', '原始字节 / Echo',
  ]);
  await expect(page.locator('#project-summary')).toContainText('0 条指令体规则');
  await expect(page.locator('#language-chinese')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('#language-english')).toHaveAttribute('aria-pressed', 'false');
  expect(await page.evaluate((key) => localStorage.getItem(key), LANGUAGE_STORAGE_KEY)).toBe('zh-CN');

  // Still the same document: switching must not reload or navigate.
  expect(await page.evaluate(() => window.__languageSwitchMarker)).toBe('same document');

  // Dynamically rendered placeholders and empty states follow the switch, including pages not yet visited.
  await page.getByRole('button', { name: '请求历史', exact: true }).click();
  await expect(page.locator('#history-heading')).toHaveText('请求历史');
  await expect(page.locator('#history-search')).toHaveAttribute('placeholder', '搜索文本名、载荷或会话');
  await expect(page.locator('#history-search')).toHaveAttribute('aria-label', '搜索历史');
  await expect(page.locator('#history-empty')).toHaveText('暂无监听记录');
});

test('reload keeps the stored language and switching back restores English chrome', async ({ page }) => {
  await page.goto('/ui/index.html');
  await page.locator('#language-chinese').click();
  await expect(page.locator('html')).toHaveAttribute('lang', 'zh-CN');
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('lang', 'zh-CN');
  await expect(page).toHaveTitle('BLE2WiFi · 联调台');
  await expect(page.locator('.workspace')).toHaveText('联调台');
  await expect(page.locator('#status')).toHaveText('未监听');
  await expect(page.locator('#traffic-empty')).toHaveText('暂无记录');
  await expect(page.locator('#language-chinese')).toHaveAttribute('aria-pressed', 'true');
  expect(await page.evaluate((key) => localStorage.getItem(key), LANGUAGE_STORAGE_KEY)).toBe('zh-CN');

  await page.locator('#language-english').click();
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');
  await expect(page).toHaveTitle('BLE2WiFi · Workbench');
  await expect(page.locator('.workspace')).toHaveText('Workbench');
  await expect(page.locator('#status')).toHaveText('Not listening');
  await expect(page.locator('#traffic-empty')).toHaveText('No records yet');
  await expect(page.locator('#language-english')).toHaveAttribute('aria-pressed', 'true');
  expect(await page.evaluate((key) => localStorage.getItem(key), LANGUAGE_STORAGE_KEY)).toBe('en');
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');
  await expect(page).toHaveTitle('BLE2WiFi · Workbench');
  await expect(page.locator('#status')).toHaveText('Not listening');
  await expect(page.locator('#language-english')).toHaveAttribute('aria-pressed', 'true');
});

test('language switch re-renders dynamic Mock and Device content without reload', async ({ page }) => {
  await page.goto('/ui/index.html');
  await page.evaluate(() => { window.__dynamicSwitchMarker = 'kept'; });
  await page.getByRole('button', { name: 'Mock', exact: true }).click();
  await expect(page.locator('#page-mock')).toBeVisible();
  await expect(page.locator('#mock-heading')).toHaveText('Rule editor');
  await page.locator('#mock-add-group').click();
  await expect(page.locator('#mock-group-heading')).toHaveText('Group settings');
  await expect(page.locator('#mock-add-child')).toHaveText('Add subgroup');
  await expect(page.locator('#mock-save')).toHaveText('Save and apply');
  await expect(page.locator('#mock-save-state')).toContainText('Unsaved changes are marked in orange');
  await expect(page.locator('#mock-search')).toHaveAttribute('placeholder', 'Search groups or rules');
  await expect(page.locator('#mock-add-child')).toHaveAttribute('title', '');

  await page.locator('#language-chinese').click();
  await expect(page.locator('#mock-heading')).toHaveText('规则编辑');
  await expect(page.locator('#mock-group-heading')).toHaveText('分组设置');
  await expect(page.locator('#mock-add-child')).toHaveText('添加子分组');
  await expect(page.locator('#mock-save')).toHaveText('保存并应用');
  await expect(page.locator('#mock-revert')).toHaveText('撤销更改');
  await expect(page.locator('#mock-json')).toHaveText('规则文件');
  await expect(page.locator('#mock-save-state')).toHaveText('有未保存的更改，已用橙色标记。');
  await expect(page.locator('#mock-search')).toHaveAttribute('placeholder', '搜索分组或规则');
  await expect(page.locator('.workspace')).toHaveText('Mock 管理');
  await expect(page.locator('#mock-group-name')).toHaveAttribute('aria-description', '有未保存的更改');
  expect(await page.evaluate(() => window.__dynamicSwitchMarker)).toBe('kept');

  await page.getByRole('button', { name: '设备库', exact: true }).click();
  await expect(page.locator('#page-devices')).toBeVisible();
  await expect(page.locator('#devices-catalog-heading')).toHaveText('设备库');
  await expect(page.locator('#device-import-pack')).toHaveText('导入 Pack');
  await expect(page.locator('#device-builtin-list .device-entry[data-source="builtin"] .tag').first()).toHaveText('内置');
  await expect(page.locator('#device-kind')).toHaveText('内置 · 只读');
  await expect(page.locator('#device-gatt-count')).toContainText('个服务');
  await expect(page.locator('#device-save-state')).toContainText('内置设备只读');
  await expect(page.locator('.workspace')).toHaveText('设备库');

  await page.locator('#language-english').click();
  await expect(page.locator('#devices-catalog-heading')).toHaveText('Device library');
  await expect(page.locator('#device-import-pack')).toHaveText('Import Pack');
  await expect(page.locator('#device-builtin-list .device-entry[data-source="builtin"] .tag').first()).toHaveText('Built-in');
  await expect(page.locator('#device-kind')).toHaveText('Built-in · Read-only');
  await expect(page.locator('#device-gatt-count')).toContainText('service');
  await expect(page.locator('#device-save-state')).toContainText('Built-in device is read-only');
  await expect(page.locator('#device-save-state')).not.toContainText('内置');
  await expect(page.locator('.workspace')).toHaveText('Devices');
  expect(await page.evaluate(() => window.__dynamicSwitchMarker)).toBe('kept');
});

test('masthead switch syncs backend error messages through the browser bridge harness', async ({ page }) => {
  await page.goto('/ui/index.html');
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');
  await expect.poll(async () => (await page.evaluate(async () => (await window.bleBridge.deleteDevice('custom.missing')).error)))
    .toBe('The device does not exist or has already been deleted');

  await page.locator('#language-chinese').click();
  await expect(page.locator('html')).toHaveAttribute('lang', 'zh-CN');
  await expect.poll(async () => (await page.evaluate(async () => (await window.bleBridge.deleteDevice('custom.missing')).error)))
    .toBe('设备不存在或已被删除');

  await page.locator('#language-english').click();
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');
  await expect.poll(async () => (await page.evaluate(async () => (await window.bleBridge.setDeviceState({ battery: 91 })).error)))
    .toBe('Device state can only be updated while generic device simulation is running');
});
