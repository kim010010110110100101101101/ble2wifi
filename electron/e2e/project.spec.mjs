import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { once } from 'node:events';
import { WebSocket } from 'ws';
import { useChinese } from './language.mjs';

const fixture = JSON.parse(readFileSync(new URL('../project-vci-example.json', import.meta.url), 'utf8'));
const elm = JSON.parse(readFileSync(new URL('../project-elm327-example.json', import.meta.url), 'utf8'));
const smoke = readFileSync(new URL('../../ios/demo/vci-smoke.txt', import.meta.url), 'utf8').trim().split('\n').map((hex) => Buffer.from(hex, 'hex'));

async function mockPage(page) {
  await page.getByRole('button', { name: 'Mock 管理', exact: true }).click();
  await expect(page.locator('#mock-json')).toBeEnabled();
}
async function importProject(page, config = fixture) {
  await mockPage(page);
  await page.locator('#mock-json').click();
  await page.locator('#mock-source').fill(JSON.stringify(config, null, 2));
  await page.locator('#mock-json-apply').click();
  if (await page.locator('#mock-remove-dialog').isVisible()) await page.locator('#mock-confirm-action').click();
  await expect(page.locator('#mock-dialog')).not.toBeVisible();
  await page.locator('#mock-enabled').check();
  await page.locator('#mock-save').click();
  await expect(page.locator('#mock-feedback')).toContainText('已保存并应用');
}
async function settings(page) {
  const inherited = page.locator('#mock-root-settings');
  if (await inherited.isVisible()) await inherited.click();
  await page.locator('#project-settings').evaluate((element) => { element.open = true; });
}
async function backendConfig(page) {
  return page.evaluate(async () => (await window.bleBridge.mockConfig()).value);
}
async function unusedPort() {
  const server = createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  const port = server.address().port;
  await new Promise((resolve) => server.close(resolve));
  return port;
}
async function client(url) {
  const socket = new WebSocket(url);
  const pending = new Map(); const notifications = [];
  let sequence = 0;
  socket.on('message', (raw) => {
    const frame = JSON.parse(raw);
    if (frame.kind === 'result') { pending.get(frame.id)?.(frame); pending.delete(frame.id); }
    else if (frame.event === 'notification') notifications.push(Buffer.from(frame.value, 'base64'));
  });
  await once(socket, 'open');
  return { socket, notifications, async rpc(op, fields) {
    const id = String(++sequence);
    const received = new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error(`Missing reply: ${op}`)), 3000);
      pending.set(id, (frame) => { clearTimeout(timeout); resolve(frame); });
    });
    socket.send(JSON.stringify({ v: 1, kind: 'request', id, op, ...fields }));
    const frame = await received;
    expect(frame.ok, frame.error).toBe(true);
    return frame;
  } };
}

test.beforeEach(async ({ page, request }) => {
  await request.post('/__test/reset');
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => { if (message.type() === 'error') errors.push(message.text()); });
  page.on('dialog', (dialog) => dialog.accept());
  page.__errors = errors;
  await useChinese(page);
  await page.goto('/ui/index.html');
});
test.afterEach(async ({ page }) => { expect(page.__errors).toEqual([]); });

test('keeps the live frame preview in the viewport while long traffic and JSON scroll independently', async ({ page }) => {
  await page.setViewportSize({ width: 1320, height: 820 });
  const frame = page.locator('#frame-json');
  const table = page.locator('.table-scroll');
  const expectNoPageScroll = () => expect.poll(() => page.evaluate(() => {
    const root = document.scrollingElement;
    return { horizontal: root.scrollWidth - root.clientWidth, vertical: root.scrollHeight - root.clientHeight };
  })).toEqual({ horizontal: 0, vertical: 0 });

  await expect(frame).toBeInViewport({ ratio: 1 });
  await expectNoPageScroll();
  await page.locator('#listener-profile').selectOption('echo');
  await page.locator('#port').fill(String(await unusedPort()));
  await page.locator('#start').click();
  await expect(page.locator('#status')).toHaveText('监听中');
  const peer = await client(await page.locator('#endpoint').textContent());
  try {
    for (let index = 0; index < 12; index++) {
      await peer.rpc('scan.start', { scanId: `test-${index}`, serviceUuids: Array(24).fill('FFF0') });
    }
    await expect(table.getByRole('button', { name: 'scan.start', exact: true })).toHaveCount(12);
    await table.getByRole('button', { name: 'scan.start', exact: true }).first().click();
    await expect(frame).toContainText('"scanId": "test-11"');
    await expect(frame).toBeInViewport({ ratio: 1 });

    await frame.hover();
    await page.mouse.wheel(0, 120);
    await expect.poll(() => frame.evaluate((node) => node.scrollTop)).toBeGreaterThan(0);
    expect(await table.evaluate((node) => node.scrollTop)).toBe(0);

    await table.hover();
    await page.mouse.wheel(0, 120);
    await expect.poll(() => table.evaluate((node) => node.scrollTop)).toBeGreaterThan(0);
    await expect(frame).toBeInViewport({ ratio: 1 });
    await expectNoPageScroll();

    await page.setViewportSize({ width: 740, height: 590 });
    await expect(frame).toBeInViewport({ ratio: 1 });
    await expect(page.locator('#traffic-heading')).toBeInViewport({ ratio: 1 });
    await expectNoPageScroll();
  } finally { peer.socket.terminate(); }
});

