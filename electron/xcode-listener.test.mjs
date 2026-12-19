import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { saveXcodeListener } from './xcode-listener.mjs';

test('Xcode builds use the live listener and drop expired credentials from incremental builds',
  { skip: process.platform !== 'darwin' }, (context) => {
    const home = mkdtempSync(join(tmpdir(), 'ble2wifi-xcode-'));
    context.after(() => rmSync(home, { recursive: true, force: true }));
    const sourceDirectory = join(home, 'Library/Application Support/BLE2WiFi');
    const source = join(sourceDirectory, 'xcode-listener.json');
    const resources = 'Debug App.app';
    const destination = join(home, resources, 'BLE2WiFiListener.json');
    mkdirSync(sourceDirectory, { recursive: true });
    mkdirSync(join(home, resources));
    const script = fileURLToPath(new URL('../ios/sdk/scripts/prepare-xcode-listener.sh', import.meta.url));
    const build = (configuration = 'Debug', action = 'build') => execFileSync('/bin/sh', [script], {
      env: { ...process.env, HOME: home, CONFIGURATION: configuration,
        ACTION: action, TARGET_BUILD_DIR: home, UNLOCALIZED_RESOURCES_FOLDER_PATH: resources },
    });

    const first = { endpoint: 'ws://192.0.2.5:8765/ble', token: 'first-test-token' };
    saveXcodeListener(source, first);
    build();
    assert.deepEqual(JSON.parse(readFileSync(destination, 'utf8')), { ...first, pid: process.pid });
    assert.equal(statSync(source).mode & 0o777, 0o600);
    assert.equal(statSync(destination).mode & 0o777, 0o600);

    const next = { endpoint: 'ws://192.0.2.6:8766/ble', token: 'second-test-token' };
    saveXcodeListener(source, next);
    build();
    assert.deepEqual(JSON.parse(readFileSync(destination, 'utf8')), { ...next, pid: process.pid });
    build('Release');
    assert.equal(existsSync(destination), false);

    build();
    build('Debug', 'install');
    assert.equal(existsSync(destination), false);

    build();
    writeFileSync(source, JSON.stringify({ ...next, pid: 0 }));
    build();
    assert.equal(existsSync(destination), false);

    saveXcodeListener(source, next);
    build();
    saveXcodeListener(source);
    build();
    assert.equal(existsSync(source), false);
    assert.equal(existsSync(destination), false);
  });
