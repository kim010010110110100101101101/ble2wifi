# ble2wifi-capture/v1: Generic Capture Import / Replay

> **English** | [简体中文](capture-format.zh-CN.md)

> **CLI language**: `node simulator/capture-cli.mjs` outputs English by default; pass `--lang zh-CN` or set `BLE2WIFI_LANG=zh-CN` for Simplified Chinese. Built-in example names (such as `Custom Sensor`) stay as data in English.

`ble2wifi-capture/v1` is a **transcription of BLE2WiFi WS v1 JSON sessions**. It saves the requests, results, and events from a WebSocket debugging session as replayable JSON, and can generate a DeviceProfile v3 draft from a recording.

Implementation locations:

- [`simulator/capture.mjs`](../simulator/capture.mjs): `validateCapture`, `captureToProfile`, `replayCapture`, and `CaptureError`
- [`simulator/capture-cli.mjs`](../simulator/capture-cli.mjs): `import` / `replay` command line
- [`examples/custom-device/capture.json`](../examples/custom-device/capture.json): a complete replayable example for `examples/custom-device/device-profile.json`
- [`simulator/capture.test.mjs`](../simulator/capture.test.mjs): validation, import, replay, and CLI tests

## Boundary: This Is Not a btsnoop / HCI Capture

- This format is **not** a btsnoop, HCI, ATT, or radio-layer capture; it does not read `.pcap` / `.pcapng` / `.btsnoop` files, nor does it reconstruct RF timelines, retransmissions, connection parameters, or real latency. To import those formats, convert them yourself into the step structure below.
- It only represents JSON frames of this repository's WS v1 protocol: requests `{v:1, kind:"request", id, op, ...fields}`, results `{v:1, kind:"result", id, ok, ...}`, and events `{v:1, kind:"event", event, ...}`.
- One capture = one endpoint, one connection's linear step sequence; multi-device concurrency or out-of-order parallelism is not supported.
- Replay guarantees only **order**; it does not replay the real timing of the recording. `timeoutMs` is the upper bound for each wait.
- There is no built-in automatic recorder (see "How to Produce a Capture"); Electron Device library provides an "Import capture" button that turns a capture into an unsaved GATT skeleton draft (see "Current Limitations").

## Top-Level Structure

```json
{
  "format": "ble2wifi-capture",
  "version": 1,
  "name": "Custom Sensor",
  "peripheral": {
    "name": "Custom-Sensor",
    "address": "02:00:00:00:00:A0",
    "deviceId": "6d2c1a90-5e4b-4c1e-9a71-3f8d2b6c4a10"
  },
  "steps": [
    { "op": "scan.start", "fields": { "scanId": "scan-1", "serviceUuids": ["FFE0"] },
      "result": { "ok": true },
      "events": [{ "event": "scan.result", "name": "Custom-Sensor", "deviceId": "6d2c1a90-5e4b-4c1e-9a71-3f8d2b6c4a10", "address": "02:00:00:00:00:A0", "rssi": -52 }] },
    { "op": "connect", "fields": { "connectionId": "c1", "deviceId": "6d2c1a90-5e4b-4c1e-9a71-3f8d2b6c4a10" },
      "result": { "ok": true, "mtu": 64, "maxWriteLength": 64 } },
    { "op": "discover", "fields": { "connectionId": "c1" }, "result": { "ok": true, "services": [ /* … */ ] } },
    { "op": "read", "fields": { "connectionId": "c1", "serviceUuid": "FFE0", "characteristicUuid": "FFE3" },
      "result": { "ok": true, "value": "GDc=" } }
  ]
}
```

| Field | Required | Description |
| --- | --- | --- |
| `format` | yes | Fixed to `ble2wifi-capture` |
| `version` | yes | Fixed to the number `1` (only v1 is currently supported) |
| `name` | yes | Capture name, 1–64 characters; also the default `name` of the generated profile |
| `peripheral` | no | `{ name?, address?, deviceId? }`, only these three keys; address is a valid MAC and deviceId is a UUID. Inferred from `scan.result` when omitted |
| `steps` | yes | Non-empty array, see below |

