# SDK Coverage Matrix and Compatibility Self-Check

> **English** | [简体中文](sdk-coverage.zh-CN.md)

> **CLI language**: `sdk-selfcheck` outputs English by default; pass `--lang zh-CN` or set `BLE2WIFI_LANG=zh-CN` for Simplified Chinese. Human-readable `advice`/message text is localized at output; rules, statuses, paths, and counts stay unchanged.

> Machine-readable inventory: [sdk-coverage.json](../sdk-coverage.json) · Self-check CLI: [scripts/sdk-selfcheck.mjs](../scripts/sdk-selfcheck.mjs) · Tests: [scripts/sdk-selfcheck.test.mjs](../scripts/sdk-selfcheck.test.mjs) · Fixtures: [scripts/fixtures/sdk-selfcheck/](../scripts/fixtures/sdk-selfcheck/)

This document is the **real support matrix** of the BLE2WiFi iOS / Android SDKs (verified item by item against the source code, 2026-12-23) and explains how to use the host-app compatibility self-check tool `sdk-selfcheck`, how to read its reports, and the known limits of static analysis.

```text
Statuses (shared by sdk-coverage.json and the self-check report):
  supported   mapped to the WS protocol and works under the mock
  unsupported explicitly unsupported or will not take effect (default --fail-on target => exit 2)
  localOnly   only produces SDK-local behavior/callbacks; no WS event source (not a failure, but do not expect real-link effects)
  unknown     cannot be determined by static scan (unlisted BLE type token or API needing manual confirmation); default exit 0
```
Verification basis:

- iOS: [Central.swift](../ios/sdk/Sources/BLE2WiFi/Central.swift), [Peripheral.swift](../ios/sdk/Sources/BLE2WiFi/Peripheral.swift), [Socket.swift](../ios/sdk/Sources/BLE2WiFi/Socket.swift), [GenericSdkTests.swift](../ios/sdk/Tests/GenericSdkTests.swift), [ios/README.md](../ios/README.md).
- Android: [BridgeBle.java](../android/sdk/runtime/src/main/java/dev/ble2wifi/BridgeBle.java), [BridgeSocket.java](../android/sdk/runtime/src/main/java/dev/ble2wifi/BridgeSocket.java), [BleVisitor.java](../android/sdk/hook/src/main/java/dev/ble2wifi/hook/BleVisitor.java), [BleHookPlugin.java](../android/sdk/hook/src/main/java/dev/ble2wifi/hook/BleHookPlugin.java), [android/README.md](../android/README.md).
- Protocol: [protocol/README.md](../protocol/README.md), [device-profile-v3.md](device-profile-v3.md), [protocol/ACCEPTANCE.md](../protocol/ACCEPTANCE.md).

---

## 1. iOS (Swift / Objective-C)

iOS uses an **explicit compatibility layer**: the SDK exports Swift types named like their CoreBluetooth counterparts (`CBCentralManager`, `CBPeripheral`, etc.) and Objective-C `BLE2WiFi*` classes, and the host switches imports in Debug via compilation conditions / the compatibility header. **Adding the Pod alone does not automatically take over arbitrary CoreBluetooth calls.**

### 1.1 Integration

```ruby
# Podfile (Debug-only linking; adjust the path for the host Podfile location)
pod 'BLE2WiFi', :path => '../ble2wifi/ios/sdk', :configurations => ['Debug']
```
```swift
// Swift: add BLE2WIFI to SWIFT_ACTIVE_COMPILATION_CONDITIONS
#if BLE2WIFI
import BLE2WiFi
#else
import CoreBluetooth
#endif

// Before creating CBCentralManager (main or any thread; configure is thread-safe)
try BLE2WiFiConfiguration.configure(url: url, bearerToken: token, allowInsecure: true)
```
```objc
// Objective-C: add BLE2WIFI=1 to GCC_PREPROCESSOR_DEFINITIONS
// Import the compatibility header in .m files that need switching (the Demo's BLEMode.h)
#import "BLEMode.h"   // maps CBCentralManager/CBPeripheral/CBService/CBCharacteristic and delegate macros to BLE2WiFi* classes

NSError *error = nil;
BOOL ok = [BLE2WiFiBridge configureWithEndpoint:endpoint bearerToken:token allowInsecure:YES error:&error];
```
Required steps:

1. Add the Pod only in Debug (`:configurations => ['Debug']`); Release uses system CoreBluetooth.
2. Swift uses the conditional import `#if BLE2WIFI`; ObjC defines `BLE2WIFI=1` and imports the compatibility header.
3. Call `BLE2WiFiConfiguration.configure(...)` / `+[BLE2WiFiBridge configureWith...]` before creating `CBCentralManager`.
4. Real-device LAN: the host `Info.plist` must contain `NSLocalNetworkUsageDescription` (iOS 14+; CocoaPods does not add it automatically); `ws://` requires `allowInsecure: true`. ATS is not a blocker for this WS link (see [ios/README.md](../ios/README.md) for details).
5. Only source files that explicitly import the compatibility module/header are switched; `CoreBluetooth.*` qualified names, ObjC files that do not import the compatibility header, and prebuilt SDKs are not taken over.

> The Demo's `BLEMode.h` maps `CBCentralManager/CBCentralManagerDelegate/CBPeripheral/CBPeripheralDelegate/CBService/CBCharacteristic/CBDescriptor`; ObjC hosts can add `#define CBDescriptor BLE2WiFiDescriptor` for `CBDescriptor` in their own compatibility header in the same way.

### 1.2 Supported APIs

**CBCentralManager / CBCentralManagerDelegate**

| API | Status | Notes |
| --- | --- | --- |
| `init(delegate:queue:)`, `init(delegate:queue:options:)` | supported | Opens the WS asynchronously after init; `options` only recognizes `BLE2WiFiReconnect` (Bool; exponential-backoff reconnect on WS disconnect, 0.5s→8s) |
| `scanForPeripherals(withServices:options:)` | supported | Maps to `scan.start`; `serviceUUIDs` filter; `options` only recognizes `CBCentralManagerScanOptionAllowDuplicatesKey` |
| `stopScan()` | supported | Maps to `scan.stop` |
| `connect(_:options:)` | supported | Maps to `connect`; `options` is not read |
| `cancelPeripheralConnection(_:)` | supported | Maps to `disconnect` |
| `retrievePeripherals(withIdentifiers:)` | supported | Returns only cached (scanned/connected) peripherals; unknown identifiers return `[]` |
| `retrieveConnectedPeripherals(withServices:)` | supported | Returns only currently connected links, optionally filtered by service UUID |
| `synchronizeCallbacks(_:)` | **localOnly** | Only runs the block on the central queue; no WS interaction |
| `state` / `isScanning` / `delegate` | supported | `state` is driven by WS state: not configured or socket closed → `.poweredOff`; WS open → `.poweredOn`; `.unsupported/.unauthorized/.resetting` never occur |
| `centralManagerDidUpdateState(_:)` | supported | Required callback |
| `centralManager(_:didDiscoverPeripheral:advertisementData:rssi:)` | supported | `scan.result` → callback; for `advertisementData`, see the constants |
| `centralManager(_:didConnectPeripheral:)` | supported | Connect succeeded |
| `centralManager(_:didFailToConnectPeripheral:error:)` | supported | Failure during connection |
| `centralManager(_:didDisconnectPeripheral:error:)` | supported | Explicit cancel / remote `disconnected` / socket close |

**CBPeripheral / CBPeripheralDelegate**

