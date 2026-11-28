import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { once } from 'node:events';
import { WebSocket } from 'ws';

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
  await page.goto('/ui/index.html');
});
test.afterEach(async ({ page }) => { expect(page.__errors).toEqual([]); });

test('imports a body-only project and previews header, payload and trailer independently', async ({ page }) => {
  await importProject(page);
  await page.getByRole('button', { name: 'VCI smoke 首次交互', exact: true }).click();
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
  await page.getByRole('button', { name: 'VCI smoke 首次交互', exact: true }).click();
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
  await page.getByRole('button', { name: 'VCI smoke 首次交互', exact: true }).click();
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
  await page.getByRole('button', { name: 'VCI smoke 首次交互', exact: true }).click();
  await expect(page.locator('#mock-match')).toHaveValue('01 02 03');
  await expect(page.locator('#mock-responses textarea')).toHaveValue('10 20 30');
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
    await expect(page.locator('#history-frames')).toContainText('Header:');
    await expect(page.locator('#history-frames')).toContainText('Body:');
    await page.locator('#history-frame-search').fill('34 34 34');
    await expect(page.locator('#history-frame-match-count')).toHaveText(/1 \/ [1-9]/);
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
  for (const [name, address, command, reply] of [['Alpha', '02:00:00:00:00:01', 'AA02F0', 'ac11f1'], ['Beta', '02:00:00:00:00:02', 'BA01F0', 'bb22f1']]) {
    await page.locator('#project-source').selectOption({ label: name });
    await expect(page.locator('#vci-address')).toHaveValue(address);
    await page.locator('#port').fill(String(await unusedPort()));
    await page.locator('#start').click();
    await expect(page.locator('#status')).toHaveText('监听中');
    await expect(page.locator('#project-source')).toBeDisabled();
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
  }
});