test('fits all live panels and full project UUIDs at the desktop screenshot size', async ({ page }) => {
  await page.setViewportSize({ width: 1446, height: 807 });
  const config = structuredClone(fixture);
  const uuids = {
    serviceUuid: 'CAA00001-0000-45A2-B6BE-A4B88E65C100',
    writeCharacteristicUuid: 'CAA00002-0000-45A2-B6BE-A4B88E65C100',
    notifyCharacteristicUuid: 'CAA00003-0000-45A2-B6BE-A4B88E65C100',
  };
  config.groups[0].projectSettings = { project: { ...config.project, ...uuids }, protocol: config.protocol };
  await importProject(page, config);
  await page.getByRole('button', { name: '联调台', exact: true }).click();
  await page.locator('#port').fill(String(await unusedPort()));
  await page.locator('#start').click();
  await expect(page.locator('#status')).toHaveText('监听中');
  const peer = await client(await page.locator('#endpoint').textContent());
  try {
    for (let index = 0; index < 85; index++) {
      await peer.rpc('scan.start', { scanId: `scan-${index}`, serviceUuids: [uuids.serviceUuid] });
    }
  } finally { peer.socket.close(); }

  await expect(page.locator('#traffic-count')).toHaveText('250 帧');
  await expect(page.locator('#online')).toHaveText('0 在线');
  await expect(page.locator('#frame-json')).toBeInViewport({ ratio: 1 });
  await expect(page.locator('#notify')).toBeInViewport({ ratio: 1 });

  for (const [selector, uuid] of Object.entries({
    '#fixture-service': uuids.serviceUuid,
    '#fixture-write': uuids.writeCharacteristicUuid,
    '#fixture-notify': uuids.notifyCharacteristicUuid,
  })) {
    const value = page.locator(selector);
    await expect(value).toHaveText(uuid);
    expect(await value.evaluate((element) => {
      const text = document.createRange();
      text.selectNodeContents(element);
      const lines = text.getClientRects();
      return lines.length === 1 && lines[0].right <= element.getBoundingClientRect().right;
    })).toBe(true);
  }
});

test('keeps the independent Mock library marked on every page and opens the standard library', async ({ page }) => {
  const openStandard = page.getByRole('button', { name: '打开正式库' });
  await expect(openStandard).toBeHidden();
  let requested = 0;
  await page.route('**/rpc', async (route) => {
    const response = await route.fetch();
    const json = await response.json();
    if (route.request().postDataJSON().name === 'openStandardMockLibrary') requested++;
    json.state.isolatedMockLibrary = true;
    await route.fulfill({ response, json });
  });
  await page.reload();
  await mockPage(page);
  await expect(page.getByText('独立 Mock 库', { exact: true })).toBeVisible();
  await openStandard.click();
  await expect.poll(() => requested).toBe(1);
  await page.getByRole('button', { name: '请求历史' }).click();
  await expect(openStandard).toBeVisible();
});

test('imports a body-only project and previews header, payload and trailer independently', async ({ page }) => {
  await importProject(page);
  await page.getByRole('button', { name: 'VCI smoke first exchange', exact: true }).click();
  await expect(page.locator('#mock-match')).toHaveValue(fixture.groups[0].rules[0].request);
  await expect(page.locator('#mock-match')).toHaveAttribute('readonly', '');
  await settings(page);
  await page.locator('#protocol-sample').fill('12 34');
  await page.locator('#protocol-preview').click();
  await expect(page.locator('#protocol-result')).toContainText('Header: 55 AA F0 F8 00 05 00 21 01');
  await expect(page.locator('#protocol-result')).toContainText('Body:   12 34');
  await expect(page.locator('#protocol-result')).toContainText('End:');
  expect((await backendConfig(page)).groups[0].rules[0].request).toBe(fixture.groups[0].rules[0].request);
});

test('imports an ECU-only profile, previews generated data, and restores edited ECU configuration', async ({ page }) => {
  await importProject(page, elm);
  await settings(page);
  await page.getByText('ECU 模拟', { exact: true }).click();
  const field = page.locator('#project-ecu');
  const config = JSON.parse(await field.inputValue());
  config.voltage = 13.2;
  await field.fill(JSON.stringify(config));
  await page.locator('#mock-command').fill('ATRV');
  await page.locator('#mock-try').click();
  await expect(page.locator('#mock-result')).toContainText(/UTF-8: ATRV\s+13\.2V/);
  await page.locator('#mock-save').click();
  await expect(page.locator('#mock-feedback')).toContainText('已保存并应用');
  await page.reload();
  await mockPage(page);
  expect((await backendConfig(page)).ecu).toEqual(config);
});

test('Thinkcar adapter settings are scoped, validated and restored after restart', async ({ page, request }) => {
  const config = JSON.parse(readFileSync(new URL('../project-thinkcar-example.json', import.meta.url), 'utf8'));
  await importProject(page, config);
  await page.locator('[data-group="0"][data-rule="-1"]').click();
  await settings(page);
  const mode = page.getByLabel('Thinkcar 接头模拟');
  const license = page.getByLabel('License 模拟场景');
  await expect(mode).toHaveValue('off');
  await expect(license).toBeDisabled();
  await mode.selectOption('diag2');
  await expect(license).toBeEnabled();
  await license.selectOption('challenge');
  await page.locator('[data-group="1"][data-rule="-1"]').click();
  await expect(mode).toHaveValue('off');
  await page.locator('[data-group="0"][data-rule="-1"]').click();
  await expect(mode).toHaveValue('diag2');
  await expect(license).toHaveValue('challenge');
  await mode.selectOption('df51');
  await expect(license).toHaveValue('pass');
  await expect(license).toBeDisabled();
  await page.locator('#mock-save').click();
  await expect(page.locator('#mock-feedback')).toContainText('已保存并应用');
  await request.post('/__test/restart');
  await page.reload();
  await mockPage(page);
  await page.locator('[data-group="0"][data-rule="-1"]').click();
  await settings(page);
  await expect(mode).toHaveValue('df51');
  await expect(license).toHaveValue('pass');
  await page.locator('#mock-command').fill('21 18 02 02 11');
  await page.locator('#mock-encoding').selectOption('hex');
  await page.locator('#mock-try').click();
  await expect(page.locator('#mock-result')).toContainText('61 18 00');
});