| API | Status | Notes |
| --- | --- | --- |
| `discoverServices(_:)` | supported | Maps to `discover`; can filter by service UUID |
| `discoverCharacteristics(_:for:)` | supported | Generated locally from discover results; filtered by UUID |
| `discoverDescriptors(for:)` | supported | Generates `CBDescriptor` locally; CCCD `0x2902` is synthesized automatically, custom descriptors come from discover |
| `readValue(for: CBCharacteristic)` | supported | Maps to `read`; the result is written to `characteristic.value`, then `didUpdateValueFor` is called |
| `readValue(for: CBDescriptor)` | supported | Maps to `descriptor.read` |
| `writeValue(_:for:type:)` | supported | Maps to `write`; `.withResponse` calls `didWriteValueFor` on completion; automatically splits into `offset/final` fragments when `mtu` is known |
| `writeValue(_:for descriptor:)` | supported | Maps to `descriptor.write` |
| `setNotifyValue(_:for:)` | supported | Maps to `subscribe`; calls back `didUpdateNotificationStateFor` |
| `maximumWriteValueLength(for:)` | supported | Returns the `maxWriteLength` from connect (default 512); both write types return the same value |
| `pair()` / `pair(completion:)` | supported | BLE2WiFi extension: sends `pair`, reports back via `didCompletePairing` / completion; failure carries `gattStatus 0x05` |
| `isPaired` / `maximumWriteLength` / `mtu` / `bridgeAddress` | supported | BLE2WiFi extension properties; `mtu` comes from the connect result, `bridgeAddress` from `scan.result.address` |
| `identifier` / `name` / `state` / `services` / `delegate` | supported | Regular properties; `identifier` is mapped from `scan.result.deviceId` |
| `readRSSI()` | **localOnly** | Uses the RSSI from the latest `scan.result` (or `-60` if none) and calls back `didReadRSSI` locally; no WS request |
| `discoverIncludedServices(_:for:)` | **localOnly** | Locally sets `includedServices` to `[]` and calls back; WS has no included-services data source |
| `canSendWriteWithoutResponse` | **localOnly** | Only equals `state == .connected`; no flow control and never triggers `peripheralIsReady` |
| `didDiscoverServices` / `didDiscoverCharacteristicsFor` / `didDiscoverDescriptorsFor` | supported | Discovery callbacks |
| `didUpdateValueFor` (characteristic / descriptor) | supported | Value reads / notifications / descriptor reads |
| `didWriteValueFor` (characteristic / descriptor) | supported | withResponse write completion (only once for the final fragment) |
| `didUpdateNotificationStateFor` | supported | setNotifyValue callback |
| `didCompletePairing` | supported | BLE2WiFi extension callback |
| `didReadRSSI`, `didDiscoverIncludedServicesFor` | **localOnly** | Triggered only by the local `readRSSI()` / `discoverIncludedServices` |
| `didModifyServices` | **unsupported** | Declared in the protocol but never invoked by the SDK (no WS event source) |
| `peripheralIsReady(toSendWriteWithoutResponse:)` | **unsupported** | `CBPeripheralDelegate` does not declare this callback |
| `didOpenL2CAPChannel` / `openL2CAPChannel` | **unsupported** | L2CAP is not implemented |
| `didUpdateANCSAuthorizationFor` | **unsupported** | Not declared; ANCS authorization is not handled |

**CBService / CBCharacteristic / CBDescriptor**