Validation is strict: unknown top-level keys, unknown step keys, and unknown `peripheral` keys are all rejected; error messages carry paths of the form `capture.steps[i].xxx`, and `CaptureError.code === 'CAPTURE_INVALID'`. `validateCapture(capture)` returns a normalized deep copy (without modifying its argument) and throws on validation failure.

### step

```json
{
  "op": "read",
  "fields": { "connectionId": "c1", "serviceUuid": "FFE0", "characteristicUuid": "FFE3" },
  "result": { "ok": true, "value": "GDc=" },
  "events": [{ "event": "notification", "characteristicUuid": "0000ffe1-0000-1000-8000-00805f9b34fb", "value": "ARg3AA==" }]
}
```

| Field | Required | Description |
| --- | --- | --- |
| `op` | yes | WS v1 request operation, see the whitelist below |
| `fields` | no | Fields merged into the request (excluding `v` / `kind` / `id` / `op`; these 4 are reserved fields) |
| `result` | no | Recorded result payload; if present it must contain a boolean `ok`, and may include `value` / `mtu` / `maxWriteLength` / `services` / `error` / `gattStatus`, etc. |
| `events` | no | Array of recorded events; each entry must have a non-empty string `event`, and other fields may be arbitrary JSON and may contain only a subset |

`op` whitelist (matching WS v1 in `simulator/server.mjs`):

`scan.start`, `scan.stop`, `connect`, `disconnect`, `discover`, `read`, `write`, `subscribe`,
`pair`, `descriptor.read`, `descriptor.write`, `indication.ack`, `mtu.request`.

Any nested value in `fields`, `result`, or `events` must be a JSON value (no `undefined`, functions, NaN, or circular references). The replayer fills in the request frame: `{ v: 1, kind: "request", id: "capture-<n>", op, ...fields }`, with `id` unique within one replay.

## Replay Matching Rules

- **result subset deep comparison**: compare the expected `step.result` and the actual result frame after removing the outer `v` / `kind` / `id` from both (even if they were pasted in during recording, they are not compared). Every key in the expected object must exist and be equal; the actual object may have extra keys.
  **Arrays must have equal length and be matched recursively item by item** (not prefix or unordered containment) — for example, `services` should be recorded in full.
  Primitive values (string / number / boolean / null) must be strictly equal.
- `step.result` containing only `{ "ok": true }` is valid: it only asserts success; you may also add arbitrary fields (such as `value`, `gattStatus`).
- **Expected failure**: write `result: { "ok": false, "gattStatus": 2 }` to assert an error result; the `error` text can also be a subset field.
- **Steps without `step.result`**: the request is still sent and its result awaited; if the actual `ok !== true`, the replay fails with `REPLAY_UNEXPECTED_RESULT` (the error message includes the server `error` text).
- **Events**: wait for each entry in `step.events` in declaration order and perform the same subset match (the `event` field participates in normal comparison).
  Events may arrive before the result: the replayer buffers all `kind: "event"` frames from connection establishment into a queue, and when matching takes the earliest arriving hit. Undeclared events may exist (not a failure; counted in `summary.unmatchedEvents`); every declared event must match.
  It does not wait for any undeclared events.
- **Timeouts**: `timeoutMs` (default `5000`) applies separately to connection setup, each result wait, and each event wait. Timeout messages include which step, which op, and whether it was waiting for a result or which event. If an event times out and the queue contains a same-name event with different fields, it shows the difference in the form `$.field expected X, got Y` (for example `$.name expected "Nope", got "Custom-Sensor"`).
- A match failure throws `CaptureError` with `code`, `stepIndex` (**0-based**), `op`, `path` (e.g. `$.value`), `expected`, `actual`; the step number in `message` is displayed **1-based**.

## How to Produce a Capture

There is currently no automatic recorder (nor HCI parsing). You can transcribe directly from a WS v1 session; the steps are simple:

1. Connect to the simulator with any WS v1 client ([`examples/custom-device/smoke.mjs`](../examples/custom-device/smoke.mjs) is a reference call sequence);
2. For each request you send: record `op` and its fields (minus `v` / `kind` / `id` / `op`) as `{ op, fields }`;
3. After receiving the matching result, put the result fields you want to assert (at least `ok`) into `step.result`;
4. Put the events you want to assert (such as `scan.result`, `notification`) into `step.events` in arrival order; **keeping only the fields you care about is enough**;
5. Fill in top-level `format` / `version` / `name`, and optionally `peripheral`; then run `replay` to self-check.