test('Hex patterns can be edited, previewed and restored while fixed fields still reject mismatches', async ({ page, request }) => {
  const config = structuredClone(fixture);
  config.scenario.mode = 'rules';
  config.groups[0].rules = [
    { name: 'masked', request: '22 F1 90 00', responses: ['62 F1 90 00'] },
    { name: 'prefix', request: '2E F1 90 **', responses: ['6E F1 90'] },
  ];
  await importProject(page, config);
  await page.locator('[data-group="0"][data-rule="0"]').click();
  await expect(page.locator('#match-hint')).toContainText('??');
  await expect(page.locator('#match-hint')).toContainText('外层序号');
  await page.locator('#mock-edit-rule').click();
  await page.locator('#mock-match').fill('22 F1 90 ??');
  await page.locator('#mock-save').click();
  await expect(page.locator('#mock-feedback')).toContainText('已保存并应用');
  await request.post('/__test/restart');
  await page.reload();
  await mockPage(page);
  await page.locator('[data-group="0"][data-rule="0"]').click();
  await expect(page.locator('#mock-match')).toHaveValue('22 F1 90 ??');
  await page.locator('#mock-encoding').selectOption('hex');
  for (const [command, expected] of [['22 F1 90 A5', '命中：masked'], ['22 F1 91 A5', '未命中'], ['2E F1 90 01 02 03', '命中：prefix']]) {
    await page.locator('#mock-command').fill(command);
    await page.locator('#mock-try').click();
    await expect(page.locator('#mock-result')).toContainText(expected);
  }
});

test('tooling previews show binary responses as hex and keep readable UTF-8', async ({ page }) => {
  await importProject(page, { version: 2, groups: [{ name: 'CAN', matchType: 'hex', responseTypes: ['hex'], rules: [],
    activeFile: 'CAN_Double.txt', files: [{ name: 'CAN_Double.txt', text: '[BASIC SETTING]\n[COMMAND]\n' +
      'Req: 01\nAns: 03 01 00 00 30 80 00 00 00\nAns: 41 00 42\nReq: 02\nAns: E5 B7 B2 E8 BF 9E E6 8E A5' }] }] });
  await page.locator('#mock-encoding').selectOption('hex');
  const command = page.locator('#mock-command');
  const result = page.locator('#mock-result');
  await command.fill('01');
  await page.locator('#mock-try').click();
  await expect(result).toContainText('Hex: 03 01 00 00 30 80 00 00 00');
  await expect(result).toContainText('Hex: 41 00 42');
  await expect(result).not.toContainText('UTF-8:');
  await command.fill('02');
  await page.locator('#mock-try').click();
  await expect(result).toContainText('UTF-8: 已连接');
  await expect(result).toContainText('Hex: E5 B7 B2 E8 BF 9E E6 8E A5');
});

test('Mock marks changed fields and directory entries only until saved or reverted', async ({ page }) => {
  await importProject(page);
  const modified = 'data-mock-modified';
  const root = page.locator('[data-group="0"][data-rule="-1"]');
  const rule = page.locator('[data-group="0"][data-rule="0"]');
  const groupName = page.locator('#mock-group-name');
  const originalName = await groupName.inputValue();
  await groupName.fill('Edited group');
  await expect(groupName).toHaveAttribute(modified, '');
  await expect(root).toHaveAttribute(modified, '');
  await expect(rule).not.toHaveAttribute(modified);
  await groupName.fill(originalName);
  await expect(groupName).not.toHaveAttribute(modified);
  await expect(root).not.toHaveAttribute(modified);

  await rule.click();
  await page.locator('#mock-edit-rule').click();
  const request = page.locator('#mock-match');
  const response = page.locator('#mock-responses textarea').first();
  const delay = page.locator('#mock-rule-delay');
  const silent = page.locator('#mock-rule-silent');
  await delay.fill('200');
  await expect(delay).toHaveAttribute(modified, '');
  await delay.fill('0');
  await expect(delay).not.toHaveAttribute(modified);
  await silent.check();
  await expect(silent).toHaveAttribute(modified, '');
  await silent.uncheck();
  await expect(silent).not.toHaveAttribute(modified);
  await expect(response).toHaveValue(fixture.groups[0].rules[0].responses[0]);
  await expect(page.locator('#mock-save')).toBeDisabled();
  await response.fill('AB CD');
  await expect(response).toHaveAttribute(modified, '');
  await expect(request).not.toHaveAttribute(modified);
  await expect(rule).toHaveAttribute(modified, '');
  await settings(page);
  const writeMode = page.locator('#project-write-properties');
  await writeMode.selectOption('12');
  await expect(writeMode).toHaveAttribute(modified, '');
  await expect(page.locator('#project-settings > summary')).toHaveAttribute(modified, '');
  await expect(page.locator('#project-name')).not.toHaveAttribute(modified);
  await expect(rule).toHaveAttribute(modified, '');
  await page.locator('#mock-save').click();
  await expect(page.locator('#mock-feedback')).toContainText('已保存并应用');
  await expect(page.locator('#page-mock [data-mock-modified]')).toHaveCount(0);
  await rule.click();
  await expect(response).toHaveValue('AB CD');
  await expect(response).not.toHaveAttribute(modified);
  await settings(page);
  await writeMode.selectOption('8');
  await expect(writeMode).toHaveAttribute(modified, '');
  await page.locator('#mock-revert').click();
  await page.locator('#mock-confirm-action').click();
  await expect(writeMode).toHaveValue('12');
  await expect(page.locator('#page-mock [data-mock-modified]')).toHaveCount(0);
});

