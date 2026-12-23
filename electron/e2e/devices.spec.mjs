import { test, expect } from '@playwright/test';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { once } from 'node:events';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WebSocket } from 'ws';
import { useChinese } from './language.mjs';

const uuid128 = (value) => {
  const text = String(value).trim().toLowerCase();
  if (/^[0-9a-f]{4}$/.test(text)) return '0000' + text + '-0000-1000-8000-00805f9b34fb';
  if (/^[0-9a-f]{8}$/.test(text)) return text + '-0000-1000-8000-00805f9b34fb';
  return text;
};
const shortUuid = (value) => uuid128(value).replace(/^0000([\da-f]{4})-0000-1000-8000-00805f9b34fb$/i, '$1').toUpperCase();

async function loadExampleProfile(id, name, address, deviceId) {
  const profile = JSON.parse(await readFile(new URL('../../examples/custom-device/device-profile.json', import.meta.url), 'utf8'));
  profile.id = id;
  profile.name = name;
  profile.description = '外部 Pack 测试：onRead 覆盖 FFE0/FFE3 读取值';
  profile.peripheral.deviceId = deviceId;
  profile.peripheral.address = address;
  profile.peripheral.name = name;
  return profile;
}

function packSource(profile, { hooks = true } = {}) {
  const lines = [
    '// External Pack fixture for the device-library UI e2e.',
    `const profile = ${JSON.stringify(profile, null, 2)};`,
    'export default {',
    `  id: ${JSON.stringify(profile.id)},`,
    `  name: ${JSON.stringify(profile.name)},`,
    `  description: ${JSON.stringify(profile.description ?? '')},`,
    `  category: ${JSON.stringify(profile.category ?? '')},`,
    '  profile,',
  ];
  if (hooks) lines.push("  hooks: { onRead(event) { if (event.characteristic === 'FFE0/FFE3') return [0xAA, 0xBB, 0xCC]; } },");
  lines.push('};', '');
  return lines.join('\n');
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
  const pending = new Map();
  const events = [];
  let sequence = 0;
  socket.on('message', (raw) => {
    const frame = JSON.parse(raw);
    if (frame.kind === 'result') {
      const resolve = pending.get(frame.id);
      if (resolve) { pending.delete(frame.id); resolve(frame); }
    } else events.push(frame);
  });
  await once(socket, 'open');
  return {
    socket,
    events,
    notifications(characteristicUuid) {
      return events.filter((frame) => frame.event === 'notification' &&
        (!characteristicUuid || uuid128(frame.characteristicUuid) === uuid128(characteristicUuid)));
    },
    async rpc(op, fields = {}) {
      const id = String(++sequence);
      const received = new Promise((resolve, reject) => {
        const timeout = setTimeout(() => reject(new Error('Missing reply: ' + op)), 5000);
        pending.set(id, (frame) => { clearTimeout(timeout); resolve(frame); });
      });
      socket.send(JSON.stringify({ v: 1, kind: 'request', id, op, ...fields }));
      const frame = await received;
      expect(frame.ok, op + ': ' + frame.error).toBe(true);
      return frame;
    },
  };
}

async function library(page) {
  return page.evaluate(async () => (await window.bleBridge.deviceLibrary()).value.devices);
}

