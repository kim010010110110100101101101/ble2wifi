import { test, expect } from '@playwright/test';
import { createServer } from 'node:net';
import { once } from 'node:events';
import { WebSocket } from 'ws';
import { useChinese } from './language.mjs';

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

async function snapshot(page) {
  return page.evaluate(async () => (await window.bleBridge.snapshot()).state);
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

test('multi-device mode runs two devices, isolates state edits, restores after reload and keeps single mode', async ({ page }) => {
  test.setTimeout(60000);
  const devices = await library(page);
  const band = devices.find((device) => device.id === 'demo.heart-rate-band');
  const echo = devices.find((device) => device.id === 'demo.uart-echo');
  expect(band, 'demo.heart-rate-band').toBeTruthy();
  expect(echo, 'demo.uart-echo').toBeTruthy();
  const initialState = {
    [band.deviceId]: { heartRate: 72, battery: 86 },
    [echo.deviceId]: {},
  };

  await page.locator('#listener-profile').selectOption('device');
  await expect(page.locator('#device-source-field')).toBeVisible();
  await expect(page.locator('#device-multi-field')).toBeVisible();
  await expect(page.locator('#device-multi-mode')).not.toBeChecked();
  await expect(page.locator('#device-source-multi-field')).toBeHidden();
  await expect(page.locator('#device-state-target-field')).toBeHidden();

  await page.locator('#device-multi-mode').check();
  await expect(page.locator('#device-source-multi-field')).toBeVisible();
  await expect(page.locator('#device-source-field')).toBeHidden();
  await expect(page.locator('#device-source-multi')).toHaveAttribute('multiple', '');
  await expect.poll(() => page.locator('#device-source-multi').evaluate((select) => select.selectedOptions.length)).toBe(1);
  await page.locator('#device-source-multi').selectOption([band.id, echo.id]);
  const selectedIds = await page.locator('#device-source-multi').evaluate((select) =>
    Array.from(select.selectedOptions, (option) => option.value));
  expect(new Set(selectedIds)).toEqual(new Set([band.id, echo.id]));
  await expect(page.locator('#device-summary')).toContainText('2 台设备');
  for (const device of [band, echo]) {
    await expect(page.locator('#device-summary')).toContainText(device.name);
    await expect(page.locator('#device-summary')).toContainText(device.address);
  }

  await page.locator('#port').fill(String(await unusedPort()));
  await page.locator('#device-source-multi').evaluate((select) => {
    for (const option of select.options) option.selected = false;
    select.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await expect(page.locator('#device-summary')).toContainText('至少选择 1 台设备');
  await page.locator('#start').click();
  await expect(page.locator('#feedback')).toContainText('至少需要选择 1 台设备');
  await expect(page.locator('#status')).toHaveText('未监听');
  await page.locator('#device-source-multi').selectOption([band.id, echo.id]);

  await page.locator('#start').click();
  await expect(page.locator('#status')).toHaveText('监听中');
  await expect(page.locator('#listener-profile')).toBeDisabled();
  await expect(page.locator('#device-multi-mode')).toBeDisabled();
  await expect(page.locator('#device-source-multi')).toBeDisabled();
  await expect(page.locator('#device-source-field')).toBeHidden();
  await expect(page.locator('#device-source-multi-field')).toBeVisible();
  await expect(page.locator('#device-state-target-field')).toBeVisible();

  const running = await snapshot(page);
  expect(running.profile).toBe('device');
  expect(running.multiDevice).toBe(true);
  expect(running.activeDevices).toHaveLength(2);
  const activeIds = running.activeDevices.map((device) => device.id);
  expect(new Set(activeIds)).toEqual(new Set([band.id, echo.id]));
  expect(Object.keys(running.deviceStates).sort()).toEqual([band.deviceId, echo.deviceId].sort());
  expect(running.deviceStates[band.deviceId]).toEqual(initialState[band.deviceId]);
  expect(running.deviceStates[echo.deviceId]).toEqual(initialState[echo.deviceId]);
  expect(running.activeDevice.id).toBe(activeIds[0]);
  expect(running.deviceState).toEqual(running.deviceStates[running.activeDevices[0].deviceId]);
  const [firstDevice, secondDevice] = running.activeDevices;

  await expect(page.locator('#device-summary')).toContainText('2 台设备');
  for (const device of running.activeDevices) {
    await expect(page.locator('#device-summary')).toContainText(device.name);
    await expect(page.locator('#device-summary')).toContainText(device.address);
  }
  await expect(page.locator('#fixture-name')).toHaveValue(firstDevice.name);
  await expect(page.locator('#fixture-address')).toHaveValue(firstDevice.address);

  await expect(page.locator('#notify')).toBeDisabled();
  await expect(page.locator('#notify-multi-hint')).toBeVisible();
  await expect(page.locator('#notify-multi-hint')).toContainText('多设备');
  await expect(page.locator('#notify-multi-hint')).toContainText('手动通知');
  await expect(page.locator('#payload')).toBeDisabled();
  await expect(page.locator('#encoding')).toBeDisabled();
  await expect(page.locator('#link')).toBeDisabled();
  await expect(page.locator('#disconnect')).toBeDisabled();
  await expect(page.locator('#notify-target-field')).toBeHidden();

  await expect(page.locator('#device-state-target')).toHaveValue(firstDevice.deviceId);
  await expect(page.locator('#device-state-target option')).toHaveCount(2);
  await expect(page.locator('#device-state')).toBeEnabled();
  await expect(page.locator('#device-state')).toHaveValue(JSON.stringify(initialState[firstDevice.deviceId], null, 2));

  const peer = await client(await page.locator('#endpoint').textContent());
  let stopped = false;
  try {
    const notifiable = firstDevice.services.flatMap((service) => service.characteristics
      .map((characteristic) => ({ ...characteristic, serviceUuid: service.uuid })))
      .find((characteristic) => characteristic.notify || characteristic.indicate);
    expect(notifiable, 'notify characteristic on first device').toBeTruthy();
    await peer.rpc('connect', { connectionId: 'multi-link', deviceId: firstDevice.deviceId });
    await peer.rpc('subscribe', { connectionId: 'multi-link', serviceUuid: notifiable.serviceUuid,
      characteristicUuid: notifiable.uuid, enabled: true });
    await expect(page.locator('#link option')).toHaveCount(1);
    await expect(page.locator('#link')).toBeDisabled();
    await expect(page.locator('#disconnect')).toBeDisabled();
    await expect(page.locator('#notify')).toBeDisabled();
    await expect(page.locator('#notify-multi-hint')).toBeVisible();

    const firstNext = firstDevice.id === band.id ? { heartRate: 111, battery: 77 } : { echoCount: 3 };
    await page.locator('#device-state').fill(JSON.stringify(firstNext));
    await page.locator('#device-state-apply').click();
    await expect(page.locator('#feedback')).toHaveText('设备状态已应用');
    await expect.poll(async () => (await snapshot(page)).deviceStates[firstDevice.deviceId]).toEqual(firstNext);
    const afterFirst = await snapshot(page);
    expect(afterFirst.deviceStates[secondDevice.deviceId]).toEqual(initialState[secondDevice.deviceId]);
    expect(afterFirst.deviceState).toEqual(afterFirst.deviceStates[firstDevice.deviceId]);
    await expect(page.locator('#device-state')).toHaveValue(JSON.stringify(firstNext, null, 2));

    await page.locator('#device-state-target').selectOption(secondDevice.deviceId);
    await expect(page.locator('#device-state')).toHaveValue(JSON.stringify(initialState[secondDevice.deviceId], null, 2));
    await page.locator('#device-state').fill('{"unsaved": true}');
    await page.locator('#device-state-target').selectOption(firstDevice.deviceId);
    await expect(page.locator('#device-state')).not.toHaveValue(/unsaved/);
    await expect(page.locator('#device-state')).toHaveValue(JSON.stringify(firstNext, null, 2));
    await page.locator('#device-state-target').selectOption(secondDevice.deviceId);
    await expect(page.locator('#device-state')).toHaveValue(JSON.stringify(initialState[secondDevice.deviceId], null, 2));

    const secondNext = secondDevice.id === band.id ? { heartRate: 124, battery: 66 } : { echoCount: 9 };
    await page.locator('#device-state').fill(JSON.stringify(secondNext));
    await page.locator('#device-state-apply').click();
    await expect(page.locator('#feedback')).toHaveText('设备状态已应用');
    await expect.poll(async () => (await snapshot(page)).deviceStates[secondDevice.deviceId]).toEqual(secondNext);
    const afterSecond = await snapshot(page);
    expect(afterSecond.deviceStates[firstDevice.deviceId]).toEqual(firstNext);
    expect(afterSecond.deviceStates[secondDevice.deviceId]).toEqual(secondNext);
    expect(afterSecond.deviceState).toEqual(afterSecond.deviceStates[firstDevice.deviceId]);

    await page.reload();
    await expect(page.locator('#listener-profile')).toHaveValue('device');
    await expect(page.locator('#status')).toHaveText('监听中');
    await expect(page.locator('#listener-profile')).toBeDisabled();
    await expect(page.locator('#device-multi-mode')).toBeChecked();
    await expect(page.locator('#device-multi-mode')).toBeDisabled();
    await expect(page.locator('#device-source-multi-field')).toBeVisible();
    await expect(page.locator('#device-source-field')).toBeHidden();
    await expect(page.locator('#device-source-multi')).toBeDisabled();
    await expect.poll(() => page.locator('#device-source-multi').evaluate((select) =>
      Array.from(select.selectedOptions, (option) => option.value).sort())).toEqual(activeIds.slice().sort());
    await expect(page.locator('#device-summary')).toContainText('2 台设备');
    for (const device of running.activeDevices) {
      await expect(page.locator('#device-summary')).toContainText(device.name);
      await expect(page.locator('#device-summary')).toContainText(device.address);
    }
    await expect(page.locator('#device-state-target-field')).toBeVisible();
    await expect(page.locator('#device-state-target option')).toHaveCount(2);
    await expect(page.locator('#device-state-target')).toHaveValue(activeIds[0] === firstDevice.id ? firstDevice.deviceId : secondDevice.deviceId);
    await expect(page.locator('#device-state')).toHaveValue(JSON.stringify(afterSecond.deviceStates[firstDevice.deviceId], null, 2));
    await expect(page.locator('#notify')).toBeDisabled();
    await expect(page.locator('#notify-multi-hint')).toBeVisible();

    await page.locator('#stop').click();
    stopped = true;
    await expect(page.locator('#status')).toHaveText('未监听');
    await expect.poll(() => peer.socket.readyState).toBe(WebSocket.CLOSED);
    await expect(page.locator('#listener-profile')).toBeEnabled();
    await expect(page.locator('#device-multi-mode')).toBeEnabled();
    await expect(page.locator('#device-multi-mode')).toBeChecked();
    await expect(page.locator('#device-source-multi')).toBeEnabled();
    await expect(page.locator('#device-source-multi-field')).toBeVisible();
    await expect(page.locator('#device-source-field')).toBeHidden();
    await expect(page.locator('#device-summary')).toContainText('2 台设备');
    await expect(page.locator('#device-state')).toBeDisabled();
    await expect(page.locator('#device-state')).toHaveValue('');
    await expect(page.locator('#device-state-target-field')).toBeHidden();
    await expect(page.locator('#notify-multi-hint')).toBeHidden();
    const stoppedSnapshot = await snapshot(page);
    expect(stoppedSnapshot.endpoint).toBeNull();
    expect(stoppedSnapshot.profile).toBeNull();
    expect(stoppedSnapshot.multiDevice).toBe(false);
    expect(stoppedSnapshot.activeDevice).toBeNull();
    expect(stoppedSnapshot.deviceState).toBeNull();
    expect(stoppedSnapshot.activeDevices).toEqual([]);
    expect(stoppedSnapshot.deviceStates).toEqual({});

    await page.locator('#device-multi-mode').uncheck();
    await expect(page.locator('#device-source-field')).toBeVisible();
    await expect(page.locator('#device-source-multi-field')).toBeHidden();
    await page.locator('#device-source').selectOption(band.id);
    await expect(page.locator('#device-summary')).toContainText(band.serviceCount + ' 个服务');
    await expect(page.locator('#device-summary')).toContainText(band.characteristicCount + ' 个特征');
    await page.locator('#port').fill(String(await unusedPort()));
    await page.locator('#start').click();
    await expect(page.locator('#status')).toHaveText('监听中');
    const single = await snapshot(page);
    expect(single.profile).toBe('device');
    expect(single.multiDevice).toBe(false);
    expect(single.activeDevices.map((device) => device.id)).toEqual([band.id]);
    expect(single.activeDevice.id).toBe(band.id);
    expect(Object.keys(single.deviceStates)).toEqual([band.deviceId]);
    expect(single.deviceState).toEqual({ heartRate: 72, battery: 86 });
    await expect(page.locator('#device-source-field')).toBeVisible();
    await expect(page.locator('#device-source-multi-field')).toBeHidden();
    await expect(page.locator('#device-state-target-field')).toBeHidden();
    await expect(page.locator('#device-state')).toHaveValue(/"heartRate": 72/);
    await expect(page.locator('#notify-multi-hint')).toBeHidden();
    await expect(page.locator('#device-multi-mode')).not.toBeChecked();
    await page.locator('#stop').click();
    await expect(page.locator('#status')).toHaveText('未监听');
  } finally {
    if (!stopped) { try { peer.socket.terminate(); } catch {} }
  }
});

test('multi-device mode accepts a single selected device and sends state with its deviceId', async ({ page }) => {
  const devices = await library(page);
  const band = devices.find((device) => device.id === 'demo.heart-rate-band');
  expect(band, 'demo.heart-rate-band').toBeTruthy();
  await page.locator('#listener-profile').selectOption('device');
  await page.locator('#device-multi-mode').check();
  await page.locator('#device-source-multi').selectOption([band.id]);
  await expect.poll(() => page.locator('#device-source-multi').evaluate((select) =>
    Array.from(select.selectedOptions, (option) => option.value))).toEqual([band.id]);
  await page.locator('#port').fill(String(await unusedPort()));
  await page.locator('#start').click();
  await expect(page.locator('#status')).toHaveText('监听中');
  const running = await snapshot(page);
  expect(running.multiDevice).toBe(true);
  expect(running.activeDevices).toHaveLength(1);
  expect(running.activeDevices[0].id).toBe(band.id);
  expect(running.activeDevice.id).toBe(band.id);
  expect(Object.keys(running.deviceStates)).toEqual([band.deviceId]);
  expect(running.deviceStates[band.deviceId]).toEqual({ heartRate: 72, battery: 86 });
  await expect(page.locator('#device-multi-mode')).toBeChecked();
  await expect(page.locator('#device-multi-mode')).toBeDisabled();
  await expect(page.locator('#device-source-multi-field')).toBeVisible();
  await expect(page.locator('#device-source-field')).toBeHidden();
  await expect(page.locator('#device-summary')).toContainText('1 台设备');
  await expect(page.locator('#device-summary')).toContainText(band.name);
  await expect(page.locator('#device-summary')).toContainText(band.address);
  await expect(page.locator('#device-state-target-field')).toBeVisible();
  await expect(page.locator('#device-state-target option')).toHaveCount(1);
  await expect(page.locator('#device-state-target')).toHaveValue(band.deviceId);
  await expect(page.locator('#notify')).toBeDisabled();
  await expect(page.locator('#notify-multi-hint')).toBeVisible();
  const next = { heartRate: 99, battery: 55 };
  await page.locator('#device-state').fill(JSON.stringify(next));
  await page.locator('#device-state-apply').click();
  await expect(page.locator('#feedback')).toHaveText('设备状态已应用');
  await expect.poll(async () => (await snapshot(page)).deviceStates[band.deviceId]).toEqual(next);
  const applied = await snapshot(page);
  expect(applied.deviceState).toEqual(next);
  await expect(page.locator('#device-state')).toHaveValue(JSON.stringify(next, null, 2));
  await page.locator('#stop').click();
  await expect(page.locator('#status')).toHaveText('未监听');
  await expect(page.locator('#device-multi-mode')).toBeChecked();
  const stopped = await snapshot(page);
  expect(stopped.activeDevices).toEqual([]);
  expect(stopped.deviceStates).toEqual({});
  expect(stopped.multiDevice).toBe(false);
});
