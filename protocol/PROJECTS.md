# Command-body projects and protocol configuration (Legacy VCI / ECU)

> **English** | [简体中文](PROJECTS.zh-CN.md)

> Scope: This document describes the legacy `version: 2` project/tooling configuration and Legacy Pack behavior, including VCI, Thinkcar, ECU and ELM327. They keep the original format and the legacy "project command-body simulation" UI and have not been converted to generic v3 Profiles.
>
> For generic bands/watches/other Bluetooth devices (multi-service/multi-characteristic, periodic notifications, declarative rules, device library), use [DeviceProfile v3](../docs/device-profile-v3.md) and the "Generic device simulation" mode in the integration workbench.

Main chain: GATT write fragments → reassembly and validation per connection → request command body → scenario match → response command body → dynamic framing → GATT notification fragments.

The phone App's business code produces real complete request frames. The iOS / Android SDKs pass raw GATT bytes through; the PC simulator handles peripheral-side protocol encoding/decoding. WS request IDs and counters in the application protocol are independent of each other.

## Implementation steps

1. **Protocol codec**: `simulator/protocol.mjs` uses ordered field definitions for Header / Body / End, supporting length, endianness, request field mapping, counters, checksum, escaping and streaming framing. `protocol.test.mjs` verifies results with standard CRC check values and complete messages.
2. **Connection and scenarios**: `simulator/scenario.mjs` manages rules, strict order, state and loops; `simulator/project.mjs` creates an independent decoder, counter and notification queue for each GATT connection. Steps advance only after encoding succeeds; disconnect cleans up caches and timers.
3. **Configuration and text**: `electron/mock-text.mjs` compiles version 2 configuration. Req / Ans represent command bodies; JSON stores projects, protocols and scenarios; tooling text keeps the original text, and new projects retain repeated requests with different responses.
4. **Desktop settings** are provided by `electron/ui/project.js` with protocol presets and field forms; `mock.js` edits command bodies, state and delays; `app.js` selects project command-body simulation or raw bytes / Echo.
5. **Diagnostics and tests**: history independently saves complete protocol frames and split fields. `electron/project.test.mjs` verifies real WS send/receive, live sequence numbers, long frames, retries, connection isolation, JSON backup and notification cancellation on disconnect. Swift SDK tests separately verify complete-frame pass-through through the native BLE API.
6. **Integrating a real project**: determine field boundaries from the protocol description and real packets, import the actual Req / Ans, then run the target App's full business flow. The repository examples are synthetic VCI smoke traffic; real projects require separate acceptance.

To reproduce verification: run `npm test` in `simulator/` and `electron/` respectively; run `npm run test:ui` for the desktop UI; on macOS also run `npm run test:ios` in `simulator/`, which automatically starts two temporary servers to verify raw Echo and complete VCI frames. For requirement coverage, fixed issues and actual acceptance boundaries, see [Tests and acceptance](ACCEPTANCE.md).

## Running the VCI command-body example

1. In Electron **Mock Management → Rule files**, open `electron/project-vci-example.json` and click **Apply to draft**.
2. Check **Enable Mock** and click **Save and apply**. The example stores only the Req / Ans payloads; length, sequence number, message type and checksum are generated independently.
3. In the integration workbench, select **Project command-body simulation** and start the listener.
4. Run the Swift or Objective-C Demo following `ios/demo/README.md`. The App sends the complete frame on the first line of `ios/demo/vci-smoke.txt` and receives the corresponding complete response on the second line.

The two VCI templates clearly distinguish the Body boundary:

| Template | Header | Body | End |
| --- | --- | --- | --- |
| `vciBody` (example project) | sync & direction 4 bytes, length 2 bytes, sequence 1 byte, message type 1 byte, sub-command 1 byte | payload from offset 9 up to before the checksum | 1-byte XOR |
| `vci` (message type included in the command body) | sync & direction 4 bytes, length 2 bytes, sequence 1 byte | starts at offset 7, includes message type and sub-command | 1-byte XOR |

The `vciBody` request message type defaults to `0x21` and sub-command defaults to `0x01`; decoding allows different values. The response message type is the current request plus `0x40`, and the sub-command reuses the current request's. With `vci`, Req / Ans directly contain the message type and sub-command.