async function openDevices(page) {
  await page.getByRole('button', { name: '设备库', exact: true }).click();
  await expect(page.locator('#page-devices')).toBeVisible();
  await expect(page.locator('#device-builtin-list .device-entry').first()).toBeVisible();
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

test('device library lists builtins, copies and persists a custom template, then deletes it', async ({ page, request }) => {
  const builtins = await library(page);
  const builtinCount = builtins.filter((device) => device.builtin).length;
  expect(builtinCount).toBeGreaterThanOrEqual(2);
  expect(builtins.every((device) => device.source === 'builtin' && device.profile)).toBe(true);
  const heart = builtins.find((device) => device.id === 'demo.heart-rate-band') ?? builtins[0];

  await openDevices(page);
  await expect(page.locator('#device-builtin-list .device-entry')).toHaveCount(builtinCount);
  await expect(page.locator('#device-builtin-count')).toHaveText(String(builtinCount));
  await expect(page.locator('#device-custom-count')).toHaveText('0');
  await expect(page.locator('#device-list-empty')).toBeVisible();
  await expect(page.locator('#device-builtin-list .device-entry').first()).toContainText('内置');

  await page.locator('#device-builtin-list [data-device-id="' + heart.id + '"]').click();
  await expect(page.locator('#device-profile-json')).toHaveAttribute('readonly', '');
  await expect(page.locator('#device-save')).toBeDisabled();
  await expect(page.locator('#device-delete')).toBeDisabled();
  await expect(page.locator('#device-kind')).toContainText('内置');
  await expect(page.locator('#device-gatt-count')).toContainText(heart.serviceCount + ' 个服务');
  await expect(page.locator('#device-gatt-count')).toContainText(heart.characteristicCount + ' 个特征');
  await expect(page.locator('#device-gatt-summary')).toContainText(shortUuid(heart.services[0].uuid));
  await expect(page.locator('#device-behavior-summary')).toContainText('条流');

  await page.locator('#device-copy').click();
  await expect(page.locator('#device-profile-json')).not.toHaveAttribute('readonly', '');
  const draft = JSON.parse(await page.locator('#device-profile-json').inputValue());
  expect(draft.id).toMatch(/^custom\./);
  expect(draft.id).not.toBe(heart.id);
  expect(draft.peripheral.deviceId).not.toBe(heart.deviceId);
  await page.locator('#device-name').fill('UI 测试心率设备');
  await expect(page.locator('#device-heading')).toHaveText('UI 测试心率设备');
  await expect(page.locator('#device-save-state')).toContainText('未保存');
  await expect(page.locator('#device-save')).toBeEnabled();
  await expect(page.locator('#device-kind')).toContainText('草稿');

  await page.locator('#device-validate').click();
  await expect(page.locator('#device-feedback')).toContainText('校验通过');
  await page.locator('#device-profile-json').fill('{invalid');
  await page.locator('#device-save').click();
  await expect(page.locator('#device-feedback')).toContainText('JSON');
  await expect(page.locator('#device-json-error')).toBeVisible();
  expect((await library(page)).length).toBe(builtinCount);

  const edited = JSON.parse(JSON.stringify(draft));
  edited.name = 'UI 测试心率设备';
  edited.schemaVersion = 2;
  await page.locator('#device-profile-json').fill(JSON.stringify(edited, null, 2));
  await expect(page.locator('#device-json-error')).toBeHidden();
  await page.locator('#device-validate').click();
  await expect(page.locator('#device-feedback')).toContainText('schemaVersion');
  edited.schemaVersion = 3;
  await page.locator('#device-profile-json').fill(JSON.stringify(edited, null, 2));

  await page.locator('#device-save').click();
  await expect(page.locator('#device-feedback')).toContainText('已保存');
  await expect(page.locator('#device-custom-list .device-entry')).toHaveCount(1);
  await expect(page.locator('#device-custom-list .device-entry')).toContainText('UI 测试心率设备');
  await expect(page.locator('#device-custom-list .device-entry')).toHaveAttribute('aria-pressed', 'true');
  const saved = (await library(page)).find((device) => device.id === edited.id);
  expect(saved?.builtin).toBe(false);
  expect(saved?.name).toBe('UI 测试心率设备');

  await page.getByRole('button', { name: '联调台', exact: true }).click();
  await page.locator('#listener-profile').selectOption('device');
  await expect(page.locator('#device-source')).toContainText('UI 测试心率设备');
  await page.getByRole('button', { name: '设备库', exact: true }).click();
  await expect(page.locator('#device-custom-list .device-entry')).toHaveCount(1);

  await request.post('/__test/restart');
  await page.reload();
  await openDevices(page);
  await expect(page.locator('#device-custom-list .device-entry')).toHaveCount(1);
  await page.locator('#device-custom-list .device-entry').click();
  await expect(page.locator('#device-name')).toHaveValue('UI 测试心率设备');

  await page.locator('#device-delete').click();
  await expect(page.locator('#device-custom-list .device-entry')).toHaveCount(0);
  await expect(page.locator('#device-feedback')).toContainText('已删除');
  expect((await library(page)).some((device) => device.id === edited.id)).toBe(false);

  await request.post('/__test/restart');
  await page.reload();
  await openDevices(page);
  await expect(page.locator('#device-custom-list .device-entry')).toHaveCount(0);
});

test('device library validates new templates and rejects reserved builtin ids', async ({ page }) => {
  await openDevices(page);
  const before = await library(page);
  await page.locator('#device-new').click();
  const template = JSON.parse(await page.locator('#device-profile-json').inputValue());
  expect(template.schemaVersion).toBe(3);
  expect(template.id).toMatch(/^custom\.template-/);
  expect(template.peripheral.deviceId).toMatch(/^[0-9a-f-]{36}$/);
  await expect(page.locator('#device-kind')).toContainText('草稿');
  await expect(page.locator('#device-save-state')).toContainText('未保存');
  await page.locator('#device-validate').click();
  await expect(page.locator('#device-feedback')).toContainText('校验通过');

  // Copying invalid JSON must not silently fall back to the saved record and overwrite the draft.
  const invalidCopy = '{"schemaVersion": 3,';
  await page.locator('#device-profile-json').fill(invalidCopy);
  await page.locator('#device-copy').click();
  await expect(page.locator('#device-feedback')).toContainText('无法复制');
  await expect(page.locator('#device-profile-json')).toHaveValue(invalidCopy);

  const colliding = { ...template, id: before[0].id, name: '冲突设备' };
  await page.locator('#device-profile-json').fill(JSON.stringify(colliding, null, 2));
  await page.locator('#device-save').click();
  await expect(page.locator('#device-feedback')).toContainText('内置');
  await expect(page.locator('#device-custom-list .device-entry')).toHaveCount(0);
  expect((await library(page)).length).toBe(before.length);

  await page.locator('#device-profile-json').fill(JSON.stringify(template, null, 2));
  await page.locator('#device-name').fill('空白测试模板');
  await page.locator('#device-save').click();
  await expect(page.locator('#device-feedback')).toContainText('已保存');
  await expect(page.locator('#device-custom-list .device-entry')).toHaveCount(1);
  await expect(page.locator('#device-custom-list .device-entry')).toContainText('空白测试模板');

  await page.locator('#device-name').fill('未保存的名字');
  await expect(page.locator('#device-save-state')).toContainText('未保存');
  await page.locator('#device-builtin-list .device-entry').first().click();
  await expect(page.locator('#device-name')).not.toHaveValue('未保存的名字');
  await page.locator('#device-custom-list .device-entry').click();
  await expect(page.locator('#device-name')).toHaveValue('空白测试模板');

  await page.locator('#device-delete').click();
  await expect(page.locator('#device-custom-list .device-entry')).toHaveCount(0);
  expect((await library(page)).filter((device) => !device.builtin)).toEqual([]);
});

test('generic device mode runs the heart-rate template over real WebSocket', async ({ page }) => {
  test.setTimeout(60000);
  const devices = await library(page);
  const band = devices.find((device) => device.id === 'demo.heart-rate-band') ?? devices.find((device) => device.builtin);
  expect(band).toBeTruthy();
  const flat = band.services.flatMap((service) => service.characteristics.map((characteristic) => ({
    ...characteristic, serviceUuid: service.uuid,
  })));
  const notifiable = flat.find((characteristic) => characteristic.notify);
  const writable = flat.find((characteristic) => characteristic.writable);
  expect(notifiable, 'notify characteristic').toBeTruthy();
  expect(writable, 'writable characteristic').toBeTruthy();
  const notifyUuid = uuid128(notifiable.uuid);
  const writeUuid = uuid128(writable.uuid);
  const serviceUuid = uuid128(notifiable.serviceUuid);

  await page.locator('#listener-profile').selectOption('device');
  await expect(page.locator('#device-source-field')).toBeVisible();
  await page.locator('#device-source').selectOption(band.id);
  await expect(page.locator('#device-summary')).toContainText(band.name);
  await expect(page.locator('#device-summary')).toContainText(band.address);
  await expect(page.locator('#device-summary')).toContainText(band.serviceCount + ' 个服务');
  await expect(page.locator('#device-summary')).toContainText(band.characteristicCount + ' 个特征');
  await expect(page.locator('#fixture-service')).toHaveText(shortUuid(band.services[0].uuid));
  await expect(page.locator('#fixture-write')).toHaveText(shortUuid(writable.uuid));
  await expect(page.locator('#fixture-notify')).toHaveText(shortUuid(notifiable.uuid));
  await expect(page.locator('#device-state-panel')).toBeVisible();
  await expect(page.locator('#device-state')).toBeDisabled();
  await expect(page.locator('#notify-target')).toBeDisabled();

  await page.locator('#port').fill(String(await unusedPort()));
  await page.locator('#start').click();
  await expect(page.locator('#status')).toHaveText('监听中');
  await expect(page.locator('#listener-profile')).toBeDisabled();
  await expect(page.locator('#device-source')).toBeDisabled();
  await expect(page.locator('#device-state')).toBeEnabled();
  await expect(page.locator('#device-state')).toHaveValue(/"heartRate": 72/);
  await expect(page.locator('#device-state')).toHaveValue(/"battery": 86/);

  const peer = await client(await page.locator('#endpoint').textContent());
  try {
    await peer.rpc('scan.start', { scanId: 'device-scan', serviceUuids: [serviceUuid] });
    await expect.poll(() => peer.events.find((frame) => frame.event === 'scan.result')?.address).toBe(band.address);
    const scan = peer.events.find((frame) => frame.event === 'scan.result');
    expect(scan.deviceId).toBe(band.deviceId);
    expect(scan.name).toBeTruthy();
    expect(scan.serviceUuids.map(uuid128)).toContain(serviceUuid);

    const connectionId = 'ui-device-link';
    await peer.rpc('connect', { connectionId, deviceId: band.deviceId });
    const discovery = await peer.rpc('discover', { connectionId });
    expect(discovery.services.length).toBe(band.serviceCount);
    const discovered = discovery.services.flatMap((service) => service.characteristics.map((characteristic) => ({
      ...characteristic, serviceUuid: uuid128(service.uuid), uuid: uuid128(characteristic.uuid),
    })));
    expect(discovered.length).toBe(band.characteristicCount);
    expect(discovered.some((characteristic) => characteristic.uuid === notifyUuid &&
      (characteristic.properties & 16) === 16)).toBe(true);
    expect(discovered.some((characteristic) => characteristic.uuid === writeUuid &&
      (characteristic.properties & 8) === 8)).toBe(true);

    await expect(page.locator('#link option')).toHaveCount(1);
    await expect(page.locator('#link')).toBeEnabled();
    await expect(page.locator('#notify')).toBeDisabled();
    const optionsBefore = await page.locator('#notify-target option').evaluateAll((options) =>
      options.map((option) => ({ text: option.textContent, disabled: option.disabled })));
    expect(optionsBefore.some((option) => option.text.includes('未订阅') && option.disabled)).toBe(true);

    await peer.rpc('subscribe', { connectionId, serviceUuid, characteristicUuid: notifyUuid, enabled: true });
    await expect.poll(() => peer.notifications(notifyUuid).length, { timeout: 4000 }).toBeGreaterThan(0);
    expect([...Buffer.from(peer.notifications(notifyUuid)[0].value, 'base64')]).toEqual([0, 72]);
    await expect.poll(() => peer.notifications(notifyUuid).length, { timeout: 4000 }).toBeGreaterThan(1);
    await expect(page.locator('#notify-target')).toBeEnabled();
    await expect(page.locator('#notify')).toBeEnabled();
    await expect.poll(() => page.locator('#notify-target').evaluate((select) =>
      select.selectedOptions[0]?.textContent ?? '')).toContain('已订阅');

    const readBattery = await peer.rpc('read', { connectionId, serviceUuid: uuid128('180F'), characteristicUuid: uuid128('2A19') });
    expect([...Buffer.from(readBattery.value, 'base64')]).toEqual([86]);
    const readInfo = await peer.rpc('read', { connectionId, serviceUuid: uuid128('180A'), characteristicUuid: uuid128('2A29') });
    expect(Buffer.from(readInfo.value, 'base64').toString('utf8')).toContain('BLE2WiFi');

    await peer.rpc('write', { connectionId, serviceUuid, characteristicUuid: writeUuid, withResponse: true,
      value: Buffer.from([1, 90]).toString('base64') });
    await expect.poll(() => peer.notifications(notifyUuid).some((frame) => frame.value === Buffer.from([0, 90]).toString('base64')),
      { timeout: 4000 }).toBe(true);
    await expect(page.locator('#device-state')).toHaveValue(/"heartRate": 90/);

    await page.locator('#device-state').fill(JSON.stringify({ heartRate: 111, battery: 77 }));
    await page.locator('#device-state-apply').click();
    await expect(page.locator('#feedback')).toHaveText('设备状态已应用');
    await expect(page.locator('#device-state')).toHaveValue(/"heartRate": 111/);
    await expect.poll(() => peer.notifications(notifyUuid).some((frame) =>
      frame.value === Buffer.from([0, 111]).toString('base64')), { timeout: 4000 }).toBe(true);
    const readBatteryAfter = await peer.rpc('read', { connectionId, serviceUuid: uuid128('180F'), characteristicUuid: uuid128('2A19') });
    expect([...Buffer.from(readBatteryAfter.value, 'base64')]).toEqual([77]);

    await page.locator('#encoding').selectOption('hex');
    await page.locator('#payload').fill('01 02 03');
    await page.locator('#notify-target').selectOption(JSON.stringify({ serviceUuid, characteristicUuid: notifyUuid }));
    await page.locator('#notify').click();
    await expect(page.locator('#feedback')).toHaveText('通知已发送');
    await expect.poll(() => peer.notifications(notifyUuid).some((frame) =>
      frame.value === Buffer.from([1, 2, 3]).toString('base64')), { timeout: 3000 }).toBe(true);

    await page.locator('#stop').click();
    await expect(page.locator('#status')).toHaveText('未监听');
    await expect.poll(() => peer.socket.readyState).toBe(WebSocket.CLOSED);
    await expect(page.locator('#device-state')).toBeDisabled();
    const stopped = await page.evaluate(async () => (await window.bleBridge.snapshot()).state);
    expect(stopped.endpoint).toBeNull();
    expect(stopped.profile).toBeNull();
    expect(stopped.activeDevice).toBeNull();
    expect(stopped.deviceState).toBeNull();
    expect(stopped.sessions).toEqual([]);
  } finally {
    peer.socket.terminate();
  }
});


test('exports the current draft, imports valid files as unsaved drafts and rejects invalid imports', async ({ page }) => {
  const dialogs = [];
  page.on('dialog', (dialog) => { dialogs.push(dialog.message()); });
  await openDevices(page);

  const builtins = await library(page);
  const heart = builtins.find((device) => device.id === 'demo.heart-rate-band') ?? builtins[0];
  await page.locator('#device-builtin-list [data-device-id="' + heart.id + '"]').click();
  const builtinDraft = await page.locator('#device-profile-json').inputValue();
  let downloadPromise = page.waitForEvent('download');
  await page.locator('#device-export').click();
  let download = await downloadPromise;
  expect(download.suggestedFilename()).toBe(heart.id + '.json');
  expect(await readFile(await download.path(), 'utf8')).toBe(builtinDraft);
  await expect(page.locator('#device-feedback')).toContainText('已导出');
  await expect(page.locator('#device-profile-json')).toHaveValue(builtinDraft);
  await expect(page.locator('#device-kind')).toContainText('内置');
  expect(dialogs).toEqual([]);

  await page.locator('#device-copy').click();
  await page.locator('#device-name').fill('导出草稿设备');
  const draftText = await page.locator('#device-profile-json').inputValue();
  const draft = JSON.parse(draftText);
  expect(draft.name).toBe('导出草稿设备');
  await expect(page.locator('#device-save-state')).toContainText('未保存');
  downloadPromise = page.waitForEvent('download');
  await page.locator('#device-export').click();
  download = await downloadPromise;
  expect(download.suggestedFilename()).toBe(draft.id + '.json');
  expect(await readFile(await download.path(), 'utf8')).toBe(draftText);
  await expect(page.locator('#device-profile-json')).toHaveValue(draftText);
  await expect(page.locator('#device-save-state')).toContainText('未保存');
  await expect(page.locator('#device-save')).toBeEnabled();

  let downloads = 0;
  page.on('download', () => downloads++);
  await page.locator('#device-profile-json').fill('{invalid');
  await page.locator('#device-export').click();
  await expect(page.locator('#device-feedback')).toContainText('无法导出');
  expect(downloads).toBe(0);
  await expect(page.locator('#device-profile-json')).toHaveValue('{invalid');

  await page.locator('#device-profile-json').fill(draftText);
  await expect(page.locator('#device-json-error')).toBeHidden();

  const imported = JSON.parse(draftText);
  imported.id = 'custom.imported-band';
  imported.name = '导入的心率设备';
  imported.description = '通过导入 JSON 载入的草稿';
  imported.peripheral.deviceId = '12345678-1234-4234-8234-123456789abc';
  const importedText = JSON.stringify(imported, null, 2);
  await page.locator('#device-import-file').setInputFiles({ name: 'imported-band.json', mimeType: 'application/json',
    buffer: Buffer.from(importedText) });
  await expect(page.locator('#device-feedback')).toContainText('已导入');
  await expect.poll(() => dialogs.length).toBe(1);
  expect(dialogs[0]).toContain('未保存');
  await expect(page.locator('#device-profile-json')).toHaveValue(importedText);
  await expect(page.locator('#device-name')).toHaveValue('导入的心率设备');
  await expect(page.locator('#device-description')).toHaveValue('通过导入 JSON 载入的草稿');
  await expect(page.locator('#device-heading')).toHaveText('导入的心率设备');
  await expect(page.locator('#device-kind')).toContainText('草稿');
  await expect(page.locator('#device-save-state')).toContainText('未保存');
  await expect(page.locator('#device-save')).toBeEnabled();
  await expect(page.locator('#device-profile-json')).not.toHaveAttribute('readonly', '');
  await expect(page.locator('#device-custom-list .device-entry')).toHaveCount(0);
  expect((await library(page)).some((device) => device.id === 'custom.imported-band')).toBe(false);

  const beforeInvalid = await page.locator('#device-profile-json').inputValue();
  await page.locator('#device-import-file').setInputFiles({ name: 'broken.json', mimeType: 'application/json',
    buffer: Buffer.from('{ "schemaVersion": 3, ') });
  await expect(page.locator('#device-feedback')).toContainText('导入失败');
  await expect(page.locator('#device-feedback')).toContainText('JSON');
  await expect(page.locator('#device-feedback')).toHaveClass(/error/);
  await expect(page.locator('#device-profile-json')).toHaveValue(beforeInvalid);
  await expect(page.locator('#device-name')).toHaveValue('导入的心率设备');
  await expect(page.locator('#device-kind')).toContainText('草稿');
  expect(dialogs.length).toBe(1);

  await page.locator('#device-import-file').setInputFiles({ name: 'bad-schema.json', mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify({ ...imported, schemaVersion: 2 }, null, 2)) });
  await expect(page.locator('#device-feedback')).toContainText('导入失败');
  await expect(page.locator('#device-feedback')).toContainText('schemaVersion');
  await expect(page.locator('#device-profile-json')).toHaveValue(beforeInvalid);
  await expect(page.locator('#device-name')).toHaveValue('导入的心率设备');

  await page.locator('#device-save').click();
  await expect(page.locator('#device-feedback')).toContainText('已保存');
  await expect(page.locator('#device-custom-list .device-entry')).toHaveCount(1);
  await expect(page.locator('#device-custom-list .device-entry')).toContainText('导入的心率设备');
  const saved = (await library(page)).find((device) => device.id === 'custom.imported-band');
  expect(saved?.builtin).toBe(false);
  expect(saved?.name).toBe('导入的心率设备');
});