When simplifying, you can paste whole result/event frame objects directly into `result` / `events` (`v` / `kind` / `id` do not participate in comparison; each `events` item must have `event`); however, `fields` should contain only the request's business fields, not `v` / `kind` / `id` / `op`.

> Replay is stateful: start from the same initial state as when recorded. For example, the example's `read FFE3` expects the initial value `GDc=`; if it is replayed on the same device after a temperature write, it gets `Gjc=` and truthfully reports a mismatch.

## Import as a DeviceProfile v3 Draft

### CLI: `import`

```sh
node simulator/capture-cli.mjs import --capture examples/custom-device/capture.json --out /tmp/custom-profile.json
node simulator/capture-cli.mjs import --capture examples/custom-device/capture.json --out /tmp/custom-profile.json \
  --id custom.sensor-demo --name "Custom Sensor capture import"
```

The output is DeviceProfile v3 JSON (2-space indent), and it prints a summary (id, name, service/characteristic/descriptor counts, values, and options).
`--id` / `--name` override the generated result; other identity fields can be overridden via the JS API `options` (the CLI does not expose address/deviceId).

Generation rules (`captureToProfile(capture, options?)`):

- **GATT**: take the last `discover` step that has `result.services`. For each service / characteristic:
  - `uuid` is normalized to a wire UUID (short UUIDs are completed automatically);
  - `properties` accepts a numeric bitmask (`0x02` read, `0x04` writeWithoutResponse, `0x08` write, `0x10` notify, `0x20` indicate combinations) or an array of property names, uniformly output as an array in the order `read`, `writeWithoutResponse`, `write`, `notify`, `indicate`; unknown bits/unknown property names/empty mask raise an error;
  - `descriptors`: skip the `2902` CCCD (synthesized automatically by the simulator/bridge; Profiles may not declare it); other descriptors output `{ uuid, value: "", readable, writable }` — `value` is always an empty string, and `readable` / `writable` come from the discover result (when absent, match compileProfile: readable=true, writable=false);
  - `value`: take the `result.value` (base64) of the **last** `read` matching that service+characteristic, or the `value` of a `notification` event (in step/event order, later occurrences win; when a notification omits `serviceUuid`, match by `characteristicUuid`), and convert it to a DeviceProfile hex ValueSpec string (e.g. `ARg3AA==` → `01 18 37 00`); if there is no value, write the empty string `""`.
- **peripheral**: `name` / `address` / `deviceId` preferentially come from `capture.peripheral`, otherwise from the matching `scan.result` event; it also brings in `rssi`, `manufacturerData`, `serviceData`, `txPower`, and `appearance` from `scan.result`.
  - if `deviceId` is still missing → `deviceIdForId(profile.id)`;
  - if `address` is still missing → deterministically generate a valid locally administered unicast MAC from the deviceId (`02:…`);
  - if `peripheral.name` is still missing → use the profile's `name`.
- **options**: only taken from the `connect` result: valid `mtu` (23–517) and `maxWriteLength` (1–8192) are written into `options`; missing or out-of-range values are ignored; when neither is present, the whole `options` is omitted (compileProfile applies defaults).
- **id**: `options.id` takes precedence; otherwise convert `capture.name` (then `peripheral.name` / `scan.result.name`) into a slug matching `[a-z0-9][a-z0-9._-]{0,63}` (e.g. `Custom Sensor` → `custom-sensor`); when no usable ASCII name exists, fall back to `capture-<address hex>` / `capture-<first 8 chars of deviceId>` / `capture`.
- **name**: `options.name` takes precedence, otherwise `capture.name`.
- **state** is `{}` and **behavior** is `{}` (no rules / streams / dynamic read values are generated).
- After generation, `compileProfile(draft)` is called for self-check; failure throws `CaptureError` (`code: 'CAPTURE_PROFILE'`, with `cause` preserving the original error). The returned draft also conforms to `device-profile-v3.schema.json`.

`options`: `{ id?, name?, address?, deviceId? }`; unknown keys raise an error.