## Project configuration

The JSON top level is `{ "version": 2, "project": {...}, "protocol": {...}, "scenario": {...}, "groups": [...] }`. One listener uses one project; multiple projects are each saved as JSON and imported by switching.

| project field | Description |
| --- | --- |
| `name` / `address` | Peripheral name and simulated MAC |
| `serviceUuid` | Service UUID; accepts 16 / 32 / 128-bit representations |
| `writeCharacteristicUuid` | Write characteristic |
| `notifyCharacteristicUuid` | Notification and read characteristic; may be the same as the write characteristic |
| `writeProperties` | `4` write without response, `8` write with response, `12` supports both |
| `chunkSize` | Notification fragment size 1–512 bytes, default 20 |
| `notificationIntervalMs` | Fragment interval 0–60000 milliseconds |

The current model provides one service and two channels: write and notify. A single GATT write is still limited to 512 bytes; the full frame limit is independently configurable up to 65536 bytes and is completed through multiple writes. Request and response each compute their Body limit from their own fixed field overhead and length-field width, allowing the command body in one direction to be longer than the other direction's limit. The per-connection pending queue is at most 1 MiB. During project listening, the listener must be stopped before saving changes, so connections do not mix two configurations.

## Ordered fields

`protocol` contains `name`, `maxFrameLength`, `receiveTimeoutMs`, `request`, `response`, and optionally `escape`. The request and response each have an ordered field array, and there must be exactly one `body`.

For example `AA55 + length + sequence + command body + XOR + 0D0A`:

```json
[
  { "name": "header", "type": "literal", "hex": "AA 55" },
  { "name": "length", "type": "length", "bytes": 2, "endian": "be", "count": "body", "adjustment": 0 },
  { "name": "sequence", "type": "uint", "bytes": 1, "source": "counter", "initial": 0, "step": 1 },
  { "name": "body", "type": "body" },
  { "name": "checksum", "type": "checksum", "algorithm": "xor8", "from": 0 },
  { "name": "end", "type": "literal", "hex": "0D 0A" }
]
```

When the response reuses the request sequence number, change it to `{ "name": "sequence", "type": "uint", "bytes": 1, "source": "request" }`. The basic form adjusts the selected parameters of the same field type in both directions at the same time; different layouts or extra fields are set through advanced JSON. Disabling a field and then re-enabling it restores its name, position and the original parameters in each direction; switching presets or loading a new project clears the old field cache.

| type | Parameters and behavior |
| --- | --- |
| `literal` | `hex` fixed bytes; validated for an exact match on receive |
| `body` | Variable-length command body, excludes other fields |
| `uint` | `bytes` is 1 / 2 / 4, `endian` is `be` / `le`, default big-endian; `value` is a fixed value, validated by default; `validate:false` makes it only a preview default |
| `uint` + `source:"counter"` | Independent per connection; `initial` initial value, `step` step, wraps at the field width; requests can set `validate:true` to validate incrementing, and `allowRepeat:true` accepts a frame exactly identical to the previous one |
| `uint` + `source:"request"` | The response references the same-named integer in the request, or uses `field` to reference another field; `add` adds an offset and wraps at the field width |
| `length` | `bytes` / `endian`; `count` is `body`, `frame` or `afterLength` (after the length field, including checksum and terminator); finally adds `adjustment` |
| `checksum` | Algorithm, range, byte order and CRC parameters |

The length field must precede Body. The frame boundary uses a length field or a final fixed `literal` terminator. Without a length field, if the terminator appears early in the data or checksum, encoding is rejected; add a length field or an appropriate escape rule. Field names cannot use the reserved boundary name `frameEnd`. A raw protocol with only Body treats each GATT write as one payload. Fixed fields and length-field width also constrain the maximum Body; complete frames allow a zero-length Body.

Header / End are the complete bytes of all fields before and after Body, not limited to a fixed sync word or terminator. The command body is matched only after the logical frame passes validation.

### Checksum