test('shows behavior names, inserts stream and rule templates and saves through backend compile', async ({ page }) => {
  await openDevices(page);
  const devices = await library(page);
  const heart = devices.find((device) => device.id === 'demo.heart-rate-band') ?? devices[0];
  await page.locator('#device-builtin-list [data-device-id="' + heart.id + '"]').click();
  await expect(page.locator('#device-behavior-summary')).toContainText('heart-rate');
  await expect(page.locator('#device-behavior-summary')).toContainText('Set heart rate');
  await expect(page.locator('#device-insert-stream')).toBeDisabled();
  await expect(page.locator('#device-insert-rule')).toBeDisabled();
  await expect(page.locator('#device-remove-template')).toBeDisabled();

  await page.locator('#device-copy').click();
  await expect(page.locator('#device-insert-stream')).toBeEnabled();
  await expect(page.locator('#device-insert-rule')).toBeEnabled();
  const original = JSON.parse(await page.locator('#device-profile-json').inputValue());
  const originalStreams = original.behavior.streams;
  const originalRules = original.behavior.rules;
  expect(originalStreams.length).toBeGreaterThan(0);
  expect(originalRules.length).toBeGreaterThan(0);
  const flat = original.gatt.services.flatMap((service) => service.characteristics.map((characteristic) => ({
    serviceUuid: service.uuid, characteristicUuid: characteristic.uuid, properties: characteristic.properties,
  })));
  const notifiable = flat.find((characteristic) =>
    characteristic.properties.includes('notify') || characteristic.properties.includes('indicate'));
  const writable = flat.find((characteristic) =>
    characteristic.properties.includes('write') || characteristic.properties.includes('writeWithoutResponse'));
  expect(notifiable).toBeTruthy();
  expect(writable).toBeTruthy();
  const notifyRef = notifiable.serviceUuid + '/' + notifiable.characteristicUuid;
  const writeRef = writable.serviceUuid + '/' + writable.characteristicUuid;
  const expectedStream = { id: 'stream-1', characteristic: notifyRef, everyMs: 1000, start: 'subscribe', value: '00' };
  const expectedRule = { name: '写规则 1', on: 'write', characteristic: writeRef, match: { type: 'any' },
    notify: { characteristic: notifyRef, value: '00' } };

  await page.locator('#device-insert-stream').click();
  await expect(page.locator('#device-feedback')).toContainText('已插入通知流模板');
  let draft = JSON.parse(await page.locator('#device-profile-json').inputValue());
  expect(draft.behavior.streams).toEqual([...originalStreams, expectedStream]);
  expect(draft.behavior.rules).toEqual(originalRules);
  await expect(page.locator('#device-save-state')).toContainText('未保存');
  await expect(page.locator('#device-save')).toBeEnabled();
  await expect(page.locator('#device-behavior-summary')).toContainText('stream-1');
  await expect(page.locator('#device-behavior-summary')).toContainText('heart-rate');
  await expect(page.locator('#device-behavior-summary')).toContainText('Set heart rate');
  await expect(page.locator('#device-remove-template')).toBeEnabled();

  await page.locator('#device-insert-rule').click();
  await expect(page.locator('#device-feedback')).toContainText('已插入写规则模板');
  draft = JSON.parse(await page.locator('#device-profile-json').inputValue());
  expect(draft.behavior.rules).toEqual([...originalRules, expectedRule]);
  expect(draft.behavior.streams).toEqual([...originalStreams, expectedStream]);
  await expect(page.locator('#device-behavior-summary')).toContainText('写规则 1');

  await page.locator('#device-remove-template').click();
  await expect(page.locator('#device-feedback')).toContainText('已删除最后插入的写规则模板');
  draft = JSON.parse(await page.locator('#device-profile-json').inputValue());
  expect(draft.behavior.rules).toEqual(originalRules);
  expect(draft.behavior.streams).toEqual([...originalStreams, expectedStream]);
  await page.locator('#device-insert-rule').click();
  await expect(page.locator('#device-feedback')).toContainText('已插入写规则模板');

  await page.locator('#device-save').click();
  await expect(page.locator('#device-feedback')).toContainText('已保存');
  await expect(page.locator('#device-custom-list .device-entry')).toHaveCount(1);
  await expect(page.locator('#device-save-state')).toContainText('已保存');
  const saved = (await library(page)).find((device) => !device.builtin);
  expect(saved).toBeTruthy();
  expect(saved.profile.behavior.streams.some((stream) => stream.id === 'heart-rate')).toBe(true);
  expect(saved.profile.behavior.streams.some((stream) => stream.id === 'stream-1')).toBe(true);
  expect(saved.profile.behavior.rules.some((rule) => rule.name === 'Set heart rate')).toBe(true);
  expect(saved.profile.behavior.rules.some((rule) => rule.name === '写规则 1' && rule.on === 'write')).toBe(true);
});