Note that what is generated is a **static draft**: `value` is the last value read at the end of the capture (which may have been changed by writes during the capture), not the value at the start of recording. Effects of write commands, notification streams, dynamic read values, etc. must be added manually to the profile (`state` / `behavior` / `read`) per `docs/device-profile-v3.md`.
CCCD and descriptor read values are not restored; only the descriptor's readonly markers are kept.

### JS API

```js
import { readFile } from 'node:fs/promises';
import { captureToProfile, validateCapture } from './simulator/capture.mjs';

const capture = JSON.parse(await readFile('examples/custom-device/capture.json', 'utf8'));
const draft = captureToProfile(validateCapture(capture), { id: 'custom.sensor-demo', name: 'Custom Sensor' });
```

## Replay

### CLI

```sh
# Start an in-process simulator on a random port (127.0.0.1) and close it after replay; prints the PASS line on success
node simulator/capture-cli.mjs replay --capture examples/custom-device/capture.json \
  --profile examples/custom-device/device-profile.json --verbose

# Replay against a running simulator (--token optional, Bearer auth; ws:// prefix and the /ble path are filled in automatically)
node simulator/capture-cli.mjs replay --capture examples/custom-device/capture.json \
  --url ws://127.0.0.1:8765/ble [--token <token>] [--verbose]
```

- `--profile` and `--url` are mutually exclusive; `--token` can only be used with `--url`; `--timeout <ms>` overrides each wait timeout (default 5000).
- `--verbose` prints per-step `[i/N] op  result checked  events=k  …ms`; it also reports remaining undeclared events when any are left.
- Exit codes: **0** success; **1** import/replay failure (including validation failure, mismatch, timeout, connection failure); **2** argument error (missing arguments, unknown option, conflicting combination, etc.).
- Final success line: `PASS: replay passed — <name> (N steps, K result checks, M events, Tms)` (for example `PASS: replay passed — Custom Sensor (8 steps, 8 result checks, 1 events, 10ms)`).
- On failure, `FAIL: …` is output to stderr (with the step number and field differences, for example `FAIL: step 4 (read) result mismatch: $.value expected "AAAA", got "GDc="`); `--help` / `-h` prints help and exits 0. Pass `--lang zh-CN` or set `BLE2WIFI_LANG=zh-CN` to get the Chinese messages.
- After installing the simulator npm package, the same CLI is also exposed as the `ble2wifi-capture` bin (`ble2wifi-capture import` / `replay`).

### JS API: `replayCapture(options)`

```js
import { replayCapture } from './simulator/capture.mjs';

const summary = await replayCapture({
  capture,                       // capture object (validated with validateCapture first)
  url: 'ws://127.0.0.1:8765/ble', // or endpoint: url; endpoint also accepts the server returned by startSimulator(), or { url }
  token: undefined,              // optional: Authorization: Bearer <token>
  timeoutMs: 5000,               // optional: timeout for connection setup / each result / each event wait
});
```

`endpoint` may be a ws URL string, the HTTP server returned by `startSimulator()` (port taken automatically to form `ws://127.0.0.1:<port>/ble`), `{ url }`, or a URL object; the `url` string takes precedence (if both are given). Only `ws:` / `wss:` are accepted.

On success it returns a summary (on failure it throws `CaptureError` and **does not return** a partial summary):

```json
{
  "ok": true,
  "name": "Custom Sensor",
  "url": "ws://127.0.0.1:61234/ble",
  "stepCount": 8,
  "resultChecks": 8,
  "eventChecks": 1,
  "unmatchedEvents": 0,
  "elapsedMs": 12,
  "steps": [
    { "index": 0, "op": "scan.start", "resultChecked": true, "eventsMatched": 1, "elapsedMs": 1 }
  ]
}
```

`resultChecks` / `eventChecks` are the numbers of results actually compared and events matched; `steps[].index` is 0-based;
`steps[].resultChecked` indicates whether that step had a `step.result` participating in the comparison; `unmatchedEvents` is the number of events still unmatched when replay ends (not counted as a failure). `url` is the actual address connected (including the default `/ble` appended when omitted).

### Error Codes