test('Mock marks only the affected tooling lines and clears them when the text is restored', async ({ page }) => {
  const savedText = '[BASIC SETTING]\r\n[COMMAND]\r\nReq: 01\r\nAns: 11\r\nReq: 02\r\nAns: 22\r\n';
  await importProject(page, { version: 2, groups: [{ name: 'CAN', matchType: 'hex', responseTypes: ['hex'], rules: [],
    activeFile: 'sample.txt', files: [{ name: 'sample.txt', text: savedText }] }] });
  const file = page.locator('[data-mock-kind="file"]');
  await file.click();
  await page.locator('#mock-edit-tooling').click();
  const editor = page.locator('#mock-tooling-text');
  const content = await editor.inputValue();
  await editor.fill(content.replace('Ans: 11', 'Ans: AB').replace('Ans: 22', 'Ans: CD'));
  await expect(editor).toHaveAttribute('data-mock-modified', '');
  await expect(editor).toHaveCSS('border-top-color', 'rgb(214, 139, 57)');
  await expect(file).toHaveAttribute('data-mock-modified', '');
  const lines = page.locator('#mock-tooling-lines [data-line]');
  await expect(lines).toHaveCount(2);
  await expect(lines.first()).toHaveAttribute('data-line', '4');
  await expect(lines.last()).toHaveAttribute('data-line', '6');
  await editor.fill(content.replace('Req: 02\nAns: 22\n', ''));
  await expect(lines).toHaveCount(1);
  await expect(lines.first()).toHaveAttribute('data-removed', '');
  await editor.fill(content);
  await expect(lines).toHaveCount(0);
  await expect(editor).not.toHaveAttribute('data-mock-modified');
  await expect(file).not.toHaveAttribute('data-mock-modified');
  await expect(page.locator('#mock-save')).toBeDisabled();
});

test('disabling and restoring the counter preserves message type, subcommand and field positions', async ({ page }) => {
  await importProject(page);
  await settings(page);
  const before = JSON.parse(await page.locator('#protocol-source').inputValue());
  await page.locator('#protocol-counter-bytes').selectOption('0');
  await page.locator('#protocol-counter-bytes').selectOption('1');
  const after = JSON.parse(await page.locator('#protocol-source').inputValue());
  expect(after.request).toEqual(before.request);
  expect(after.response).toEqual(before.response);
  await page.locator('#protocol-preview').click();
  await expect(page.locator('#protocol-result')).toBeVisible();
});

test('disabling and restoring a named checksum keeps range references valid', async ({ page }) => {
  const config = structuredClone(fixture);
  for (const direction of ['request', 'response']) {
    const field = config.protocol[direction].find((field) => field.type === 'checksum');
    field.name = 'tailCrc'; field.to = 'tailCrc';
  }
  await importProject(page, config);
  await settings(page);
  await page.locator('#protocol-checksum').selectOption('none');
  await page.locator('#protocol-checksum').selectOption('crc16');
  const after = JSON.parse(await page.locator('#protocol-source').inputValue());
  expect(after.request.at(-1).name).toBe('tailCrc');
  expect(after.request.at(-1).to).toBe('tailCrc');
  await page.locator('#protocol-preview').click();
  await expect(page.locator('#protocol-result')).toBeVisible();
});

test('toggling custom fields preserves names, asymmetric options and CRC parameters', async ({ page }) => {
  const config = structuredClone(fixture);
  for (const direction of ['request', 'response']) {
    const fields = config.protocol[direction];
    const length = fields.find((field) => field.type === 'length');
    length.name = 'packetLength';
    if (direction === 'response') length.endian = 'le';
    const counter = fields.find((field) => field.name === 'sequence');
    counter.name = direction === 'request' ? 'requestId' : 'replyId';
    if (direction === 'response') {
      counter.field = 'requestId';
      delete counter.initial; delete counter.step;
    }
    const check = fields.find((field) => field.type === 'checksum');
    Object.assign(check, { name: 'tailCrc', algorithm: 'crc16', polynomial: 0x8005, initial: 0xffff,
      xorOut: 0, reflectIn: true, reflectOut: true, endian: direction === 'request' ? 'le' : 'be' });
  }
  await importProject(page, config);
  await settings(page);
  const before = JSON.parse(await page.locator('#protocol-source').inputValue());
  await page.locator('#protocol-length-bytes').selectOption('0');
  await page.locator('#protocol-counter-bytes').selectOption('0');
  await page.locator('#protocol-checksum').selectOption('none');
  await page.locator('#protocol-counter-bytes').selectOption('1');
  await page.locator('#protocol-length-bytes').selectOption('2');
  await page.locator('#protocol-checksum').selectOption('crc16');
  expect(JSON.parse(await page.locator('#protocol-source').inputValue())).toEqual(before);
  await expect(page.locator('#protocol-polynomial')).toHaveValue('0x8005');
  await expect(page.locator('#protocol-reflect-in')).toBeChecked();
  await page.locator('#protocol-preview').click();
  await expect(page.locator('#protocol-result')).toBeVisible();
  await page.locator('#protocol-preset').selectOption('vciBody');
  await page.locator('#protocol-counter-bytes').selectOption('0');
  await page.locator('#protocol-counter-bytes').selectOption('1');
  const preset = JSON.parse(await page.locator('#protocol-source').inputValue());
  expect(preset.request.some((field) => field.name === 'requestId')).toBe(false);
  expect(preset.response.filter((field) => field.name === 'sequence')).toHaveLength(1);
});

