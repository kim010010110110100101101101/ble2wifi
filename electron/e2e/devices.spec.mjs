import { test, expect } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { once } from 'node:events';
import { WebSocket } from 'ws';

const uuid128 = (value) => {
  const text = String(value).trim().toLowerCase();
  if (/^[0-9a-f]{4}$/.test(text)) return '0000' + text + '-0000-1000-8000-00805f9b34fb';
  if (/^[0-9a-f]{8}$/.test(text)) return text + '-0000-1000-8000-00805f9b34fb';
  return text;
};
const shortUuid = (value) => uuid128(value).replace(/^0000([\da-f]{4})-0000-1000-8000-00805f9b34fb$/i, '$1').toUpperCase();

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
  await expect(page.locator('#device-behavior-summary')).toContainText('设置心率');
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
  await expect(page.locator('#device-behavior-summary')).toContainText('设置心率');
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
  expect(saved.profile.behavior.rules.some((rule) => rule.name === '设置心率')).toBe(true);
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