test('behavior templates refuse missing GATT capabilities without editing the draft and work on new templates', async ({ page }) => {
  await openDevices(page);
  await page.locator('#device-new').click();
  const writeOnly = {
    schemaVersion: 3,
    id: 'custom.write-only-device',
    name: '只写测试设备',
    peripheral: { address: '02:00:00:00:00:79', name: 'Write Only' },
    gatt: { services: [{ uuid: 'FFF0', characteristics: [
      { uuid: 'FFF1', properties: ['read'] },
      { uuid: 'FFF2', properties: ['write'] },
    ] }] },
    state: {},
  };
  const writeOnlyText = JSON.stringify(writeOnly, null, 2);
  await page.locator('#device-profile-json').fill(writeOnlyText);
  await page.locator('#device-insert-stream').click();
  await expect(page.locator('#device-feedback')).toContainText('没有 notify 或 indicate 特征');
  await expect(page.locator('#device-feedback')).toHaveClass(/error/);
  await expect(page.locator('#device-profile-json')).toHaveValue(writeOnlyText);
  await page.locator('#device-insert-rule').click();
  await expect(page.locator('#device-feedback')).toContainText('没有 notify 或 indicate 特征');
  await expect(page.locator('#device-profile-json')).toHaveValue(writeOnlyText);
  expect(JSON.parse(await page.locator('#device-profile-json').inputValue()).behavior).toBeUndefined();

  await page.locator('#device-profile-json').fill('{invalid');
  await page.locator('#device-insert-stream').click();
  await expect(page.locator('#device-feedback')).toContainText('Profile JSON 无效');
  await expect(page.locator('#device-profile-json')).toHaveValue('{invalid');

  const notifyOnly = {
    schemaVersion: 3,
    id: 'custom.notify-only-device',
    name: '只通知测试设备',
    peripheral: { address: '02:00:00:00:00:7A', name: 'Notify Only' },
    gatt: { services: [{ uuid: 'FFF0', characteristics: [{ uuid: 'FFF1', properties: ['notify'] }] }] },
    state: {},
  };
  const notifyOnlyText = JSON.stringify(notifyOnly, null, 2);
  await page.locator('#device-profile-json').fill(notifyOnlyText);
  await page.locator('#device-insert-rule').click();
  await expect(page.locator('#device-feedback')).toContainText('没有 write 或 writeWithoutResponse 特征');
  await expect(page.locator('#device-profile-json')).toHaveValue(notifyOnlyText);
  expect(JSON.parse(await page.locator('#device-profile-json').inputValue()).behavior).toBeUndefined();

  await page.locator('#device-new').click();
  await expect(page.locator('#device-name')).toHaveValue('新设备模板');
  await page.locator('#device-insert-stream').click();
  await expect(page.locator('#device-feedback')).toContainText('stream-1');
  let draft = JSON.parse(await page.locator('#device-profile-json').inputValue());
  expect(draft.behavior.streams).toEqual([{ id: 'stream-1', characteristic: 'FFF0/FFF1', everyMs: 1000, start: 'subscribe', value: '00' }]);
  await page.locator('#device-insert-rule').click();
  draft = JSON.parse(await page.locator('#device-profile-json').inputValue());
  expect(draft.behavior.rules).toEqual([{ name: '写规则 1', on: 'write', characteristic: 'FFF0/FFF1', match: { type: 'any' },
    notify: { characteristic: 'FFF0/FFF1', value: '00' } }]);
  await expect(page.locator('#device-save-state')).toContainText('未保存');

  await page.locator('#device-save').click();
  await expect(page.locator('#device-feedback')).toContainText('已保存');
  await expect(page.locator('#device-custom-list .device-entry')).toHaveCount(1);
  const saved = (await library(page)).find((device) => !device.builtin);
  expect(saved.profile.behavior.streams.map((stream) => stream.id)).toEqual(['stream-1']);
  expect(saved.profile.behavior.rules.map((rule) => rule.name)).toEqual(['写规则 1']);
});