test('CRC defaults displayed by the form agree with the compiler', async ({ page }) => {
  const config = structuredClone(fixture);
  for (const direction of ['request', 'response']) {
    config.protocol[direction].find((field) => field.type === 'checksum').algorithm = 'crc32';
  }
  await importProject(page, config);
  await settings(page);
  await expect(page.locator('#protocol-polynomial')).toHaveValue('0x4C11DB7');
  await expect(page.locator('#protocol-initial')).toHaveValue('0xFFFFFFFF');
  await expect(page.locator('#protocol-xor-out')).toHaveValue('0xFFFFFFFF');
  await expect(page.locator('#protocol-reflect-in')).toBeChecked();
  await expect(page.locator('#protocol-reflect-out')).toBeChecked();
  const before = JSON.parse(await page.locator('#protocol-source').inputValue());
  await page.locator('#protocol-checksum').selectOption('none');
  await page.locator('#protocol-checksum').selectOption('crc32');
  expect(JSON.parse(await page.locator('#protocol-source').inputValue())).toEqual(before);
});

test('returning from another page locks the silent-response control with the rule editor', async ({ page }) => {
  await importProject(page);
  await page.getByRole('button', { name: 'VCI smoke first exchange', exact: true }).click();
  await expect(page.locator('#mock-rule-silent')).toBeDisabled();
  await page.getByRole('button', { name: '修改', exact: true }).click();
  await expect(page.locator('#mock-rule-silent')).toBeEnabled();
  await page.getByRole('button', { name: '联调台', exact: true }).click();
  await mockPage(page);
  await expect(page.locator('#mock-rule-silent')).toBeDisabled();
  await expect(page.locator('#mock-match')).toHaveAttribute('readonly', '');
});

test('exports long response bodies as TXT through the production save action', async ({ page, request }) => {
  const config = structuredClone(fixture);
  config.groups[0].rules = [{ name: 'long', request: '01', responses: ['AB'.repeat(700)] }];
  await importProject(page, config);
  await page.locator('#mock-json').click();
  await page.locator('#mock-file-format').selectOption('text');
  await expect(page.locator('#mock-source')).toHaveValue(/Req: 01/);
  await expect(page.locator('#mock-source')).toHaveValue(new RegExp('AB'.repeat(700)));
  await page.locator('#mock-export').click();
  await expect(page.locator('#mock-json-feedback')).toContainText('已导出');
  const exported = await (await request.get('/__test/export')).json();
  const textResponse = exported.content.match(/^Ans:\s*(.*)$/m)[1];
  expect(Buffer.from(textResponse.replace(/\s/g, ''), 'hex')).toEqual(Buffer.alloc(700, 0xab));
});

test('edited body, checksum and project settings survive a backend restart', async ({ page, request }) => {
  await importProject(page);
  await page.getByRole('button', { name: 'VCI smoke first exchange', exact: true }).click();
  await page.getByRole('button', { name: '修改', exact: true }).click();
  await page.locator('#mock-match').fill('01 02 03');
  await page.locator('#mock-responses textarea').fill('10 20 30');
  await settings(page);
  await page.locator('#project-name').fill('Persistent project');
  await page.locator('#protocol-checksum').selectOption('sum8');
  await page.locator('#mock-save').click();
  await expect(page.locator('#mock-feedback')).toContainText('已保存并应用');
  const before = await backendConfig(page);
  await request.post('/__test/restart');
  await page.reload();
  await mockPage(page);
  const after = await backendConfig(page);
  expect(after.source).toBe(before.source);
  await settings(page);
  await expect(page.locator('#project-name')).toHaveValue('Persistent project');
  await expect(page.locator('#protocol-checksum')).toHaveValue('sum8');
  await page.getByRole('button', { name: 'VCI smoke first exchange', exact: true }).click();
  await expect(page.locator('#mock-match')).toHaveValue('01 02 03');
  await expect(page.locator('#mock-responses textarea')).toHaveValue('10 20 30');
});