- `CBService`: `uuid`, `peripheral`, `characteristics` are available; `isPrimary` is always `true`, and `includedServices` is `nil` before discover and always `[]` afterwards (**localOnly**).
- `CBCharacteristic`: `uuid`, `properties`, `service`, `value`, `isNotifying`, `descriptors` are available (`descriptors` is `nil` before `discoverDescriptors(for:)`, consistent with CoreBluetooth's lazy semantics).
- `CBDescriptor`: `uuid`, `characteristic`, `value` are available and can be read/written via `readValue(for:)` / `writeValue(_:for:)`.

**Constants and configuration types**

| Constant / Type | Notes |
| --- | --- |
| `CBAdvertisementDataLocalNameKey` | `scan.result.name` |
| `CBAdvertisementDataServiceUUIDsKey` | `scan.result.serviceUuids` |
| `CBAdvertisementDataIsConnectable` | Always `true` |
| `CBAdvertisementDataManufacturerDataKey` | `scan.result.manufacturerData` (complete raw `Data`) |
| `CBAdvertisementDataServiceDataKey` | `scan.result.serviceData` → `[CBUUID: Data]` |
| `CBAdvertisementDataTxPowerLevelKey` | `scan.result.txPower` → `NSNumber` |
| `CBCentralManagerScanOptionAllowDuplicatesKey` | The only recognized scan option |
| `CBManagerState` / `CBPeripheralState` / `CBCharacteristicProperties` / `CBCharacteristicWriteType` / `CBAdvertisementData` / `CBUUID` | CoreBluetooth typealiases; ObjC constants (`CBManagerStatePoweredOn`, `CBCharacteristicPropertyNotify`, `CBCharacteristicWriteWithoutResponse`, etc.) come directly from CoreBluetooth |
| `BLE2WiFiConfiguration` | `configure(url:bearerToken:allowInsecure:)`, `configure(endpoint:bearerToken:allowInsecure:)`, `endpoint`, `configurationRequiredNotification` |
| `ObjectiveCBridge` (ObjC `BLE2WiFiBridge`) | `configureWithURL:bearerToken:allowInsecure:error:`, `configureWithEndpoint:bearerToken:allowInsecure:error:` |
| `BLE2WiFiError` | `message`, `errorDescription`, `gattStatus` (optional `1...255` status on failed results) |
| `BLE2WiFiReconnect` | Custom init option key, Boolean |

### 1.3 iOS Gap List

**Explicitly unsupported / will not take effect (unsupported)**

| Item | Reason / Recommendation |
| --- | --- |
| `CBPeripheralManager`, `CBPeripheralManagerDelegate`, `CBATTRequest`, `CBMutableService`, `CBMutableCharacteristic`, `CBPeripheralManagerAuthorizationStatus` | The SDK implements only the Central role; these types are undefined, so references fall back to system CoreBluetooth (if also imported) or fail to compile. Use real Bluetooth for peripheral/advertising work. |
| `CBCentralManagerOptionRestoreIdentifierKey`, `willRestoreState` | State restoration is not implemented; the init option is ignored. |
| `CBCentralManagerOptionShowPowerAlertKey` | init options only read `BLE2WiFiReconnect`; the rest are ignored. |
| `CBCentralManagerScanOptionSolicitedServiceUUIDsKey` | scan options only read `AllowDuplicates`; use the `serviceUUIDs` parameter for filtering instead. |
| `CBConnectPeripheralOptionEnableAutoReconnect`, `CBConnectPeripheralOptionNotifyOnConnectionKey`, etc. (`CBConnectPeripheralOption*`) | `connect(options:)` does not read options; automatic reconnect only uses the init `BLE2WiFiReconnect`. |
| `CBPeripheral.openL2CAPChannel` / `didOpenL2CAPChannel` | L2CAP channel APIs and callbacks are not implemented. |
| `peripheralIsReady(toSendWriteWithoutResponse:)` | Not declared on the delegate; `canSendWriteWithoutResponse` merely equals connected, with no flow-control event. |
| `peripheral(_:didModifyServices:)` | Declared in the protocol (optional) but never invoked by the SDK. |
| `centralManager(_:didUpdateANCSAuthorizationFor:)` | Not declared in the protocol; the SDK does not handle ANCS. |
| `CoreBluetooth.<Type>` explicit module qualification (e.g., `CoreBluetooth.CBCentralManager`) | Not switched; still uses system CoreBluetooth. Use `#if BLE2WIFI` to choose the import and write the bare type name. |
| Background scanning / `UIBackgroundModes=bluetooth-central` / state restoration | The SDK provides no background BLE; suitable only for foreground Debug integration. |

**Partial support / approximate semantics (boundaries you need to know)**

- Write fragmentation: automatic `offset/final` fragmentation happens **only when `mtu` is known** (from the connect result's `mtu`) and the payload exceeds `min(mtu-3, maximumWriteLength)`; when `mtu == nil`, a single `write` is kept. `withResponse` calls back once only for the final chunk.
- iOS has **no public MTU request API**; `mtu` only comes from the connect result and cannot be negotiated actively.
- `maximumWriteValueLength(for:)` returns the same value for both write types.
- `state` is the WS connection state, not the real radio state.
- `readRSSI`, `discoverIncludedServices`, `synchronizeCallbacks`, `canSendWriteWithoutResponse`, `isPrimary`, `includedServices` are localOnly (see the table above).
- `pair` is a mock pairing gate (the first GATT operation that hits `Link is not paired` / `gattStatus 0x05` automatically `pair`s and retries once); there is no SMP, link encryption, or system pairing prompt.
- `retrievePeripherals` only covers cached peripherals; `retrieveConnectedPeripherals` only covers connected links.
- Reads/writes require the corresponding characteristic/descriptor to have been discovered first; a failed object ownership check produces a local error.
- If `BLE2WiFiReconnect` is not enabled, a WS disconnect requires recreating `CBCentralManager`; recreating it is also recommended after `configure` with a new address.
- Callbacks run on the supplied queue (main by default); `synchronizeCallbacks` only performs queue synchronization.

### 1.4 iOS Notes

- Central / GATT Client only; it does not simulate real radio, SMP pairing/encryption, system pairing prompts, background scanning, state restoration, or HID/ANCS system services.
- `CBUUID`, `CBManagerState`, etc. remain CoreBluetooth typealiases; `CBUUID(string:)` and similar APIs are provided by CoreBluetooth.
- `CBPeripheralDelegate`'s `didReadRSSI` / `didDiscoverIncludedServicesFor` are localOnly (no WS event source).
- `didModifyServices` is declared but never invoked; `peripheralIsReady`, `didUpdateANCSAuthorizationFor`, L2CAP, and `CBPeripheralManager` are not implemented.
- `init(options:)` only recognizes `BLE2WiFiReconnect`; `scan options` only recognizes `AllowDuplicates`; `connect options` is ignored.
- `configure` is thread-safe (internal NSLock); calling it before creating the manager is recommended. `endpoint` reads back the current configuration.

---

## 2. Android (Java / Kotlin + Gradle Hook)

Android uses a **Gradle bytecode Hook**: only in Debug builds does it remap types/calls in project source classes under the `ble2wifi.packages` prefixes, replacing `android.bluetooth.*` types with embedded classes in `dev.ble2wifi.BridgeBle`.

### 2.1 Integration

```gradle
// App module build.gradle
plugins {
    id 'com.android.application'
    id 'dev.ble2wifi.hook' version '0.1.1'
}
dependencies { debugImplementation 'dev.ble2wifi:runtime:0.1.1' }
```
```properties
# gradle.properties: package prefixes whose source uses BLE types/callbacks (comma-separated)
ble2wifi.packages=com.example.app.ble
```
```java
// Debug startup code, main thread, before scanning
BridgeBle.configure("ws://127.0.0.1:8765/ble", null, true);
BluetoothManager manager = getSystemService(BluetoothManager.class); // must use the Class overload
```
Required steps:

1. Add the SDK Maven repository to `pluginManagement.repositories` / `dependencyResolutionManagement.repositories` in `settings.gradle` (see [android/demo/settings.gradle](../android/demo/settings.gradle)).
2. Apply the `dev.ble2wifi.hook` plugin in the app module and add `debugImplementation 'dev.ble2wifi:runtime:0.1.1'`.
3. Set `ble2wifi.packages=<package prefixes>` (comma-separated package prefixes) in `gradle.properties`; an empty value instruments nothing.
4. Call `BridgeBle.configure(url, bearerToken, allowInsecure)` on the main thread in Debug startup code.
5. Plaintext `ws://` requires Debug manifest `android:usesCleartextTraffic="true"` or a network security config (`BridgeBle.configure` detects this and throws with an explanation); `wss://` does not.
6. On Android 17 (API 37), targetSdk ≥ 37 requires the `ACCESS_LOCAL_NETWORK` runtime permission before accessing the LAN (declared in the runtime's merged manifest).
7. Release does not link the runtime and is not instrumented.

### 2.2 Supported APIs

Types remapped by the Hook (`BleVisitor.TYPES`):

| Original type | Mapped to |
| --- | --- |
| `android.bluetooth.BluetoothManager` | `BridgeBle$Manager` |
| `android.bluetooth.BluetoothAdapter` | `BridgeBle$Adapter` |
| `android.bluetooth.BluetoothDevice` | `BridgeBle$Device` |
| `android.bluetooth.BluetoothGatt` | `BridgeBle$Gatt` |
| `android.bluetooth.BluetoothGattCallback` | `BridgeBle$GattCallback` |
| `android.bluetooth.le.BluetoothLeScanner` | `BridgeBle$Scanner` |
| `android.bluetooth.le.ScanCallback` | `BridgeBle$ScanCallback` |
| `android.bluetooth.le.ScanResult` | `BridgeBle$ScanResult` |
| `android.bluetooth.le.ScanRecord` | `BridgeBle$ScanRecord` |

In addition, the Hook rewrites `Context.getSystemService(Class)` and `Context.registerReceiver` / `unregisterReceiver` (see 2.4).

`BluetoothGattService` / `BluetoothGattCharacteristic` / `BluetoothGattDescriptor` / `BluetoothProfile` / `BluetoothStatusCodes` / `ScanFilter` / `ScanSettings` / `ParcelUuid` remain system classes: BridgeBle constructs and populates them during discover, so `getUuid()` / `getProperties()` / `getValue()` / `setValue()` and similar methods work normally.

**BridgeBle / Manager / Adapter / Device**

| API | Status | Notes |
| --- | --- | --- |
| `BridgeBle.configure(Context, url, token, allowInsecure)` / `configure(url, token, allowInsecure)` | supported | Must be called on the main thread; validates `wss://` or `ws:// + allowInsecure`; closes the old socket and creates a new Session |
| `BridgeBle.getSystemService(Context, Class)` | supported | The Hook rewrites `Context.getSystemService(Class)` to call this |
| `BridgeBle.registerReceiver` / `unregisterReceiver` | supported | The Hook rewrites the corresponding Context methods; used for bond/UUID broadcast proxying |
| `BluetoothManager.getAdapter()` | supported | Returns the mock Adapter |
| `getConnectionState(device, profile)` | supported | GATT profile only; returns CONNECTED / DISCONNECTED based on connected links |
| `getConnectedDevices(profile)` / `getDevicesMatchingConnectionStates(profile, states)` | supported | GATT profile only / matches STATE_CONNECTED only |
| `BluetoothAdapter.getDefaultAdapter()` | supported | Returns the mock Adapter (static calls are remapped too) |
| `isEnabled()` / `getState()` | supported | enabled = configured and socket not closed; STATE_ON / STATE_OFF |
| `getBluetoothLeScanner()` | supported | Returns Scanner when enabled, otherwise `null` |
| `getRemoteDevice(String)` / `getRemoteDevice(byte[])` / `getRemoteLeDevice(String, int)` | supported | Constructs/caches a Device by address; validates MAC format |
| `getBondedDevices()` | supported | Returns devices whose mock bond is BONDED |
| `checkBluetoothAddress(String)` | supported | Standard MAC validation |
| `BluetoothDevice.getAddress()` / `getName()` | supported | From `scan.result` / constructor arguments |
| `getUuids()` / `fetchUuidsWithSdp()` | supported | `getUuids` returns the last discover cache (`null` before discover); `fetchUuidsWithSdp` broadcasts `ACTION_UUID` on connect |
| `createBond()` / `createBond(int)` | supported | Mock bond: BONDING broadcast → pair success → BONDED; failure → NONE |
| `getBondState()` | supported | Mock bond state |
| `connectGatt(Context, boolean, GattCallback[, transport[, phy[, Handler]]])` | supported | All 4 overloads map to connect; only `TRANSPORT_LE` / `TRANSPORT_AUTO` are accepted, other transports fail |

**Scanner / ScanCallback / ScanResult / ScanRecord**

| API | Status | Notes |
| --- | --- | --- |
| `startScan(ScanCallback)` | supported | Full scan, maps to `scan.start` |
| `startScan(List<ScanFilter>, ScanSettings, ScanCallback)` | supported | Supports `deviceAddress` / `deviceName` / `serviceUuid(+mask)` filters; unsupported settings/filters trigger `onScanFailed(FEATURE_UNSUPPORTED)` |
| `stopScan(ScanCallback)` | supported | Maps to `scan.stop` (stops only the matching callback) |
| `onScanResult(int, ScanResult)` / `onScanFailed(int)` | supported | Scan callback / failure callback (1/3/4) |
| `ScanResult.getDevice()` / `getRssi()` / `getScanRecord()` / `getTimestampNanos()` | supported | `scan.result` fields |
| `isConnectable()` / `isLegacy()` / `getDataStatus()` / `getPrimaryPhy()` / `getSecondaryPhy()` / `getAdvertisingSid()` / `getTxPower()` / `getPeriodicAdvertisingInterval()` | supported | Constants / scan values; missing `getTxPower` is `TX_POWER_NOT_PRESENT` |
| `ScanRecord.getDeviceName()` / `getServiceUuids()` / `getManufacturerSpecificData(...)` / `getServiceData(...)` / `getTxPowerLevel()` | supported | Advertisement fields; the first 2 bytes of `manufacturerData` are split off as a little-endian company id (<2 bytes are not added to the SparseArray) |
| `ScanRecord.getAppearance()` / `getRawManufacturerData()` | supported | **Mock-specific extensions** (not present in android.jar; ordinary source must call them as extensions or via reflection); missing `appearance` is `-1`, missing raw data is `null` |
| `ScanRecord.getBytes()` / `getAdvertisingDataMap()` / `getAdvertiseFlags()` / `getServiceSolicitationUuids()` / `toString()` | supported | Synthesizes complete AD bytes from structured `scan.result` fields (including optional `advertiseFlags`, `serviceSolicitationUuids`; default flags `0x06`); getters and the AD map read from the same bytes; supports custom WS fixtures or Profile extension fields; the server does not retain raw over-the-air advertisements |
| `ScanResult` `Parcelable` / `equals` / `hashCode` / `DATA_TYPE_*` / `ScanCallback.SCAN_FAILED_*` constants | supported | Self-consistent mock Parcelable round-trip; constants aligned with android-35 and audited by `scripts/android-api-diff.mjs` |

**BluetoothGatt / BluetoothGattCallback**

| API | Status | Notes |
| --- | --- | --- |
| `discoverServices()` | supported | Maps to `discover`; parses services/characteristics/descriptors and calls back `onServicesDiscovered` |
| `getServices()` / `getService(UUID)` | supported | Returns discovered services (empty before discover) |
| `readCharacteristic(c)` | supported | Maps to `read`; on success writes `characteristic.value` and calls back the 4-arg `onCharacteristicRead` |
| `writeCharacteristic(c)` / `writeCharacteristic(c, byte[], int)` | supported | Maps to `write`; allowed within `writeLimit`; automatically splits into `offset/final` fragments when mtu is known; FIFO serialized |
| `setCharacteristicNotification(c, boolean)` | supported | **Local notification registration only** (does not send `subscribe` or write CCCD); accepted only for notify/indicate characteristics |
| `writeDescriptor(d)` / `writeDescriptor(d, byte[])` | supported | CCCD writes drive `subscribe` (ENABLE_NOTIFICATION / ENABLE_INDICATION / DISABLE; repeating the same value is idempotent, does not re-trigger server hooks/rules, still calls back `onDescriptorWrite`); custom descriptors → `descriptor.write`; notification delivery requires local registration enabled and CCCD subscribed |
| `readDescriptor(d)` | supported | CCCD returns `cccdValue` locally; custom descriptors → `descriptor.read`; calls back the 4-arg `onDescriptorRead` |
| `requestMtu(int)` | supported | Maps to `mtu.request` (23..517); updates that link's fragmentation threshold and calls back `onMtuChanged`; **not a real ATT MTU exchange** |
| `connect()` | supported | Reconnects the same mock Gatt (reusable after disconnect) |
| `disconnect()` / `close()` | supported | `disconnect` calls back `onConnectionStateChange(DISCONNECTED)`; `close` does not call back |
| `getConnectionState(device)` / `getConnectedDevices()` / `getDevicesMatchingConnectionStates(int[])` | supported | Returns based on this Gatt's connection state |
| `onConnectionStateChange` / `onServicesDiscovered` | supported | Connection / discovery callbacks |
| `onCharacteristicRead` (3-arg / 4-arg) | supported | The SDK calls the 4-arg form (`byte[] value, int status`); the 3-arg form delegates by default |
| `onCharacteristicWrite` | supported | Write completion/failure (called only once for fragmented writes) |
| `onCharacteristicChanged` (2-arg / 3-arg) | supported | The SDK calls the 3-arg form (`byte[] value`); the 2-arg form delegates by default |
| `onDescriptorRead` (3-arg / 4-arg) / `onDescriptorWrite` | supported | The 3-arg form delegates to the 4-arg form by default |
| `onMtuChanged` | supported | requestMtu callback |
| `requestConnectionPriority` / `readRemoteRssi` / `beginReliableWrite` / `executeReliableWrite` / `abortReliableWrite` / `readPhy` / `setPreferredPhy` | **localOnly** | See 2.3 |
| `onConnectionPriorityChanged` / `onReadRemoteRssi` / `onReliableWriteCompleted` / `onPhyUpdate` / `onPhyRead` / `onServiceChanged` | **localOnly** | See 2.3 |

**Main constants**

- `BluetoothGatt.GATT_SUCCESS` (0), `GATT_FAILURE` (257), and `GATT_READ_NOT_PERMITTED` 2 / `GATT_WRITE_NOT_PERMITTED` 3 / `GATT_INSUFFICIENT_AUTHENTICATION` 5 / `GATT_REQUEST_NOT_SUPPORTED` 6 / `GATT_INVALID_OFFSET` 7 / `GATT_INSUFFICIENT_AUTHORIZATION` 8 / `GATT_INVALID_ATTRIBUTE_LENGTH` 13 / `GATT_INSUFFICIENT_ENCRYPTION` 15 / `GATT_CONNECTION_CONGESTED` 143 / `GATT_CONNECTION_TIMEOUT` 147.
- `BluetoothGatt.CONNECTION_PRIORITY_BALANCED` / `HIGH` / `LOW_POWER` / `DCK`; `BluetoothGattCharacteristic.WRITE_TYPE_DEFAULT` / `WRITE_TYPE_NO_RESPONSE`; `BluetoothGattDescriptor.ENABLE_NOTIFICATION_VALUE` / `ENABLE_INDICATION_VALUE` / `DISABLE_NOTIFICATION_VALUE`.
- `BluetoothDevice.BOND_NONE` / `BOND_BONDING` / `BOND_BONDED`, `TRANSPORT_AUTO` / `TRANSPORT_LE` / `TRANSPORT_BREDR`, `PHY_LE_1M` / `2M` / `CODED`; `BluetoothAdapter.STATE_ON` / `OFF` / `TURNING_ON` / `TURNING_OFF`; `BluetoothProfile.STATE_CONNECTED` / `STATE_DISCONNECTED` / `GATT`.
- `ScanCallback.SCAN_FAILED_ALREADY_STARTED` 1 / `INTERNAL_ERROR` 3 / `FEATURE_UNSUPPORTED` 4; `ScanSettings.CALLBACK_TYPE_ALL_MATCHES`; `ScanResult.DATA_COMPLETE` / `TX_POWER_NOT_PRESENT` / `PHY_UNUSED` / `SID_NOT_PRESENT`; `BluetoothStatusCodes.SUCCESS` / `ERROR_UNKNOWN`.
- `ScanFilter.Builder.setDeviceName` / `setDeviceAddress` / `setServiceUuid(+mask)` are supported.

### 2.3 Android Gap List

**Explicitly unsupported / will not take effect (unsupported)**

| Item | Reason / Recommendation |
| --- | --- |
| `BluetoothLeAdvertiser`, `startAdvertising` / `stopAdvertising`, `getBluetoothLeAdvertiser` | BLE peripheral advertising is not implemented; `getBluetoothLeAdvertiser()` is always `null`. Only Central is available. |
| `BluetoothGattServer`, `openGattServer` | The GATT Server role is not implemented. |
| `BluetoothAdapter.startLeScan` / `stopLeScan` / `LeScanCallback` | Legacy LE scan APIs are not mapped (Hook TYPES has no `LeScanCallback`, and Adapter has no `startLeScan` method); use `BluetoothLeScanner.startScan(...)` instead. |
| `BluetoothAdapter.startDiscovery` | Classic discovery is not simulated (always `false`). `cancelDiscovery` / `isDiscovering` are localOnly. |
| PendingIntent versions of `startScan` / `stopScan` | `startScan(..., PendingIntent)` returns `ERROR_UNKNOWN`; `stopScan(PendingIntent)` is a no-op. Use the `ScanCallback` versions instead. |
| `ScanSettings.Builder.setReportDelay(long)` | A non-zero reportDelay triggers `onScanFailed(SCAN_FAILED_FEATURE_UNSUPPORTED)`. |
| `ScanFilter.Builder.setManufacturerData` / `setServiceData` / `setServiceSolicitationUuid` | Triggers `onScanFailed(SCAN_FAILED_FEATURE_UNSUPPORTED)`; only `deviceAddress` / `deviceName` / `serviceUuid(+mask)` are supported. |
| `getSystemService(Context.BLUETOOTH_SERVICE)` / `getSystemService("bluetooth")` | **The Hook only rewrites the `getSystemService(Class)` overload**; the string/constant overloads return the real system `BluetoothManager` and do not go through the mock. Use `getSystemService(BluetoothManager.class)` instead. |
| `ContextCompat.getSystemService` / `ContextCompat.registerReceiver` / `unregisterReceiver` | The androidx.core helper methods live in precompiled dependencies and are not rewritten by the Hook; call the Context methods directly. |
| Reflective access to `android.bluetooth.*` (`Class.forName` / `getDeclaredMethod`, etc.) | The Hook performs static bytecode rewriting; reflection / precompiled dependencies are not remapped. |
| `onBatchScanResults(List<ScanResult>)` | Batch scanning is not implemented and is never called; results are always delivered one by one via `onScanResult`. |
| 4-arg status overload of `onCharacteristicChanged` (`…, byte[] value, int status`) | This overload is declared but never called; the SDK only calls the 3-arg `onCharacteristicChanged(gatt, characteristic, byte[] value)`. Override the 3-arg form (the old 2-arg form delegates). |
| `BluetoothDevice.createRfcommSocketToServiceRecord` and other classic Bluetooth sockets / `listenUsingRfcomm…` | Not mapped; GATT simulation only. |

**Local only / no WS event source (localOnly)**

| Item | Notes |
| --- | --- |
| `BluetoothGatt.requestConnectionPriority(int)` | Recorded locally and asynchronously calls back `onConnectionPriorityChanged`; no WS request and no effect on the link. |
| `BluetoothGatt.readRemoteRssi()` | Uses the RSSI from the latest `scan.result` to call back `onReadRemoteRssi` locally; no WS request (`-127` when unknown). |
| `beginReliableWrite` / `executeReliableWrite` / `abortReliableWrite` | Only sets/clears local flags; `execute` calls back `onReliableWriteCompleted(SUCCESS)` locally; no WS and no real reliable write. |
| `readPhy()` / `setPreferredPhy(int, int, int)` | Recorded locally and calls back `onPhyRead` / `onPhyUpdate`; initial txPhy/rxPhy come from the `connectGatt` phy argument. |
| `onConnectionPriorityChanged` / `onReadRemoteRssi` / `onReliableWriteCompleted` / `onPhyUpdate` / `onPhyRead` | Triggered only by the corresponding local methods; no WS event source. |
| `onServiceChanged` | Declared, but the mock has no natural event source, so the SDK never calls it (it can only be invoked manually). |
| `flushPendingScanResults` | No-op; results are always delivered immediately one by one via `onScanResult`. |
| `BluetoothAdapter.enable()` / `disable()` | No-op; enabled state is determined by `configure` / the socket. |
| Capability queries such as `isLe2MPhySupported`, `getLeMaximumAdvertisingDataLength`, `getMaxConnectedAudioDevices`, `getScanMode`, `getProfileConnectionState` | Local constants/fixed values (Le2M=true, others false; 31; 1; SCAN_MODE_CONNECTABLE; STATE_DISCONNECTED). |
| `setPin(byte[])` / `setPairingConfirmation(boolean)` | Mock pairing input: any non-empty PIN is accepted, confirmation is always `true`; no system dialog. |
| `getAlias` / `setAlias`, `getBluetoothClass` (always `null`), `getType` / `getAddressType`, `BluetoothAdapter.getAddress()` / `getName()` | Local alias / fixed values (LE, PUBLIC, 02:00:00:00:00:00, BLE2WiFi Mock). |
| `cancelDiscovery` / `isDiscovering` | `cancelDiscovery` always returns `true` (no-op); `isDiscovering` is always `false`. |
| `ScanSettings.Builder.setScanMode` / `setNumOfMatches` / `setMatchMode` / `setLegacy` / `setPhy` | These settings fields are ignored (only callbackType and reportDelay are checked). |

**Partial support / approximate semantics**

- `requestMtu` maps to `mtu.request` and updates the fragmentation threshold for that link; **no real ATT MTU exchange** is performed.
- `connectGatt` accepts only `TRANSPORT_LE` / `TRANSPORT_AUTO`; other transports fail.
- Fragmented writes: `chunkLimit = min(mtu-3, writeLimit)`; the total write limit comes from connect's `maxWriteLength` (default 512, max 8192); not real GATT prepare/execute.
- `createBond` is a mock bond (BONDING → BONDED/NONE broadcasts); no SMP / system pairing prompt / real system bond broadcast. When Android 14+ rejects the standard protected broadcast, a `dev.ble2wifi.action.BOND_STATE_CHANGED` proxy action is sent instead, and only Hooked `registerReceiver` calls translate it back into the standard action/extras.
- The first GATT operation that hits `Link is not paired` (or `gattStatus 0x05`) automatically `pair`s and retries once.
- Scan filters support only `deviceAddress` / `deviceName` / `serviceUuid(+mask)`; `serviceUuid` filtering is performed on the server, while the mask is matched locally.
- `getUuids()` is `null` before discover; `fetchUuidsWithSdp()` is only effective while connected.
- `BluetoothDevice.getType()` is always `DEVICE_TYPE_LE`, and `getAddressType()` is always `ADDRESS_TYPE_PUBLIC`.

### 2.4 Hook Limitations (Important)

- **Debug buildType only**: `BleHookPlugin` registers with `components.selector().withBuildType("debug")`; Release is not instrumented.
- **Only `ble2wifi.packages` prefixes**: `isInstrumentable` requires the class name to start with `prefix + "."` and not start with `dev.ble2wifi.BridgeBle`; an empty value instruments nothing. Each prefix must match `[a-zA-Z_$][\w$]*(\.[a-zA-Z_$][\w$]*)+`, otherwise the plugin reports an error.
- **PROJECT scope only**: only project source classes of the app itself are rewritten (`InstrumentationScope.PROJECT`); dependency libraries / AARs / precompiled SDKs / annotation-processor-generated code are not instrumented.
- **Only 9 types + 3 groups of Context methods are rewritten** (see 2.2). Other `android.bluetooth.*` types (`BluetoothGattService`, `BluetoothLeAdvertiser`, `BluetoothGattServer`, etc.) remain system classes; `BluetoothGattService/Characteristic/Descriptor` work normally as value objects.
- **`getSystemService` only rewrites the `(Ljava/lang/Class;)Ljava/lang/Object;` overload**. The string form `getSystemService("bluetooth")` and `getSystemService(Context.BLUETOOTH_SERVICE)` are not rewritten (the self-check reports them as unsupported).
- **`registerReceiver` / `unregisterReceiver` only rewrite the 4 `BroadcastReceiver` overloads + `unregisterReceiver(BroadcastReceiver)`**, and require the call owner to be `android.content.Context` or have `android.content.Context` in its superclass chain (`ClassContext` resolvable) — determined by `isContext()`. `ContextCompat.registerReceiver`, manifest receivers, and other helpers are outside the proxy scope.
- **Reflection / dynamic calls are not rewritten**: `Class.forName("android.bluetooth.BluetoothAdapter")`, `getDeclaredMethod`, dynamic proxies, JNI, etc. still point to system classes. The self-check only recognizes literals such as `Class.forName("android.bluetooth…")`.
- **String constant pools / type signatures of constant fields**: ClassRemapper remaps type descriptors, but class names inside strings (e.g., `"android.bluetooth.BluetoothGatt"`) are unaffected.
- `ble2wifi.packages` must cover the classes that **call BLE APIs and the callback classes** (anonymous inner classes / lambda synthetic classes are also in the package).
- `BridgeBle.configure` must be called on the main thread before scanning; when not configured, `BluetoothAdapter.isEnabled()` is false, `getBluetoothLeScanner()` returns `null`, and `startScan` triggers `onScanFailed(INTERNAL_ERROR)`.
- Only one scan is allowed per session at a time; a second `startScan` triggers `onScanFailed(SCAN_FAILED_ALREADY_STARTED)`.
- After a WS disconnect, `configure` must be called again before scanning/connecting; `configure` closes the old socket and creates a new Session.
- Android 14+ (API 34) apps cannot send protected broadcasts: the Hook's `registerReceiver` proxy only works for **Hooked `registerReceiver` calls**; manifest-declared receivers and other receivers do not receive mock bond broadcasts.

### 2.5 Android Notes

- `BluetoothGattService` / `BluetoothGattCharacteristic` / `BluetoothGattDescriptor` etc. are constructed by BridgeBle; system methods such as `getUuid` / `getProperties` / `getValue` / `setValue` / `getDescriptor` work normally.
- `getServices()` returns an `ArrayList` copy; it is empty before discover.
- `onServiceChanged` has no natural event source; the 4-arg status overload of `onCharacteristicChanged` is never called; for the localOnly list see 2.3.
- **Request timeouts and disconnects**: an 8s timeout on a single WS request fails only the current request (GATT callbacks report a failure status; scan maps to `SCAN_FAILED_INTERNAL_ERROR`) without closing the WebSocket or session; late results are ignored; malformed JSON / non-v1 / binary frames still close the session. `requestTimeoutFailsOnlyTheGattOperationAndKeepsLinkAndSessionAlive` is covered by a Robolectric test.
- **android-35 public API surface audit**: `scripts/android-api-diff.mjs` compares the 9 Hook-remapped types against android-35 `android.jar`; currently **308/308 members covered, 0 missing, 0 conflicts** (`android/api-diff-baseline.json` is empty); coverage does not mean everything is usable. Non-simulatable `openGattServer`, RFCOMM/L2CAP sockets, and legacy `startLeScan` throw an `UnsupportedOperationException` containing the method name; no-op/approximate behavior such as `getProfileProxy` / `startDiscovery` is described in 2.3 and the gap notes.
- `getScanMode()` is always `SCAN_MODE_CONNECTABLE`; capability queries such as `isMultipleAdvertisementSupported` are always `false` (`isLe2MPhySupported` is always `true`).
- Android 17 (API 37) with targetSdk ≥ 37 requires the `ACCESS_LOCAL_NETWORK` runtime permission (declared in the Runtime merged manifest; the host must request it).
- One Session allows at most 16 GATT links (protocol limit); multiple devices are provided by desktop multi-device mode / the `devices` array.

---

## 3. Top Gap List (ordered by impact)

1. **iOS peripheral role / advertising**: `CBPeripheralManager` etc. are completely unimplemented (Central only).
2. **iOS background / state restoration**: `CBCentralManagerOptionRestoreIdentifierKey`, `willRestoreState`, and `UIBackgroundModes` are all unsupported.
3. **iOS explicit `CoreBluetooth.*` / no compatibility header / prebuilt SDKs are not taken over**: only source that explicitly imports BLE2WiFi is switched; adding the Pod alone is not enough.
4. **Android advertising / peripheral**: `BluetoothLeAdvertiser` is always `null`, and `BluetoothGattServer` / `openGattServer` are unimplemented (the latter now throws a clear `UnsupportedOperationException` instead of silently throwing `NoSuchMethodError`).
5. **Android Hook coverage**: string `getSystemService`, `ContextCompat`, reflection, precompiled dependencies, non-Debug builds, and classes not listed in `ble2wifi.packages` do not take effect.
6. **Android scanning limits**: PendingIntent scans, `setReportDelay`, `setCallbackType` ≠ ALL_MATCHES, `setManufacturerData` / `setServiceData` / `setServiceSolicitationUuid` filters, and `onBatchScanResults` are all unsupported.
7. **Android classic Bluetooth / legacy scanning**: `startDiscovery` is a no-op/false; `startLeScan`, RFCOMM/L2CAP socket creation/listening throw a clear `UnsupportedOperationException`; `stopLeScan` is a safe no-op.
8. **localOnly (Android)**: `requestConnectionPriority`, `readRemoteRssi`, reliable write, PHY, `onServiceChanged`, `onConnectionPriorityChanged`, etc. have no WS event source.
9. **localOnly (iOS)**: `readRSSI`, `discoverIncludedServices`, `synchronizeCallbacks`, `canSendWriteWithoutResponse`, `isPrimary`, `includedServices`.
10. **Declared but never triggered / undeclared callbacks**: `didModifyServices`, `peripheralIsReady`, `didUpdateANCSAuthorizationFor`, the 4-arg status overload of `onCharacteristicChanged`, `onServiceChanged`.
11. **Real-link capability boundaries**: no real radio/HCI, no SMP pairing/link encryption, no real ATT MTU / prepare-execute long writes, no background BLE, no HID/ANCS system services.
12. **Android 14+ bond broadcast proxy**: only effective for `registerReceiver` calls rewritten by the Hook; manifest receivers / `ContextCompat.registerReceiver` do not work.
13. **Limited automated coverage of the iOS ObjC compatibility layer**: `BLEMode.h` already maps `CBDescriptor` and the Demo compiles / passes the real-device Legacy smoke, but per-API ObjC unit tests are still fewer than Swift ones; when adding APIs, keep compatibility-header mappings and ObjC tests in sync.

---

## 4. Compatibility Self-Check Tool (sdk-selfcheck)

### 4.1 Quick Start

```sh
# Run from the repository root: scans the iOS + Android Demos (the default paths are these two Demos)
node scripts/sdk-selfcheck.mjs

# Platform and paths (--path repeatable; directories are scanned recursively)
node scripts/sdk-selfcheck.mjs --platform all --path ios/demo --path android/demo

# Scan only the Android host source and emit JSON for CI
node scripts/sdk-selfcheck.mjs --platform android --path android/demo/src --json

# Make unknown fail too, or disable failure checking completely
node scripts/sdk-selfcheck.mjs --path app/src --fail-on unsupported,unknown
node scripts/sdk-selfcheck.mjs --path app/src --fail-on none

# Tests (11 items)
node --test scripts/sdk-selfcheck.test.mjs

# Chinese output: English is the default; add --lang zh-CN or set BLE2WIFI_LANG=zh-CN
node scripts/sdk-selfcheck.mjs --lang zh-CN
```
Root scripts (added to the root `package.json` by the lead):

```sh
npm run selfcheck:sdk -- --platform all --path ios/demo --path android/demo
npm run test:tools
```
`selfcheck:sdk` is equivalent to `node scripts/sdk-selfcheck.mjs`; `test:tools` runs `node --test scripts/sdk-selfcheck.test.mjs` (plus the other tool tests).

### 4.2 Parameters

| Parameter | Description |
| --- | --- |
| `--platform <android\|ios\|all>` | Platform(s) to scan, default `all`. Only source files with the matching extensions are scanned, and integration hints are filtered accordingly. |
| `--path <file\|dir>` | Repeatable. Directories are scanned recursively; when omitted, defaults to the repository Demos: `ios/demo` + `android/demo` (only `ios/demo` with `--platform ios`). Relative paths resolve against cwd; default paths resolve against the repository root. |
| `--json` | Writes only a JSON report to stdout (safe for `JSON.parse`); exit-code semantics are unchanged. |
| `--fail-on <statuses>` | Comma-separated, repeatable: `unsupported`, `unknown`, `localOnly`, `supported`, `none`. Default `unsupported` (from manifest `selfcheck.defaultFailOn`). |
| `--manifest <file>` | Overrides the manifest path; defaults to `sdk-coverage.json` at the repository root. |
| `--lang <en\|zh-CN>` | Output language, default `en` (also `BLE2WIFI_LANG`). Localizes human-readable messages/advice; labels, statuses, paths, and counts stay unchanged. |
| `-h` / `--help` | Help. |

### 4.3 Exit Codes

| Exit code | Meaning |
| --- | --- |
| `0` | Scan completed without hitting any status specified by `--fail-on` (by default only `unsupported` is checked; unknown / localOnly / supported do not fail) |
| `1` | Usage / IO error: unknown argument, non-existent path, no valid `--platform` value, no scannable files, unreadable manifest, etc. |
| `2` | A status specified by `--fail-on` was hit (default `unsupported`). With `--fail-on unknown`, unknown also returns 2. `--fail-on none` never returns 2. |

> Note: in `--json` mode, stdout is pure JSON and error messages go to stderr. If the pipe closes early (e.g., `| head`), the process exits quietly.

### 4.4 Scan Scope

- Source: `.swift` / `.m` / `.mm` / `.h` → iOS; `.java` / `.kt` → Android.
- Config files (used only for integration hints and never produce findings): `Podfile`, `gradle.properties`, `AndroidManifest.xml`, `Info.plist`, `*.gradle` / `*.gradle.kts`, `*.xcconfig`, `*.pbxproj`.
- Default ignored directories (see manifest `selfcheck.ignoreDirectories`): `.git`, `node_modules`, `build`, `.build`, `.gradle`, `DerivedData`, `Pods`, `out`, `dist`, `test-results`, `playwright-report`, `.swiftpm`, `.idea`, `coverage`.
- Comments are stripped; **string literals are not matched by default** (so names such as CBPeripheralManager mentioned in logs are not falsely reported). Only rules with `matchInStrings: true` (such as `getSystemService("bluetooth")` and `Class.forName("android.bluetooth…")`) inspect string contents.
- Explicitly passed non-source/non-config files are skipped and listed in `warnings`; unsupported files inside explicit directories are silently ignored.
- **The self-check targets host-app source code**; do not run `--path .` on this repository root: that would scan the SDK's own implementation, Thinkcar sub-specs, and SDK tests (unsupported/unknown findings are expected there, e.g., `CBPeripheralManager`, `BLE2WiFiThinkcar*`). The default (no `--path`) scans only `ios/demo` and `android/demo`, which are passing Demo baselines.

### 4.5 Rule Sources and Manifest Structure

`sdk-coverage.json` is both the **documentation data source** and the **scan rule source**:

```text
version: 1
schema: "ble2wifi-sdk-coverage/v1"
platforms.ios   = { displayName, languages, fileExtensions, supported{classes,methods,callbacks,constants},
                    unsupported[], localOnly[], integration{}, notes[] }
platforms.android = same as above
selfcheck = {
  schema, defaultFailOn, exitCodes, ignoreDirectories,
  configFileNames[], configFileSuffixes[],
  rules: [{ id, platform, status, kind, label, patterns[], advice, source, matchInStrings? }],
  unknown: { ios:{pattern, knownSymbols[], advice}, android:{...} }
}
```
- In `rules`, each rule's `patterns` are JavaScript regular expressions (global match); `platform` limits them to the corresponding files.
- `status` ∈ `supported | unsupported | localOnly | unknown`; `kind` ∈ `class | method | callback | constant | option | property | usage | hook | token`.
- `matchInStrings: true` means the rule matches on text with string contents preserved; all other rules match on text with comments stripped and string contents blanked out.
- The `unknown` `pattern` matches on text with strings blanked out in the same way; if the matched token is not in `knownSymbols`, it is reported as `unknown` (rule id `unknown-token`).
- Each finding carries `rule`, `label`, `matched`, `file`, `line`, `column`, `snippet`, `advice`, and `source` (source-code basis).
- After changing the SDK: update the manifest → run `node --test scripts/sdk-selfcheck.test.mjs` → run the Demo self-check → update this document and `updated` in `sdk-coverage.json`.

Example rule (iOS scan):

```json
{
  "id": "ios-central-scan",
  "platform": "ios",
  "status": "supported",
  "kind": "method",
  "label": "CBCentralManager.scanForPeripherals(withServices:options:)",
  "patterns": ["\\bscanForPeripherals\\s*\\(", "\\bscanForPeripheralsWithServices\\s*:"],
  "advice": "Mapped to scan.start; options only recognizes CBCentralManagerScanOptionAllowDuplicatesKey.",
  "source": "Central.swift:132"
}
```
The `advice` shown above is the English-rendered text (the default output language); `sdk-coverage.json` stores the Chinese source guidance and the CLI localizes it at output, while `--lang zh-CN` returns the source text. `advice` is human-readable guidance, not a machine token.

### 4.6 How to Read the Report

**Text report** (default): it first prints a summary (files scanned / finding counts / PASS|FAIL), then lists each finding grouped as `UNSUPPORTED → UNKNOWN → LOCALONLY → SUPPORTED`. For `UNSUPPORTED` / `UNKNOWN` / `LOCALONLY`, it prints the match, rule, advice, and source line individually; frequent `SUPPORTED` hits are shown on a single line as `file:line:col + label + advice` (use `--json` for the full fields):

```text
[android] android/demo/src/debug/java/dev/ble2wifi/demo/GenericSmokeActivity.java:360:26  BluetoothAdapter.cancelDiscovery() / isDiscovering()
    Match: cancelDiscovery(  · rule: android-local-cancel-discovery
    Advice: localOnly: cancelDiscovery always returns true (no-op), isDiscovering always false; classic discovery is not simulated.
    Source: !adapter.cancelDiscovery() || !adapter.getBondedDevices().isEmpty()) {
```
Finally comes `INTEGRATION HINTS` (informational only; does not affect the exit code) and optional `WARNINGS`. Focus on `UNSUPPORTED`: it means the call definitively will not take effect, so either change the code or accept the limitation; `UNKNOWN` needs manual confirmation; `LOCALONLY` is not an error, but you should know it has no WS effect.

**JSON report** (`--json`):

| Field | Description |
| --- | --- |
| `schema` | `"ble2wifi-sdk-selfcheck/v1"` |
| `manifestVersion` / `manifest` | Manifest version and path |
| `generatedAt` / `platform` / `failOn` / `paths` | Inputs to this run |
| `summary.filesScanned` / `codeFiles{ios,android}` / `configFiles` / `skippedByPlatform` | Scan-scope statistics |
| `summary.findings{supported,unsupported,localOnly,unknown}` | Consistent with the counts in `findings[]` |
| `summary.integrationHints{found,missing,warning,info}` | Hint counts |
| `summary.failed` / `summary.exitCode` | Whether fail-on was hit / the corresponding exit code |
| `findings[]` | `platform`, `status`, `rule`, `kind`, `label`, `matched`, `file`, `line`, `column`, `snippet`, `advice`, `source` |
| `integration[]` | `platform`, `id`, `status` (`found/missing/warning/info`), `message`, `file`, `line`, `snippet`, `advice` |
| `warnings[]` | Non-fatal warnings such as skipped/unreadable inputs |

**Integration hints** (informational only; not counted in `findings` and do not affect the exit code):

- iOS: the BLE2WiFi pod in `Podfile`, `import BLE2WiFi`, `@import/#import <BLE2WiFi/…>`, `#if BLE2WIFI`, `BLE2WiFiConfiguration.configure` / `configureWithURL/Endpoint`, the `BLE2WIFI` build condition in the Xcode project, and `NSLocalNetworkUsageDescription` in `Info.plist`; when absent, a `missing` hint is emitted (for example, no `#if BLE2WIFI` found, no configure call found, an ObjC file did not import the compatibility header, or `allowInsecure: true` was not found).
- Android: the `dev.ble2wifi.hook` plugin, `dev.ble2wifi:runtime` dependency, `ble2wifi.packages`, `BridgeBle.configure(...)`, `getSystemService(BluetoothManager.class)`, `usesCleartextTraffic="true"`, and `ACCESS_LOCAL_NETWORK`; when absent, `missing` / `info` / `warning` hints are emitted.
- If `--path` does not cover build files (e.g., scanning only `android/demo/src`), `android-gradle` shows an `info` hint ("no Gradle build files scanned"); this is not an error.

### 4.7 Demo Trial Run Results (2026-12-23, actual output)

Command: `node scripts/sdk-selfcheck.mjs --platform all --path ios/demo --path android/demo`

Current default (English) output:

```text
BLE2WiFi SDK selfcheck  ·  manifest v1  ·  platform=all  ·  fail-on=unsupported
Paths: ios/demo, android/demo
Scanned: 16 source files (ios 13, android 3), 8 config files
Results: supported 210 · unsupported 0 · localOnly 21 · unknown 0  =>  PASS (exit 0)
```

Historical note: an earlier trial run on 2026-12-23, before English became the CLI default, printed the same summary in Chinese (14 source files at that time, before the two localization source files were added). That Chinese stdout is a historical record only; the current CLI defaults to English, and `--lang zh-CN` or `BLE2WIFI_LANG=zh-CN` reproduces Chinese messages while data names stay English:

```text
扫描: 14 个源码文件 (ios 11, android 3), 8 个配置文件
结果: supported 210 · unsupported 0 · localOnly 21 · unknown 0  =>  PASS (exit 0)
integration hints: 13 found (0 missing / 0 warning / 0 info)
```

- iOS: 13 source files (Swift 3 + ObjC .m 5 + headers 5 including the shared localization helper), 3 config files (Podfile / Info.plist / project.pbxproj); supported 81 / localOnly 2 / unsupported 0 / unknown 0; hints 7 found.
- Android: 3 source files (`android/demo/src/debug/java/dev/ble2wifi/demo/*.java`) + 5 config files (build.gradle / settings.gradle / gradle.properties / two AndroidManifest files); supported 129 / localOnly 19 / unsupported 0 / unknown 0; hints 6 found in the full scan (when scanning only `android/demo/src`: 3 found + 1 info for missing Gradle files).
- Overall: supported 210, localOnly 21, unsupported 0, unknown 0, integration found 13 (iOS 7 + Android 6).
- localOnly hits mainly come from API surfaces the Demo actively exercises: `requestConnectionPriority`, `readRemoteRssi`, reliable write, `readPhy` / `setPreferredPhy`, `onConnectionPriorityChanged`, `onReadRemoteRssi`, `onReliableWriteCompleted`, `onPhyUpdate` / `onPhyRead`, `onServiceChanged`, `flushPendingScanResults`, `cancelDiscovery`, `getAlias`, `getBluetoothClass`, `BluetoothAdapter.getAddress/getName`, etc.; on iOS: `readRSSI` / `discoverIncludedServices` / `canSendWriteWithoutResponse` / `synchronizeCallbacks` / `didReadRSSI` / `didDiscoverIncludedServicesFor`.
- 0 unknown: all BLE types used by the Demo are in the manifest's knownSymbols; 0 unsupported: the Demo only uses supported APIs (and unsupported names in comments/strings are correctly ignored).
- Scanning only `--platform android --path android/demo/src`: 3 source files, supported 129 / localOnly 19 / unsupported 0 / unknown 0, exit 0; integration 3 found + 1 info (no Gradle files scanned).

The Demo's `android/demo/build.gradle`, `gradle.properties`, `ios/demo/Podfile`, `Info.plist`, and `project.pbxproj` all cover integration hints, so the full scan reports 13 found.

### 4.8 Tests

`node --test scripts/sdk-selfcheck.test.mjs`: all 11 tests pass (`node --test` takes about 2–4 s). Fixtures live in `scripts/fixtures/sdk-selfcheck/`:

| Fixture | Coverage |
| --- | --- |
| `ios/supported.swift` | supported hits, localOnly hits, and no false reports for unsupported names in comments/strings |
| `ios/unsupported.swift` | `CBPeripheralManager` / restore option / `CoreBluetooth.*` → exit 2, correct file:line |
| `ios/unknown.swift` | `CBAdvertisementDataScanResponseDataKey` → unknown, default exit 0; `--fail-on unknown` → exit 2 |
| `android/SupportedHost.java` | Android supported / localOnly hits; no false reports from comments/strings |
| `android/UnsupportedHost.java` | Advertising, discovery, string `getSystemService`, `startLeScan`, `setReportDelay`, `setManufacturerData` → exit 2 |
| `android/UnknownHost.java` | `BluetoothHeadset` token and `setCallbackType` → unknown, exit 0 |
| `integration/**` | 10 found hints covering Podfile / import / `#if BLE2WIFI` / hook / packages / configure / cleartext, etc. |

Tests also cover: `--json` is parseable and counts are consistent; `--platform` filtering and skipped counts; `--fail-on` comma lists / `none`; repeatable `--path` + directory recursion; Demo scanning (supported > 100, no unsupported/unknown, all integration hints found); non-existent path / unknown argument / invalid platform → exit 1; `--help` → exit 0.

---

## 5. Known Items That Cannot Be Statically Determined (Limitations)

The self-check is a **text/regex static scan**, not a compiler, type checker, or runtime verification:

1. **Reflection / dynamic dispatch / dynamic proxies / JNI**: dynamic class names other than `Class.forName`, `getDeclaredMethod`, and method names held in variables cannot be recognized (only the literal `Class.forName("android.bluetooth…")` is recognized).
2. **Precompiled dependencies / AARs / generated code**: these are outside the scan scope and are not rewritten by the Android Hook; manually confirm whether they also call BLE APIs.
3. **Cross-file conditional compilation and build variants**: `#if BLE2WIFI`, `BuildConfig`, flavors, and Gradle variable concatenation do not participate in the decision; scanning counts source text without judging whether a branch actually compiles.
4. **Overloads / generics / Kotlin extensions**: rules are regular expressions and do not parse signatures; for example, the 4-arg `onCharacteristicChanged` overload is recognized by text pattern, so multi-line / wrapped signatures may be missed; calls to same-named methods on different classes may be misjudged (context is added where possible for `getServiceData` / `getName`, etc., but it cannot be guaranteed).
5. **Data flow / type inference**: variable arguments to `getSystemService`, indirect `ContextCompat` calls, and wrapper helpers (`BluetoothHelper.getAdapter()`) are not recognized; unlisted methods on known classes are not discovered individually.
6. **Unknown-token heuristic**: only the `CB*` / `BLE2WiFi*` / `Bluetooth*` / `Scan*` naming families are covered; BLE wrappers with other naming styles (e.g., an in-house `BleClient`) will not match and need manual code review.
7. **Integration hints only indicate presence**: they do not verify whether Gradle configuration is correct or effective; a `missing` hint when build files were not scanned does not mean the configuration is absent (it may just not be covered by `--path`) and must not be treated as an error.
8. **Dynamic configuration**: the URL / token / allowInsecure passed to runtime `configure`, whether `ble2wifi.packages` covers the callers, and whether the build is Debug all require build/run verification.
9. **Source in default-ignored directories** (`build`, `Pods`, `DerivedData`, `.build`, etc.) is not scanned; if source really lives in such a directory, pass explicit files via `--path` (directory traversal still ignores same-named directories below).
10. **Not a substitute for compilation and real-device acceptance**: `unsupported` items definitively do not take effect; `unknown` needs manual confirmation; the final authority is `node --test`, each platform's builds/tests, and real-device acceptance.

---

## 6. Maintenance

- When changing SDK behavior → update `platforms.*` and `selfcheck.rules` in `sdk-coverage.json` (`source` points to the source line) → run `node --test scripts/sdk-selfcheck.test.mjs` → run the Demo self-check → update this document and `updated`.
- To add a host detection rule: add `{id, platform, status, kind, label, patterns, advice, source}` to `selfcheck.rules`; if string literals must be matched, add `"matchInStrings": true`.
- To add known symbols: update `selfcheck.unknown.<platform>.knownSymbols` (otherwise they are reported as `unknown`).
- Do not modify SDK source or `package.json` (root scripts are maintained by the lead).
