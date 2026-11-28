# BLE2WiFi protocol v1

The phone is a WebSocket client. The Electron main process and the standalone
simulator serve the same protocol on `/ble`. One socket can carry one active scan
and multiple GATT links. Electron LAN listeners require `Authorization: Bearer <token>`
in the WebSocket upgrade; browser-origin requests are not accepted.
Use text JSON messages (64 KiB max); bytes are standard padded Base64. UUIDs are
lowercase canonical 128-bit UUIDs on the wire; Bluetooth SIG short UUIDs expand
into the Bluetooth base UUID. Addresses are synthetic uppercase MAC strings, not
radio identities. The fixture advertises service `FFF0` and characteristic `FFF1`.
Electron's optional VCI trace fixture uses that same service, with write-without-response
on `FFF2` and notifications on `FFF1`. Each notification carries at most 20 bytes.

Project simulation configures the advertised service and write/notification UUIDs,
properties and notification fragment size. The WebSocket `value` always contains
the original GATT bytes, including application headers and checksums. Project codecs
reassemble and validate complete frames, match their bodies, and encode responses;
mobile SDKs do not add or remove application framing. A GATT write stays within
512 bytes while one complete application frame can span multiple writes. See
[body-only project configuration](PROJECTS.md) for protocol fields and scenarios.

Every client operation has `{"v":1,"kind":"request","id":"<unique>","op":"..."}`.
The response is `{"v":1,"kind":"result","id":"<same>","ok":true}` (plus result
fields), or `ok:false` with a string `error`. Send the success result before
related events. Unsolicited messages use `{"v":1,"kind":"event","event":"..."}`.

| Op | Extra request fields | Success payload / events |
| --- | --- | --- |
| `scan.start` | `scanId`, `serviceUuids` (any match; empty = all) | `scan.result` events with `scanId`, `deviceId` (UUID), `address`, `name`, `rssi`, `serviceUuids` |
| `scan.stop` | `scanId` | Stops that scan |
| `connect` | `connectionId`, `deviceId` or `address` | Opens the link |
| `disconnect` | `connectionId` | Closes the link |
| `discover` | `connectionId` | `services`: `[{uuid,characteristics:[{uuid,properties}]}]` |
| `read` | `connectionId`, `serviceUuid`, `characteristicUuid` | `value` (Base64) |
| `write` | Same as `read`, plus `value`, `withResponse` | Acknowledges the RPC even for BLE write-without-response |
| `subscribe` | Same as `read`, plus `enabled` | `notification` events with `connectionId`, `serviceUuid`, `characteristicUuid`, `value` |

`properties` uses the standard BLE characteristic property bits (read `0x02`,
write without response `0x04`, write `0x08`, notify `0x10`, indicate `0x20`).
Service UUIDs must be unique per peripheral; characteristic UUIDs must be unique
within their service. A new scan or connection uses a new ID; late messages from
previous IDs are ignored. Socket closure invalidates all live scans and links.
There is no implicit GATT replay or radio fallback. Reconnect and rediscover
explicitly. Remote link loss can be sent as `disconnected` with `connectionId`.