test('a saved group delay applies to both ordinary rules and tooling responses', async ({ page, request }) => {
  await importProject(page, { version: 2, groups: [
    { name: 'Delayed', matchType: 'hex', responseTypes: ['hex'], rules: [{ name: 'Rule', request: '01', responses: ['11'] }],
      activeFile: 'sample.txt', files: [{ name: 'sample.txt', text: '[BASIC SETTING]\n[COMMAND]\nReq: 02\nAns: 22' }] },
    { name: 'Default', matchType: 'hex', responseTypes: ['hex'], rules: [{ name: 'Rule', request: '01', responses: ['33'] }] },
  ] });
  const selectGroup = (index) => page.locator(`[data-group="${index}"][data-rule="-1"]`).click();
  const min = page.getByLabel('最短回包延迟（毫秒）');
  const max = page.getByLabel('最长回包延迟（毫秒）');
  const save = page.locator('#mock-save');
  await selectGroup(0);
  await settings(page);
  await expect(min).toHaveValue('0');
  await expect(max).toHaveValue('0');
  await min.fill('100');
  await save.click();
  await expect(page.locator('#mock-feedback')).toContainText('最短不能大于最长');
  await max.fill('180');
  await save.click();
  await expect(page.locator('#mock-feedback')).toContainText('已保存并应用');

  await request.post('/__test/restart');
  await page.reload();
  await mockPage(page);
  await selectGroup(1);
  await settings(page);
  await expect(min).toHaveValue('0');
  await expect(max).toHaveValue('0');
  await selectGroup(0);
  await settings(page);
  await expect(min).toHaveValue('100');
  await expect(max).toHaveValue('180');

  await page.getByRole('button', { name: '联调台', exact: true }).click();
  await page.locator('#project-source').selectOption({ label: 'Delayed' });
  await page.locator('#port').fill(String(await unusedPort()));
  await page.locator('#start').click();
  await expect(page.locator('#status')).toHaveText('监听中');
  const peer = await client(await page.locator('#endpoint').textContent());
  try {
    const link = { connectionId: 'delay', serviceUuid: 'FFF0' };
    const address = await page.locator('#fixture-address').inputValue();
    await peer.rpc('connect', { connectionId: link.connectionId, address });
    await peer.rpc('subscribe', { ...link, characteristicUuid: 'FFF1', enabled: true });
    for (const [command, reply] of [['01', '11'], ['02', '22']]) {
      await peer.rpc('write', { ...link, characteristicUuid: 'FFF2', withResponse: false, value: Buffer.from(command, 'hex').toString('base64') });
      await expect.poll(() => Buffer.concat(peer.notifications).toString('hex')).toBe(reply);
      peer.notifications.length = 0;
      const traffic = await page.evaluate(async () => (await window.bleBridge.snapshot()).state.traffic);
      const sent = traffic.findLast(({ action }) => action === 'protocol.response');
      const received = traffic.findLast(({ action }) => action === 'protocol.request');
      expect(sent.timestamp - received.timestamp).toBeGreaterThanOrEqual(100);
    }
  } finally { peer.socket.terminate(); }
});

test('UI starts real WebSocket interaction, shows parsed history and protects running settings', async ({ page }) => {
  await importProject(page);
  await page.getByRole('button', { name: '联调台', exact: true }).click();
  await page.locator('#port').fill(String(await unusedPort()));
  await page.locator('#start').click();
  await expect(page.locator('#status')).toHaveText('监听中');
  const peer = await client(await page.locator('#endpoint').textContent());
  try {
    const link = { connectionId: 'acceptance', serviceUuid: 'FFF0' };
    await peer.rpc('connect', { connectionId: link.connectionId, address: fixture.project.address });
    await peer.rpc('subscribe', { ...link, characteristicUuid: 'FFF1', enabled: true });
    for (let offset = 0; offset < smoke[0].length; offset += 20) await peer.rpc('write', { ...link,
      characteristicUuid: 'FFF2', withResponse: false, value: smoke[0].subarray(offset, offset + 20).toString('base64') });
    await expect.poll(() => Buffer.concat(peer.notifications).toString('hex')).toBe(smoke[1].toString('hex'));
    await page.getByRole('button', { name: '请求历史', exact: true }).click();
    const frames = page.locator('#history-frames');
    const frameSearch = page.locator('#history-frame-search');
    const matchCount = page.locator('#history-frame-match-count');
    const labels = async () => [...new Set(await frames.locator('.history-frame-content > span').allTextContents())];
    const response = frames.locator('.history-frame').filter({
      has: page.getByRole('heading', { name: 'protocol.response', exact: true }),
    });
    await expect(response).toContainText('Header:');
    await expect(response).toContainText('Body:');
    await frameSearch.fill('34 34 34');
    await expect(matchCount).toHaveText(/1 \/ [1-9]/);

    await page.getByRole('button', { name: '原始 JSON', exact: true }).click();
    await expect.poll(labels).toEqual(['JSON']);
    expect(JSON.parse(await response.locator('code').textContent()).packet.raw).toBe(smoke[1].toString('base64'));

    await page.getByRole('button', { name: 'Hex', exact: true }).click();
    await expect.poll(labels).toEqual(['Hex']);
    await expect(response.locator('code')).toHaveText(smoke[1].toString('hex').toUpperCase().match(/../g).join(' '));
    await expect(response.locator('mark')).toHaveText('34 34 34');
    await frameSearch.fill('"profile":"project"');
    await expect(matchCount).toHaveText('1 / 1');
    const located = frames.locator('.located');
    await expect(located.getByRole('heading')).toHaveText('listener.start');
    await expect(located.locator('code')).toHaveCount(0);
    await expect.poll(labels).toEqual(['Hex']);
    await mockPage(page);
    await settings(page);
    await page.locator('#project-name').fill('Must not apply while running');
    await page.locator('#mock-save').click();
    await expect(page.locator('#mock-feedback')).toContainText('停止项目监听');
    expect((await backendConfig(page)).project.name).toBe(fixture.project.name);
    await page.getByRole('button', { name: '联调台', exact: true }).click();
    await page.locator('#stop').click();
    await expect(page.locator('#status')).toHaveText('未监听');
  } finally { peer.socket.terminate(); }
});