test('validate uses backend compile and reports semantic errors without saving', async ({ page }) => {
  await openDevices(page);
  const before = (await library(page)).length;
  await page.locator('#device-new').click();
  const draft = JSON.parse(await page.locator('#device-profile-json').inputValue());
  draft.behavior = { streams: [{ id: 'bad-stream', characteristic: 'FFF0/FFFF', everyMs: 1000, start: 'subscribe', value: '00' }] };
  await page.locator('#device-profile-json').fill(JSON.stringify(draft, null, 2));
  await page.locator('#device-validate').click();
  await expect(page.locator('#device-feedback')).toContainText('后端校验失败');
  await expect(page.locator('#device-feedback')).toHaveClass(/error/);
  await expect(page.locator('#device-json-error')).toBeVisible();
  expect((await library(page)).length).toBe(before);
  draft.behavior.streams[0].characteristic = 'FFF0/FFF1';
  await page.locator('#device-profile-json').fill(JSON.stringify(draft, null, 2));
  await page.locator('#device-validate').click();
  await expect(page.locator('#device-feedback')).toContainText('后端编译成功');
  await expect(page.locator('#device-feedback')).not.toHaveClass(/error/);
  await expect(page.locator('#device-json-error')).toBeHidden();
  expect((await library(page)).length).toBe(before);
});

