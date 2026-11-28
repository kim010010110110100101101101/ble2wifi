import { once } from 'node:events';
import { execFile, spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { compileMock } from './mock.mjs';
import { compileProject } from './project.mjs';
import { startSimulator } from './server.mjs';
import { decodeVciTrace, parseVciTrace } from './vci-replay.mjs';

function startProject(name) {
  const source = readFileSync(new URL('../electron/' + name, import.meta.url), 'utf8');
  const settings = compileProject(JSON.parse(source));
  const rules = compileMock(source, { maxPayloadBytes: settings.codec.requestBodyLimit,
    maxResponsePayloadBytes: settings.codec.responseBodyLimit, allowEmpty: settings.codec.framed });
  return startSimulator({ port: 0, project: { ...settings, ...rules } });
}

const endpoint = (server) => 'ws://127.0.0.1:' + server.address().port + '/ble';
const demoDirectory = fileURLToPath(new URL('../ios/demo/', import.meta.url));
const bundle = 'dev.ble2wifi.iosdemo';
const exec = promisify(execFile);

async function runSdkTests(servers) {
  const [payload, expected] = readFileSync(new URL('../ios/demo/vci-smoke.txt', import.meta.url), 'utf8').trim().split('\n')
    .map((hex) => Buffer.from(hex, 'hex').toString('base64'));
  const child = spawn('xcrun', ['swift', 'test', ...process.argv.slice(2)], {
    cwd: fileURLToPath(new URL('../ios/sdk/', import.meta.url)), stdio: 'inherit',
    env: { ...process.env, BLE2WIFI_TEST_URL: endpoint(servers[0]), BLE2WIFI_FRAMED_TEST_URL: endpoint(servers[1]),
      BLE2WIFI_ECU_TEST_URL: endpoint(servers[2]),
      BLE2WIFI_FRAMED_TEST_PAYLOAD: payload, BLE2WIFI_FRAMED_TEST_EXPECTED: expected },
  });
  const [code] = await once(child, 'exit');
  process.exitCode = code ?? 1;
}

async function runSimulatorTests(servers, device, tcTrace) {
  if (!device) throw new Error('Pass the UDID of a booted iOS simulator');
  const work = mkdtempSync(join(tmpdir(), 'ble2wifi-ios-simulator-'));
  try {
    const build = spawn('xcodebuild', ['-workspace', 'BLE2WiFiDemo.xcworkspace', '-scheme', 'BLE2WiFiDemo',
      '-configuration', 'Debug', '-destination', 'id=' + device, '-derivedDataPath', work,
      'CODE_SIGNING_ALLOWED=NO', '-quiet', 'build'], { cwd: demoDirectory, stdio: 'inherit' });
    const [code] = await once(build, 'exit');
    if (code !== 0) throw new Error('Swift Demo build failed');
    await exec('xcrun', ['simctl', 'install', device, join(work, 'Build/Products/Debug-iphonesimulator/BLE2WiFiDemo.app')]);
    let scenarios = [
      { argument: '--vci-ecu-smoke', result: 'VCI ECU diagnostics', server: servers[0] },
      { argument: '--elm327-smoke', result: 'ELM327 diagnostics', server: servers[1] },
    ];
    if (tcTrace) {
      const { stdout } = await exec('xcrun', ['simctl', 'get_app_container', device, bundle, 'data']);
      const documents = join(stdout.trim(), 'Documents');
      mkdirSync(documents, { recursive: true });
      const name = 'TC log replay';
      const steps = tcTrace.exchanges.filter(({ responses }) => responses.length).map(({ line, request, responses }) => ({
        name: 'Capture line ' + line,
        request: request.toString('hex'),
        expected: Buffer.concat(responses).toString('hex'),
      }));
      writeFileSync(join(documents, 'tc-replay.json'), JSON.stringify({ name, sessions: [steps], gatt: tcTrace.gatt }), { mode: 0o600 });
      scenarios = [{ argument: '--tc-replay', result: name, server: servers[0] }];
    }
    for (const { argument, result, server } of scenarios) {
      const { stdout } = await exec('xcrun', ['simctl', 'launch', '--terminate-running-process', device, bundle, argument], {
        env: { ...process.env, SIMCTL_CHILD_BLE2WIFI_DEMO_URL: endpoint(server), SIMCTL_CHILD_BLE2WIFI_DEMO_TOKEN: '' },
      });
      const pid = /: (\d+)\s*$/.exec(stdout)?.[1];
      if (!pid) throw new Error('Simulator did not report the Swift Demo process ID');
      const predicate = 'processIdentifier == ' + pid + ' AND eventMessage BEGINSWITH "BLE2WiFiDemo: "';
      const deadline = Date.now() + 35_000;
      let trace = '';
      let outcome;
      while (!outcome && Date.now() < deadline) {
        const result = await exec('xcrun', ['simctl', 'spawn', device, 'log', 'show', '--last', '1m',
          '--style', 'compact', '--predicate', predicate], { timeout: 8000 });
        trace = result.stdout;
        outcome = /BLE2WiFiDemo: ((?:PASS|FAIL):[^\r\n]*)/.exec(trace)?.[1];
        if (!outcome) await delay(500);
      }
      for (const line of trace.split('\n')) {
        const message = line.split('BLE2WiFiDemo: ')[1];
        if (message && (!tcTrace || /^(Scan |Subscribed|PASS|FAIL)/.test(message))) console.log(message);
      }
      if (!outcome?.startsWith('PASS: ' + result + ' (')) throw new Error(outcome ?? result + ' did not finish');
    }
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

const simulatorMode = process.argv[2] === '--simulator';
const servers = [];
try {
  const tracePath = simulatorMode && process.argv[4];
  let trace;
  if (tracePath) {
    trace = parseVciTrace(decodeVciTrace(readFileSync(tracePath)));
    if (!trace.gatt) throw new Error('The iOS capture replay expects a TC 54 43 trace');
    servers.push(startSimulator({ port: Number(process.env.BLE2WIFI_TC_REPLAY_PORT ?? 0),
      vci: { name: 'BLE2WiFi TC Replay', trace } }));
  } else if (simulatorMode) {
    servers.push(startProject('project-ecu-vci-example.json'), startProject('project-elm327-example.json'));
  } else {
    servers.push(startSimulator({ port: 0 }), startProject('project-vci-example.json'), startProject('project-ecu-vci-example.json'));
  }
  await Promise.all(servers.map((server) => once(server, 'listening')));
  if (simulatorMode) await runSimulatorTests(servers, process.argv[3], trace);
  else await runSdkTests(servers);
} catch (error) {
  console.error(`iOS verification failed: ${error.message}`);
  process.exitCode = 1;
} finally {
  await Promise.all(servers.map((server) => new Promise((resolve) => server.close(resolve))));
}