test('restores the LAN interface when its address changes and reports an unavailable interface', async ({ page }) => {
  let interfaces = [
    { address: '127.0.0.1', name: 'Local only' },
    { address: '192.0.2.42', name: 'en0' },
    { address: '198.51.100.5', name: 'en1' },
  ];
  await page.route('**/rpc', async (route) => {
    const response = await route.fetch();
    const json = await response.json();
    json.state.interfaces = interfaces;
    await route.fulfill({ response, json });
  });
  await page.evaluate(() => {
    localStorage.setItem('listener-host', '192.0.2.41');
    localStorage.setItem('listener-interface', 'en0');
  });
  await page.reload();
  await expect(page.locator('#host')).toHaveValue('192.0.2.42');
  await expect(page.locator('#endpoint')).toContainText('ws://192.0.2.42:');

  interfaces = interfaces.filter(({ name }) => name !== 'en0');
  await page.reload();
  await expect(page.locator('#host')).toHaveValue('127.0.0.1');
  await expect(page.locator('#feedback')).toContainText('上次使用的局域网地址不可用');

  await page.evaluate(() => localStorage.setItem('listener-host', '127.0.0.1'));
  await page.reload();
  await expect(page.locator('#host')).toHaveValue('127.0.0.1');
  await expect(page.locator('#feedback')).toBeHidden();
});

test('request history shows the live listener before traffic and updates the same record through stop', async ({ page }) => {
  const openHistory = () => page.getByRole('button', { name: '请求历史', exact: true }).click();
  const liveEntry = page.locator('#history-current .history-entry');
  const savedEntries = page.locator('#history-entries .history-entry');
  const frames = page.locator('#history-frames');

  await page.evaluate(() => localStorage.setItem('listener-profile', 'vci'));
  await page.reload();
  const mode = page.locator('#listener-profile');
  await expect(mode.locator('option')).toHaveText(['项目指令体模拟', '通用设备模拟', '原始字节 / Echo']);
  await expect(mode).toHaveValue('project');
  await mode.selectOption('echo');
  await page.locator('#port').fill(String(await unusedPort()));
  await page.locator('#start').click();
  await expect(page.locator('#status')).toHaveText('监听中');
  const endpoint = await page.locator('#endpoint').textContent();
  await openHistory();
  await expect(liveEntry).toContainText('进行中');
  await expect(liveEntry).toContainText('1 条消息');
  await expect(liveEntry).toHaveAttribute('aria-pressed', 'true');
  await expect(frames).toContainText('listener.start');
  const id = await liveEntry.getAttribute('data-id');

  await page.locator('#history-search').fill('no matching history');
  await expect(liveEntry).toHaveAttribute('data-id', id);
  const peer = await client(endpoint);
  try {
    await peer.rpc('scan.stop', { scanId: 'live-history' });
    await expect(liveEntry).toContainText('5 条消息');
    await expect(frames.getByRole('heading', { name: 'scan.stop', exact: true })).toBeVisible();
    await expect(frames.getByRole('heading', { name: 'scan.stop.result', exact: true })).toBeVisible();

    for (let index = 0; index < 32; index++) await peer.rpc('scan.stop', { scanId: 'live-history' });
    await expect(page.locator('#history-frame-page')).toHaveText('2 / 2');
    await expect(frames.locator('.history-frame-number').last()).toHaveText('#69');
    await page.locator('#history-previous-page').click();
    await peer.rpc('scan.stop', { scanId: 'live-history' });
    await expect(liveEntry).toContainText('71 条消息');
    await expect(page.locator('#history-frame-page')).toHaveText('1 / 2');
    await page.locator('#history-next-page').click();
    await expect(frames.locator('.history-frame-number').last()).toHaveText('#71');

    await page.locator('#history-search').fill('');
    await page.getByRole('button', { name: '联调台', exact: true }).click();
    await page.locator('#stop').click();
    await expect(page.locator('#status')).toHaveText('未监听');
    await openHistory();
    await expect(liveEntry).toHaveCount(0);
    await expect(savedEntries).toHaveCount(1);
    await expect(savedEntries).toHaveAttribute('data-id', id);
    await expect(page.locator('#history-status')).toHaveText('已结束');
    await expect(frames).toContainText('listener.stop');
  } finally { peer.socket.terminate(); }
});

test('invalid protocol drafts cannot overwrite a saved project', async ({ page }) => {
  await importProject(page);
  const before = await backendConfig(page);
  await settings(page);
  await page.getByText('高级字段布局与转义规则', { exact: true }).click();
  await page.locator('#protocol-source').fill('{invalid');
  await page.locator('#mock-save').click();
  await expect(page.locator('#mock-feedback')).toContainText('有效的 JSON');
  expect((await backendConfig(page)).source).toBe(before.source);
  await page.locator('#protocol-preset').selectOption('vciBody');
  await page.locator('#protocol-preview').click();
  await expect(page.locator('#protocol-result')).toBeVisible();
});

test('replacing only protocol settings confirms before discarding an unsaved protocol draft', async ({ page }) => {
  await importProject(page);
  await settings(page);
  await page.locator('#protocol-request-header').fill('AA BB');
  await page.locator('#mock-json').click();
  await page.locator('#mock-source').fill(JSON.stringify(fixture));
  await page.locator('#mock-json-apply').click();
  await expect(page.locator('#mock-remove-dialog')).toBeVisible();
  await page.locator('#mock-confirm-action').click();
  await expect(page.locator('#mock-dialog')).not.toBeVisible();
  await expect(page.locator('#protocol-request-header')).toHaveValue('55 AA F0 F8');
});