test('imports an external Pack with hooks, lists it read-only and runs the hook over real WebSocket', async ({ page }) => {
  test.setTimeout(60000);
  const dir = await mkdtemp(join(tmpdir(), 'ble2wifi-pack-e2e-'));
  try {
    const profile = await loadExampleProfile('pack.hook-sensor', 'Pack 钩子传感器', '02:00:00:00:00:B1',
      'f1e2d3c4-b5a6-4789-8abc-def012345678');
    const packPath = join(dir, 'hook-sensor.mjs');
    await writeFile(packPath, packSource(profile), 'utf8');

    await openDevices(page);
    const before = await library(page);
    const builtinBefore = before.filter((device) => device.builtin).length;
    const draftBefore = await page.locator('#device-profile-json').inputValue();

    await page.locator('#device-import-pack-file').setInputFiles(packPath);

    // Success feedback names the Pack and its hooks without marking an error.
    const feedback = page.locator('#device-feedback');
    await expect(feedback).toBeVisible();
    await expect(feedback).toContainText('已加载 Pack');
    await expect(feedback).toContainText('Pack 钩子传感器');
    await expect(feedback).toContainText('onRead');
    await expect(feedback).not.toHaveClass(/error/);

    // The Pack joins the builtin group only; the custom group and the current draft stay untouched.
    const packEntry = page.locator('#device-builtin-list [data-device-id="pack.hook-sensor"]');
    await expect(packEntry).toBeVisible();
    await expect(packEntry).toContainText('Pack 钩子传感器');
    await expect(packEntry).toContainText('Pack');
    await expect(packEntry).toContainText('hooks 1');
    await expect(packEntry).toHaveAttribute('data-source', 'pack');
    await expect(page.locator('#device-builtin-list .device-entry')).toHaveCount(builtinBefore + 1);
    await expect(page.locator('#device-builtin-count')).toHaveText(String(builtinBefore + 1));
    await expect(page.locator('#device-custom-list .device-entry')).toHaveCount(0);
    await expect(page.locator('#device-profile-json')).toHaveValue(draftBefore);

    // deviceLibrary exposes the Pack as a read-only builtin from source "pack" with hook metadata.
    const after = await library(page);
    expect(after.length).toBe(before.length + 1);
    const pack = after.find((device) => device.id === 'pack.hook-sensor');
    expect(pack).toBeTruthy();
    expect(pack.builtin).toBe(true);
    expect(pack.source).toBe('pack');
    expect(pack.external).toBe(true);
    expect(pack.name).toBe('Pack 钩子传感器');
    expect(pack.address).toBe('02:00:00:00:00:B1');
    expect(pack.hookCount).toBe(1);
    expect(pack.hookNames).toEqual(['onRead']);
    expect(pack.profile.id).toBe('pack.hook-sensor');
    expect(pack.profile.gatt.services[0].characteristics).toHaveLength(3);
    for (const previous of before) {
      const current = after.find((device) => device.id === previous.id);
      expect(current?.source).toBe(previous.source);
      expect(current?.builtin).toBe(previous.builtin);
    }

    // Selecting the Pack opens a read-only editor with save/delete disabled.
    await packEntry.click();
    await expect(page.locator('#device-profile-json')).toHaveAttribute('readonly', '');
    await expect(page.locator('#device-name')).toHaveAttribute('readonly', '');
    await expect(page.locator('#device-name')).toHaveValue('Pack 钩子传感器');
    await expect(page.locator('#device-kind')).toContainText('外部 Pack');
    await expect(page.locator('#device-kind')).toContainText('只读');
    await expect(page.locator('#device-save-state')).toContainText('外部 Pack 只读');
    await expect(page.locator('#device-save')).toBeDisabled();
    await expect(page.locator('#device-delete')).toBeDisabled();
    await expect(page.locator('#device-insert-stream')).toBeDisabled();
    await expect(page.locator('#device-insert-rule')).toBeDisabled();
    await expect(page.locator('#device-gatt-count')).toContainText('1 个服务');
    await expect(page.locator('#device-gatt-count')).toContainText('3 个特征');

    // The backend rejects mutation and deletion too, and the Pack stays in the library.
    const guards = await page.evaluate(async ({ id, profile: packProfile }) => {
      const removal = await window.bleBridge.deleteDevice(id);
      const save = await window.bleBridge.saveDevice(packProfile);
      return { removal: removal?.error ?? null, save: save?.error ?? null };
    }, { id: 'pack.hook-sensor', profile: pack.profile });
    expect(guards.removal).toContain('不可删除');
    expect(guards.save).toContain('不可修改');
    await expect.poll(async () => (await library(page)).some((device) => device.id === 'pack.hook-sensor')).toBe(true);

    // Start generic device mode with the imported Pack from the live workbench.
    await page.getByRole('button', { name: '联调台', exact: true }).click();
    await page.locator('#listener-profile').selectOption('device');
    await expect(page.locator('#device-source-field')).toBeVisible();
    await expect(page.locator('#device-source')).toContainText('Pack 钩子传感器');
    await page.locator('#device-source').selectOption('pack.hook-sensor');
    await expect(page.locator('#device-summary')).toContainText('Pack 钩子传感器');
    await expect(page.locator('#device-summary')).toContainText('02:00:00:00:00:B1');
    await expect(page.locator('#device-summary')).toContainText('1 个服务');
    await expect(page.locator('#device-summary')).toContainText('3 个特征');
    await expect(page.locator('#fixture-service')).toHaveText('FFE0');
    await expect(page.locator('#fixture-write')).toHaveText('FFE2');
    await expect(page.locator('#fixture-notify')).toHaveText('FFE1');

    await page.locator('#port').fill(String(await unusedPort()));
    await page.locator('#start').click();
    await expect(page.locator('#status')).toHaveText('监听中');
    await expect(page.locator('#device-state')).toBeEnabled();
    await expect(page.locator('#device-state')).toHaveValue(/"temperature": 24/);

    const peer = await client(await page.locator('#endpoint').textContent());
    try {
      await peer.rpc('scan.start', { scanId: 'pack-scan', serviceUuids: [uuid128('FFE0')] });
      await expect.poll(() => peer.events.find((frame) => frame.event === 'scan.result')?.address).toBe('02:00:00:00:00:B1');
      const scan = peer.events.find((frame) => frame.event === 'scan.result');
      expect(scan.deviceId).toBe('f1e2d3c4-b5a6-4789-8abc-def012345678');
      expect(scan.name).toBeTruthy();

      const connectionId = 'pack-hook-link';
      await peer.rpc('connect', { connectionId, deviceId: 'f1e2d3c4-b5a6-4789-8abc-def012345678' });
      const discovery = await peer.rpc('discover', { connectionId });
      expect(discovery.services).toHaveLength(1);
      expect(discovery.services[0].characteristics).toHaveLength(3);

      // The onRead hook overrides the declarative FFE3 value ([24, 55]) with [0xAA, 0xBB, 0xCC].
      const hooked = await peer.rpc('read', { connectionId, serviceUuid: uuid128('FFE0'), characteristicUuid: uuid128('FFE3') });
      expect([...Buffer.from(hooked.value, 'base64')]).toEqual([0xAA, 0xBB, 0xCC]);

      // Other characteristics keep their declarative read value, so the hook is selective.
      const telemetry = await peer.rpc('read', { connectionId, serviceUuid: uuid128('FFE0'), characteristicUuid: uuid128('FFE1') });
      expect([...Buffer.from(telemetry.value, 'base64')]).toEqual([0x01, 0x18, 0x37, 0x00]);

      // The running snapshot points at the Pack device and carries the Pack's initial state.
      const running = await page.evaluate(async () => (await window.bleBridge.snapshot()).state);
      expect(running.activeDevice?.id).toBe('pack.hook-sensor');
      expect(running.activeDevice?.builtin).toBe(true);
      const runningState = await peer.rpc('read', { connectionId, serviceUuid: uuid128('FFE0'), characteristicUuid: uuid128('FFE3') });
      expect([...Buffer.from(runningState.value, 'base64')]).toEqual([0xAA, 0xBB, 0xCC]);
    } finally {
      peer.socket.terminate();
    }

    await page.locator('#stop').click();
    await expect(page.locator('#status')).toHaveText('未监听');
    await expect(page.locator('#device-state')).toBeDisabled();

    // The Pack remains listed after the run and is still badged as a read-only Pack.
    await page.getByRole('button', { name: '设备库', exact: true }).click();
    const stillListed = page.locator('#device-builtin-list [data-device-id="pack.hook-sensor"]');
    await expect(stillListed).toBeVisible();
    await expect(stillListed).toContainText('Pack');
    await expect(stillListed).toContainText('hooks 1');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('rejects invalid Pack files without changing the device library or current draft, and rejects duplicate imports', async ({ page }) => {
  const dir = await mkdtemp(join(tmpdir(), 'ble2wifi-pack-invalid-'));
  try {
    await openDevices(page);
    const before = await library(page);
    const entryCountBefore = await page.locator('#device-builtin-list .device-entry').count();
    const draftBefore = await page.locator('#device-profile-json').inputValue();
    const feedback = page.locator('#device-feedback');
    const entries = page.locator('#device-builtin-list .device-entry');

    // A module without a default `pack` export fails to load.
    const noExport = join(dir, 'no-export.mjs');
    await writeFile(noExport, "export const notAPack = { id: 'nope' };\n", 'utf8');
    await page.locator('#device-import-pack-file').setInputFiles(noExport);
    await expect(feedback).toContainText('导入 Pack 失败');
    await expect(feedback).toHaveClass(/error/);
    await expect(entries).toHaveCount(entryCountBefore);
    expect(await library(page)).toEqual(before);
    await expect(page.locator('#device-profile-json')).toHaveValue(draftBefore);

    // A syntactically valid module with an unsupported hook name is rejected by Pack validation.
    const badHook = join(dir, 'bad-hook.mjs');
    await writeFile(badHook, [
      'export default {',
      "  profile: { schemaVersion: 3, id: 'pack.bad-hook', name: '坏 Hook',",
      "    peripheral: { address: '02:00:00:00:00:B2' },",
      "    gatt: { services: [{ uuid: 'FFF0', characteristics: [{ uuid: 'FFF1', properties: ['read'] }] }] } },",
      '  hooks: { onExplode() {} },',
      '};', ''
    ].join('\n'), 'utf8');
    await page.locator('#device-import-pack-file').setInputFiles(badHook);
    await expect(feedback).toContainText('导入 Pack 失败');
    await expect(feedback).toContainText('onExplode');
    await expect(feedback).toHaveClass(/error/);
    await expect(entries).toHaveCount(entryCountBefore);
    expect(await library(page)).toEqual(before);
    await expect(page.locator('#device-profile-json')).toHaveValue(draftBefore);

    // An invalid DeviceProfile inside a Pack is rejected with an error, not a partial import.
    const badProfile = join(dir, 'bad-profile.mjs');
    await writeFile(badProfile, [
      'export default {',
      "  profile: { schemaVersion: 2, id: 'pack.bad-profile', name: '坏 Profile', gatt: { services: [] } },",
      '  hooks: { onRead: () => [1] },',
      '};', ''
    ].join('\n'), 'utf8');
    await page.locator('#device-import-pack-file').setInputFiles(badProfile);
    await expect(feedback).toContainText('导入 Pack 失败');
    await expect(feedback).toHaveClass(/error/);
    await expect(entries).toHaveCount(entryCountBefore);
    expect(await library(page)).toEqual(before);
    await expect(page.locator('#device-profile-json')).toHaveValue(draftBefore);

    // Importing a valid Pack works once; importing the same id again is rejected and leaves one entry.
    const profile = await loadExampleProfile('pack.dup-sensor', '重复 Pack 测试', '02:00:00:00:00:B3',
      'f1e2d3c4-b5a6-4789-8abc-def012345679');
    const duplicate = join(dir, 'dup-sensor.mjs');
    await writeFile(duplicate, packSource(profile), 'utf8');
    await page.locator('#device-import-pack-file').setInputFiles(duplicate);
    await expect(feedback).toContainText('已加载 Pack');
    await expect(feedback).toContainText('重复 Pack 测试');
    await expect(feedback).not.toHaveClass(/error/);
    await expect(entries).toHaveCount(entryCountBefore + 1);
    const afterFirst = await library(page);
    expect(afterFirst.length).toBe(before.length + 1);
    expect(afterFirst.find((device) => device.id === 'pack.dup-sensor')?.source).toBe('pack');
    await page.locator('#device-import-pack-file').setInputFiles(duplicate);
    await expect(feedback).toContainText('导入 Pack 失败');
    await expect(feedback).toContainText('已存在');
    await expect(feedback).toHaveClass(/error/);
    await expect(entries).toHaveCount(entryCountBefore + 1);
    expect((await library(page)).length).toBe(before.length + 1);
    await expect(page.locator('#device-custom-list .device-entry')).toHaveCount(0);
    await expect(page.locator('#device-profile-json')).toHaveValue(draftBefore);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('imports a ble2wifi capture as an unsaved GATT skeleton draft and saves it', async ({ page, request }) => {
  await openDevices(page);
  const before = await library(page);
  const captureText = await readFile(new URL('../../examples/custom-device/capture.json', import.meta.url), 'utf8');
  const capture = JSON.parse(captureText);
  const feedback = page.locator('#device-feedback');

  await expect(page.locator('#device-import-capture')).toBeVisible();
  await expect(page.locator('#device-import-capture')).toBeEnabled();
  await expect(page.locator('#device-import-capture')).toHaveText('导入抓包');
  await expect(page.locator('#device-import-capture-file')).toHaveAttribute('accept', /\.json/);

  // The bridge action converts the capture into { profile } without touching the saved device library.
  const direct = await page.evaluate(async (input) => {
    const response = await window.bleBridge.captureToProfile(input);
    return { value: response.value ?? null, error: response.error ?? null };
  }, capture);
  expect(direct.error).toBeNull();
  expect(Object.keys(direct.value)).toEqual(['profile']);
  expect(direct.value.profile.id).toBe('custom-sensor');
  expect(direct.value.profile.gatt.services[0].characteristics).toHaveLength(3);
  expect(await library(page)).toEqual(before);

  await page.locator('#device-import-capture-file').setInputFiles({ name: 'capture.json', mimeType: 'application/json',
    buffer: Buffer.from(captureText) });
  await expect(feedback).toBeVisible();
  await expect(feedback).toContainText('已从抓包');
  await expect(feedback).toContainText('GATT 骨架');
  await expect(feedback).toContainText('当前值');
  await expect(feedback).toContainText('behavior');
  await expect(feedback).toContainText('尚未保存');
  await expect(feedback).not.toHaveClass(/error/);

  const draftText = await page.locator('#device-profile-json').inputValue();
  const draft = JSON.parse(draftText);
  expect(draft.schemaVersion).toBe(3);
  expect(draft.id).toBe('custom-sensor');
  expect(draft.name).toBe('Custom Sensor');
  expect(draft.description).toContain('Generated from ble2wifi-capture capture');
  expect(draft.description).toContain('Custom Sensor');
  expect(draft.peripheral).toMatchObject({ name: 'Custom-Sensor', address: '02:00:00:00:00:A0',
    deviceId: '6d2c1a90-5e4b-4c1e-9a71-3f8d2b6c4a10' });
  expect(draft.gatt.services).toHaveLength(1);
  const [service] = draft.gatt.services;
  expect(service.uuid).toBe('0000ffe0-0000-1000-8000-00805f9b34fb');
  expect(service.characteristics.map((characteristic) => characteristic.uuid)).toEqual([
    '0000ffe1-0000-1000-8000-00805f9b34fb',
    '0000ffe2-0000-1000-8000-00805f9b34fb',
    '0000ffe3-0000-1000-8000-00805f9b34fb',
  ]);
  expect(service.characteristics.map((characteristic) => characteristic.value)).toEqual(['01 18 37 00', '', '1A 37']);
  expect(service.characteristics.map((characteristic) => characteristic.properties)).toEqual([
    ['read', 'notify'], ['writeWithoutResponse', 'write'], ['read'],
  ]);
  expect(draft.behavior).toEqual({});

  await expect(page.locator('#device-name')).toHaveValue('Custom Sensor');
  await expect(page.locator('#device-description')).toHaveValue(draft.description);
  await expect(page.locator('#device-address')).toHaveValue('02:00:00:00:00:A0');
  await expect(page.locator('#device-heading')).toHaveText('Custom Sensor');
  await expect(page.locator('#device-kind')).toContainText('未保存草稿');
  await expect(page.locator('#device-save-state')).toContainText('未保存');
  await expect(page.locator('#device-save')).toBeEnabled();
  await expect(page.locator('#device-profile-json')).not.toHaveAttribute('readonly', '');
  await expect(page.locator('#device-json-error')).toBeHidden();

  await expect(page.locator('#device-gatt-count')).toHaveText('1 个服务 · 3 个特征');
  const gattItems = page.locator('#device-gatt-summary .device-characteristics li');
  await expect(gattItems).toHaveCount(3);
  for (const [index, uuid] of ['FFE1', 'FFE2', 'FFE3'].entries()) {
    await expect(gattItems.nth(index).locator('code')).toHaveText(uuid);
  }
  await expect(gattItems.nth(0)).toContainText('notify');
  await expect(gattItems.nth(1)).toContainText('writeWithoutResponse');
  await expect(gattItems.nth(2)).toContainText('read');
  await expect(page.locator('#device-behavior-summary')).toContainText('行为：0 条流 · 0 条规则');

  // Only the editor draft changed: the device library and its persisted file stay untouched until save.
  await expect(page.locator('#device-custom-list .device-entry')).toHaveCount(0);
  await expect(page.locator('#device-custom-count')).toHaveText('0');
  expect(await library(page)).toEqual(before);

  await page.locator('#device-save').click();
  await expect(page.locator('#device-feedback')).toContainText('已保存');
  await expect(page.locator('#device-custom-list .device-entry')).toHaveCount(1);
  await expect(page.locator('#device-custom-list .device-entry')).toContainText('Custom Sensor');
  await expect(page.locator('#device-kind')).toContainText('自定义');
  await expect(page.locator('#device-save-state')).toContainText('已保存');
  await expect(page.locator('#device-save')).toBeDisabled();
  const after = await library(page);
  expect(after.length).toBe(before.length + 1);
  const saved = after.find((device) => device.id === 'custom-sensor');
  expect(saved?.builtin).toBe(false);
  expect(saved?.source).toBe('custom');
  expect(saved?.name).toBe('Custom Sensor');
  expect(saved?.address).toBe('02:00:00:00:00:A0');
  expect(saved?.characteristicCount).toBe(3);
  expect(saved?.profile.gatt.services[0].characteristics.map((characteristic) => characteristic.value))
    .toEqual(['01 18 37 00', '', '1A 37']);

  // The captured device survives a backend restart from devices.json.
  await request.post('/__test/restart');
  await page.reload();
  await openDevices(page);
  await expect(page.locator('#device-custom-list .device-entry')).toHaveCount(1);
  await expect(page.locator('#device-custom-list .device-entry')).toContainText('Custom Sensor');
  await page.locator('#device-custom-list .device-entry').click();
  await expect(page.locator('#device-name')).toHaveValue('Custom Sensor');
  await expect(page.locator('#device-gatt-count')).toHaveText('1 个服务 · 3 个特征');
});

test('rejects malformed or invalid capture files without changing the current draft or device library', async ({ page }) => {
  await openDevices(page);
  let dialogs = 0;
  page.on('dialog', () => { dialogs += 1; });
  const feedback = page.locator('#device-feedback');

  // Start from a dirty unsaved draft so any accidental replacement or discard prompt is detectable.
  await page.locator('#device-copy').click();
  await expect(page.locator('#device-kind')).toContainText('草稿');
  const before = await library(page);
  const draftBefore = await page.locator('#device-profile-json').inputValue();
  const nameBefore = await page.locator('#device-name').inputValue();
  await expect(page.locator('#device-save-state')).toContainText('未保存');

  // 1) Malformed JSON never reaches the bridge.
  await page.locator('#device-import-capture-file').setInputFiles({ name: 'broken-capture.json', mimeType: 'application/json',
    buffer: Buffer.from('{ "format": "ble2wifi-capture", "steps": [') });
  await expect(feedback).toContainText('导入抓包失败');
  await expect(feedback).toContainText('JSON');
  await expect(feedback).toHaveClass(/error/);
  await expect(page.locator('#device-profile-json')).toHaveValue(draftBefore);
  await expect(page.locator('#device-name')).toHaveValue(nameBefore);
  await expect(page.locator('#device-kind')).toContainText('草稿');
  expect(await library(page)).toEqual(before);

  // 2) A JSON object with the wrong capture format is rejected by validateCapture and its message passes through.
  await page.locator('#device-import-capture-file').setInputFiles({ name: 'wrong-format.json', mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify({ format: 'not-a-capture', version: 1, name: '错误格式',
      steps: [{ op: 'scan.start', result: { ok: true } }] }, null, 2)) });
  await expect(feedback).toContainText('导入抓包失败');
  await expect(feedback).toContainText('capture.format');
  await expect(feedback).toContainText('ble2wifi-capture');
  await expect(feedback).toHaveClass(/error/);
  await expect(page.locator('#device-profile-json')).toHaveValue(draftBefore);
  await expect(page.locator('#device-name')).toHaveValue(nameBefore);
  expect(await library(page)).toEqual(before);

  // 3) A structurally valid capture with no discover result has no GATT to restore and is rejected.
  await page.locator('#device-import-capture-file').setInputFiles({ name: 'no-discover.json', mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify({ format: 'ble2wifi-capture', version: 1, name: '没有发现步骤',
      steps: [{ op: 'scan.start', fields: { scanId: 'scan-1' }, result: { ok: true } }] }, null, 2)) });
  await expect(feedback).toContainText('导入抓包失败');
  await expect(feedback).toContainText('discover');
  await expect(feedback).toHaveClass(/error/);
  await expect(page.locator('#device-profile-json')).toHaveValue(draftBefore);
  await expect(page.locator('#device-name')).toHaveValue(nameBefore);
  await expect(page.locator('#device-save-state')).toContainText('未保存');
  await expect(page.locator('#device-kind')).toContainText('草稿');
  await expect(page.locator('#device-json-error')).toBeHidden();
  expect(await library(page)).toEqual(before);
  await expect(page.locator('#device-custom-list .device-entry')).toHaveCount(0);
  expect(dialogs).toBe(0);
});