Supports `xor8`, `sum8`, `sum16`, `crc8`, `crc16`, `crc32`. SUM takes the low bits of the corresponding width; XOR's initial value is zero.

`from` includes the start point and `to` excludes the end point; values can be a 0-based byte offset, a field name (start point) or `frameEnd`. Negative offsets are calculated from the end of the logical frame. The default is from 0 to the start of the checksum field; the range always excludes the checksum field itself. The checksum is computed before escaping.

CRC supports `polynomial`, `initial`, `xorOut`, `reflectIn`, `reflectOut`; the polynomial omits the highest-order term. Defaults:

| Algorithm | polynomial | initial | xorOut | reflectIn / reflectOut | `123456789` check value |
| --- | --- | --- | --- | --- | --- |
| CRC8 | `0x07` | `0` | `0` | false / false | `F4` |
| CRC16 / CCITT-FALSE | `0x1021` | `0xFFFF` | `0` | false / false | `29B1` |
| CRC32 / ISO-HDLC | `0x04C11DB7` | `0xFFFFFFFF` | `0xFFFFFFFF` | true / true | `CBF43926` |

CRC16 / MODBUS uses `polynomial:32773` (`0x8005`), `initial:65535`, `xorOut:0`, both reflections true, `endian:"le"`; the standard value is `4B37`, and the bytes sent are `37 4B`. Parameters in JSON use decimal numbers, while the UI also accepts `0x` input.

### Escaping

For example `"escape": { "byte": 125, "xor": 32, "bytes": [125,126,127] }`: the specified byte is encoded as `7D` plus the original byte XOR `20`. The first fixed frame header segment and the last fixed terminator segment are not escaped; other content is processed per the rule. Length and checksum count the logical frame.

An escaped protocol must have a fixed frame header; when the terminator delimits, the first byte of the terminator must be escaped. Other compression, encryption, or different calculation orders require corresponding implementations.

## Command body and scenarios

`groups` follows the directory structure and matching format; project mode matches only the decoded Body. Supports Hex, UTF-8 exact matches and JSON top-level field matches.

- `scenario.mode:"rules"`: finds the first rule matching the current state along the directory.
- `scenario.mode:"sequence"`: accepts only the current step, allowing the same Req to map to different Ans; a miss or validation failure does not advance.
- `initialState`: initial state, default `start`.
- `loop`: after the sequence ends, restarts and resets scenario state; connection counters keep running.
- `retry:"repeat"`: when the request is byte-identical to the last matched complete frame, resends the previous complete response, without advancing steps or counters. `advance` treats it as a new request. Protocols without sequence numbers cannot automatically distinguish a retry from a legitimate repeated command; choose per the business.

Rules support `when` (current state), `nextState` (state after a hit), `delayMs` (response delay 0–60000 ms). Each Body in `responses` is framed separately, then fragmented per configuration. `noResponse:true` with `responses:[]` means the rule matches but produces no business response.

TXT can add `State:`, `NextState:`, `Delay:`, `NoResponse: true` after Req. Tooling text containing `[BASIC SETTING]` keeps the original text; version 2 preserves the effective command order and repeated requests, and unrecognized dynamic markers block compilation so that skipping a step cannot cause a false simulation pass. Unversioned old configurations keep the original static extraction behavior.

Projects, protocols and scenarios are backed up with version 2 JSON; TXT only exchanges command bodies.

## ECU simulation

After the App writes the connector characteristic, the project protocol engine reassembles and validates the request frame. When an explicit Req / Ans rule matches, that rule takes priority. Other requests go to the ECU; the generated diagnostic response becomes the Body, is framed by the connector protocol, and is sent in notification fragments of the configured size. Explicit rules can configure the handshake and initialization specific to the target connector.

| Project configuration | Request Body | Response output |
| --- | --- | --- |
| [VCI binary OBD-II](../electron/project-ecu-vci-example.json) | Raw OBD-II bytes, e.g. Hex `01 0C` | The ECU generates `41 0C …`; the VCI configuration adds length, current request sequence number and XOR. Supports a single ECU. |
| [ELM327 text connector](../electron/project-elm327-example.json) | ASCII command, e.g. `010C`. The App writes the terminator CR. | The connector generates text and appends the prompt `>`. Simulates 11-bit CAN at 500 kbit/s with automatic formatting; supports broadcast or physical-address access to multiple ECUs. |