test('import can recover an invalid protocol draft after confirming its replacement', async ({ page }) => {
  await importProject(page);
  await settings(page);
  await page.getByText('高级字段布局与转义规则', { exact: true }).click();
  await page.locator('#protocol-source').fill('{invalid');
  await page.locator('#mock-json').click();
  await page.locator('#mock-source').fill(JSON.stringify(fixture));
  await page.locator('#mock-json-apply').click();
  await expect(page.locator('#mock-remove-dialog')).toBeVisible();
  await page.locator('#mock-confirm-action').click();
  await expect(page.locator('#mock-dialog')).not.toBeVisible();
  expect(JSON.parse(await page.locator('#protocol-source').inputValue())).toEqual(fixture.protocol);
});

test('each root owns the protocol used by its nested rules and tooling text', async ({ page, request }) => {
  const root = (name, address, requestHeader, responseHeader, response) => ({
    name, matchType: 'hex', responseTypes: ['hex'], rules: [], activeFile: `${name}.txt`,
    projectSettings: { project: { name, address }, protocol: { name, maxFrameLength: 64,
      request: [{ name: 'header', type: 'literal', hex: requestHeader }, { name: 'body', type: 'body' }, { name: 'end', type: 'literal', hex: 'F0' }],
      response: [{ name: 'header', type: 'literal', hex: responseHeader }, { name: 'body', type: 'body' }, { name: 'end', type: 'literal', hex: 'F1' }] } },
    children: [{ name: `${name} child`, rules: [{ name: `${name} rule`, request: '01', responses: [response] }],
      files: [{ name: `${name}.txt`, text: `[BASIC SETTING]\n[COMMAND]\nReq: 02\nAns: ${response}` }] }],
  });
  const config = { version: 2, groups: [root('Alpha', '02:00:00:00:00:01', 'AA', 'AB', '11'),
    root('Beta', '02:00:00:00:00:02', 'BA', 'BB', '22')] };
  await importProject(page, config);
  const currentTags = page.locator('#mock-rules .tag').filter({ hasText: /^当前$/ });
  await expect(currentTags).toHaveCount(0);
  await settings(page);
  await page.locator('#protocol-response-header').fill('AC');
  await page.getByText('高级字段布局与转义规则', { exact: true }).click();
  const protocol = page.locator('#protocol-source');
  const alphaDraft = await protocol.inputValue();
  await protocol.fill('{incomplete');
  await page.locator('[data-group="1"][data-rule="-1"]').click();
  await expect(page.locator('#protocol-response-header')).toHaveValue('BB');
  await page.locator('[data-group="0"][data-rule="-1"]').click();
  await expect(protocol).toHaveValue('{incomplete');
  await protocol.fill(alphaDraft);
  await page.locator('#mock-encoding').selectOption('hex');
  for (const [entry, command, expected] of [['Alpha child', '01', 'AC 11 F1'], ['Alpha rule', '01', 'AC 11 F1'],
    ['Alpha.txt', '02', 'AC 11 F1'], ['Beta rule', '01', 'BB 22 F1']]) {
    await page.locator('#mock-rules button[data-group]').filter({ hasText: entry }).click();
    await expect(page.locator('#project-settings')).toBeHidden();
    await expect(page.locator('#mock-project-owner')).toContainText(entry.startsWith('Alpha') ? 'Alpha' : 'Beta');
    await page.locator('#mock-command').fill(command);
    await page.locator('#mock-try').click();
    await expect(page.locator('#mock-result')).toContainText(`完整帧: ${expected}`);
  }
  await page.locator('#mock-save').click();
  await expect(page.locator('#mock-feedback')).toContainText('已保存并应用');
  const saved = JSON.parse((await backendConfig(page)).source);
  expect(saved.groups.map((group) => group.projectSettings.protocol.response[0].hex)).toEqual(['AC', 'BB']);
  expect(saved.groups.map((group) => group.children)).toEqual(config.groups.map((group) => group.children));

  await request.post('/__test/restart');
  await page.reload();
  const livePage = () => page.getByRole('button', { name: '联调台', exact: true }).click();
  for (const [name, address, command, reply] of [['Alpha', '02:00:00:00:00:01', 'AA02F0', 'ac11f1'], ['Beta', '02:00:00:00:00:02', 'BA01F0', 'bb22f1']]) {
    await page.locator('#project-source').selectOption({ label: name });
    await expect(page.locator('#fixture-address')).toHaveValue(address);
    await page.locator('#port').fill(String(await unusedPort()));
    await page.locator('#start').click();
    await expect(page.locator('#status')).toHaveText('监听中');
    await expect(page.locator('#project-source')).toBeDisabled();
    await mockPage(page);
    await expect(currentTags).toHaveCount(1);
    await expect(page.getByRole('button', { name: `${name}.txt 当前`, exact: true })).toBeVisible();
    await livePage();
    const peer = await client(await page.locator('#endpoint').textContent());
    try {
      const link = { connectionId: name, serviceUuid: 'FFF0' };
      await peer.rpc('connect', { connectionId: name, address });
      await peer.rpc('subscribe', { ...link, characteristicUuid: 'FFF1', enabled: true });
      await peer.rpc('write', { ...link, characteristicUuid: 'FFF2', withResponse: false, value: Buffer.from(command, 'hex').toString('base64') });
      await expect.poll(() => Buffer.concat(peer.notifications).toString('hex')).toBe(reply);
    } finally { peer.socket.terminate(); }
    await page.locator('#stop').click();
    await expect(page.locator('#status')).toHaveText('未监听');
    await mockPage(page);
    await expect(currentTags).toHaveCount(0);
    await livePage();
  }
});