All library errors are `CaptureError` (`name === 'CaptureError'`); common fields: `code`, `stepIndex` (0-based), `op`, `path` (JSON path, such as `$.value`), `expected`, `actual`, `cause`.

| code | Meaning |
| --- | --- |
| `CAPTURE_INVALID` | Capture does not conform to v1 format / validation failed (`path` is a path like `capture.steps[0].result.ok`) |
| `CAPTURE_PROFILE` | captureToProfile cannot generate a valid profile from the capture |
| `REPLAY_OPTIONS` | replayCapture arguments missing or invalid |
| `REPLAY_CONNECTION` | Connection setup failure, 401/404, connection closed mid-way, etc. |
| `REPLAY_RESULT_MISMATCH` | step.result subset comparison mismatch |
| `REPLAY_RESULT_TIMEOUT` | Timed out waiting for a result |
| `REPLAY_UNEXPECTED_RESULT` | A step without a declared result received `ok:false` |
| `REPLAY_EVENT_TIMEOUT` | Timed out waiting for a declared event (with same-name event differences, if any) |

## Complete Example

[`examples/custom-device/capture.json`](../examples/custom-device/capture.json) is recorded against [`examples/custom-device/device-profile.json`](../examples/custom-device/device-profile.json), 8 steps in total:

1. `scan.start` + `scan.result` subset (Custom-Sensor / `02:00:00:00:00:A0` / rssi -52 …)
2. `connect` (`mtu: 64`, `maxWriteLength: 64`)
3. `discover` (full `services`: FFE1/FFE2/FFE3 under FFE0, including the 2901 descriptor)
4. `read FFE3` = `GDc=` (initial 24/55)
5. `read FFE1` = `ARg3AA==` (initial telemetry frame)
6. `write FFE2` = `ARo=` (01 1A: set temperature to 26)
7. `read FFE3` = `Gjc=` (26/55)
8. `disconnect`

The example has no `subscribe`, so no stream notifications need to be strictly awaited; after replay the device's `temperature` is 26.
`captureToProfile(example)` yields a draft with id `custom-sensor`: 1 service / 3 characteristics / 1 2901 descriptor,
`options: { mtu: 64, maxWriteLength: 64 }`, FFE1=`01 18 37 00`, FFE2=`""`, FFE3=`1A 37`, and it passes `compileProfile`.

```sh
node simulator/capture-cli.mjs replay --capture examples/custom-device/capture.json \
  --profile examples/custom-device/device-profile.json --verbose
node simulator/capture-cli.mjs import --capture examples/custom-device/capture.json \
  --out /tmp/custom-profile.json --id custom.sensor-demo --name "Custom Sensor capture import"
```

The default English output of the import command is:

```text
OK: wrote /tmp/custom-profile.json
  capture: Custom Sensor (8 steps)
  profile: custom.sensor-demo — Custom Sensor capture import
  GATT: 1 service / 3 characteristics / 1 descriptor
  values: FFE0/FFE1=01 18 37 00; FFE0/FFE3=1A 37
  options: mtu=64 maxWriteLength=64
```

On success, `replay --verbose` prints per-step lines such as `[1/8] scan.start  result checked  events=1  2ms` and then `PASS: replay passed — Custom Sensor (8 steps, 8 result checks, 1 events, 10ms)` (elapsed times vary per run).

If root scripts are configured, you can also write `npm run capture:replay -- --capture … --profile …` and `npm run capture:import -- --capture … --out …` (subject to the actual root package.json).

## Current Limitations / Not Implemented

- Electron Device library's "Import capture" only generates an unsaved GATT skeleton draft (with current values); it does not automatically fill in behavior and does not save; you can also generate a profile via CLI or `captureToProfile()` and then use Device library's "Import JSON".
- There is no automatic recorder, and no button in the Electron Live workbench to export a capture with one click.
- It does not generate `state` / `behavior` / dynamic `read` values / `faults`; write results do not rewrite the initial value either.
- It does not restore descriptor read values (uniformly empty strings), does not declare CCCD, and does not save auth tokens.
- Replay assumes starting from the initial state at recording time; it cannot directly replay initial-read assertions on a device whose state has already changed.
- Only known WS v1 ops (whitelist); not compatible with arbitrary custom ops or other BLE bridge protocols.