1. In **Mock Management → Rule files**, import a sample, check **Enable Mock** and **Save and apply**. In the integration workbench, select **Project command-body simulation** and start the listener. Both samples use the `FFF0` service, `FFF2` write and `FFF1` notify. Names and UUIDs can be changed in project settings for the target connector.
2. In **Mock Management → Try match**, enter Hex `01 0C` (VCI) or UTF-8 `ATRV` (ELM327). The preview takes values from a new ECU session. For ELM327, the try-match input contains only the command body; CR is added by the preview's request protocol.
3. With an App connected to BLE2WiFi, find the project name, connect, subscribe to notifications on `FFF1`, then write to `FFF2`. For the VCI sample you can write `55 AA F0 F8 00 05 01 21 01 01 0C 21` and should receive `55 AA F8 F0 00 07 01 61 01 41 0C 0B B8 90`. For the ELM327 sample you can write `ATZ`, `ATE0`, `ATH1`, `ATSH7E0`, `010C` in sequence, adding a single CR byte (`0D`) at the end of each command. The first RPM response is `7E8 04 41 0C 0B B8`; subsequent queries advance the sampling.

Edit the JSON in **Project & protocol settings → ECU simulation**. Save that configuration with a project JSON backup. A project may use empty `groups` to run only the ECU.

| ECU field | Semantics |
| --- | --- |
| `format` | `obd2` accepts binary diagnostic Body, `elm327` accepts text commands. When manually switching to text format, also select the ELM327 protocol preset and set repeated requests to new commands. |
| `ecus` | One binary ECU, or 1–8 ELM327 ECUs. In ELM327, `requestId` / `responseId` are the 11-bit CAN request / response addresses, e.g. `7E0` / `7E8`. |
| `pids` | Mapping from service `01` PIDs to raw data Hex. A single value is returned fixed; an array cycles in order. PID `01` and the supported bitmap are generated by the engine. |
| `vin` | The 17-character VIN returned by service `09 02`. |
| `dtcs`, `pendingDtcs`, `permanentDtcs` | Services `03`, `07`, `0A` read stored, pending and permanent fault codes respectively. Service `04` clears stored and pending codes for the current connection and keeps permanent codes. Reconnecting restores the configured initial values. |
| `voltage` | ELM327 `ATRV` reading, default 12.6 V. |

ELM327 supports `ATZ`, `ATWS`, `ATD`, `ATI`, `ATRV`, `ATE`, `ATH`, `ATL`, `ATS`, `ATSP0/6`, `ATDP`, `ATDPN`, `ATSH`, `ATCRA` and `ATCAF1`. The connector acknowledges common `ATAT`, `ATST` initialization commands, and response timing is determined by the simulator. Multi-frame output simulates the connector's ISO-TP text display. Actual CAN bus timing, physical Bluetooth advertising and target-connector proprietary protocols are a separate acceptance scope.

## Diagnostics and preview

**Preview request and response framing** frames the same example Body in both directions; **Try match** starts from the initial state or first step and shows the actually matched response and its complete framing. Previews use a new counter and do not change active connections.

In project mode, manual notification fills in the response Body. If any field of the response reuses a request value, first complete one successful rule-matching request on that connection; only when all response fields are fixed values, length / checksum or independent counters is the request context unnecessary. For example, with `vciBody`, even if the sequence number is changed to an independent counter, message type and sub-command still reuse the request by default.

In history, `protocol.request` / `protocol.response` independently save the complete frame, Header / Body / End and fields. After JSON preview truncation, the complete Body can still be searched. `protocol.error` is a parsing, checksum, sequence or encoding error; `mock.miss` is a command-body or step miss; `scenario.retry` is a response resend. Project mode misses do not echo the erroneous input.

Actual project acceptance must cover handshake, initialization, specified business commands, multiple responses, repeated requests, sequence wrap-around and disconnect/reconnect. Encryption, variable arithmetic and proactive timed messages in ECU tooling scripts must be implemented according to the project protocol.
