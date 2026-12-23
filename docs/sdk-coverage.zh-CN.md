# SDK 覆盖矩阵与兼容性自检

> [English](sdk-coverage.md) | **简体中文**

> **输出语言**：`sdk-selfcheck` 默认输出英文；中文输出需使用 `--lang zh-CN` 或设置 `BLE2WIFI_LANG=zh-CN`。可读的 `advice`/消息文本在输出边界本地化；规则、状态、路径与计数保持不变。

> 机器可读清单：[sdk-coverage.json](../sdk-coverage.json) · 自检 CLI：[scripts/sdk-selfcheck.mjs](../scripts/sdk-selfcheck.mjs) · 测试：[scripts/sdk-selfcheck.test.mjs](../scripts/sdk-selfcheck.test.mjs) · fixture：[scripts/fixtures/sdk-selfcheck/](../scripts/fixtures/sdk-selfcheck/)

本文档是 BLE2WiFi iOS / Android SDK 的**真实支持矩阵**（逐项对照源码核对，2026-12-23），并说明宿主 App 兼容性自检工具 `sdk-selfcheck` 的用法、报告阅读方式与已知静态分析边界。

```text
状态（与 sdk-coverage.json / 自检报告共用）:
  supported   已映射到 WS 协议并能在 mock 下工作
  unsupported 明确不支持或不会生效（默认 --fail-on 命中即 exit 2）
  localOnly   只在 SDK 本地产生行为/回调，没有 WS 事件源（不失败，但不要期待真实链路效果）
  unknown     静态扫描无法确定（未收录 BLE 类型 token 或需人工确认的 API）；默认 exit 0
```

核对依据：

- iOS：[Central.swift](../ios/sdk/Sources/BLE2WiFi/Central.swift)、[Peripheral.swift](../ios/sdk/Sources/BLE2WiFi/Peripheral.swift)、[Socket.swift](../ios/sdk/Sources/BLE2WiFi/Socket.swift)、[GenericSdkTests.swift](../ios/sdk/Tests/GenericSdkTests.swift)、[ios/README.md](../ios/README.zh-CN.md)。
- Android：[BridgeBle.java](../android/sdk/runtime/src/main/java/dev/ble2wifi/BridgeBle.java)、[BridgeSocket.java](../android/sdk/runtime/src/main/java/dev/ble2wifi/BridgeSocket.java)、[BleVisitor.java](../android/sdk/hook/src/main/java/dev/ble2wifi/hook/BleVisitor.java)、[BleHookPlugin.java](../android/sdk/hook/src/main/java/dev/ble2wifi/hook/BleHookPlugin.java)、[android/README.md](../android/README.zh-CN.md)。
- 协议：[protocol/README.md](../protocol/README.zh-CN.md)、[device-profile-v3.md](device-profile-v3.zh-CN.md)、[protocol/ACCEPTANCE.md](../protocol/ACCEPTANCE.zh-CN.md)。

---

## 1. iOS（Swift / Objective-C）

iOS 采用**显式兼容层**：SDK 导出与 CoreBluetooth 同名的 Swift 类型（`CBCentralManager`、`CBPeripheral` 等）与 Objective-C 的 `BLE2WiFi*` 类，宿主在 Debug 通过编译条件 / 兼容头切换 import。**仅添加 Pod 不会自动接管任意 CoreBluetooth 调用。**

### 1.1 接入方式

```ruby
# Podfile（仅 Debug 链接；路径按宿主 Podfile 位置调整）
pod 'BLE2WiFi', :path => '../ble2wifi/ios/sdk', :configurations => ['Debug']
```

```swift
// Swift：SWIFT_ACTIVE_COMPILATION_CONDITIONS 增加 BLE2WIFI
#if BLE2WIFI
import BLE2WiFi
#else
import CoreBluetooth
#endif

// 创建 CBCentralManager 之前（主线程/任意线程均可，configure 是线程安全的）
try BLE2WiFiConfiguration.configure(url: url, bearerToken: token, allowInsecure: true)
```

```objc
// Objective-C：GCC_PREPROCESSOR_DEFINITIONS 增加 BLE2WIFI=1
// 在需要切换的 .m 文件导入兼容头（Demo 的 BLEMode.h）
#import "BLEMode.h"   // 把 CBCentralManager/CBPeripheral/CBService/CBCharacteristic 与 delegate 宏映射到 BLE2WiFi* 类

NSError *error = nil;
BOOL ok = [BLE2WiFiBridge configureWithEndpoint:endpoint bearerToken:token allowInsecure:YES error:&error];
```

必做项：

1. 仅在 Debug 配置添加 Pod（`:configurations => ['Debug']`）；Release 使用系统 CoreBluetooth。
2. Swift 用 `#if BLE2WIFI` 条件导入；ObjC 定义 `BLE2WIFI=1` 并导入兼容头。
3. 创建 `CBCentralManager` 前调用 `BLE2WiFiConfiguration.configure(...)` / `+[BLE2WiFiBridge configureWith...]`。
4. 真机局域网：宿主 `Info.plist` 必须含 `NSLocalNetworkUsageDescription`（iOS 14+，CocoaPods 不会自动添加）；`ws://` 需 `allowInsecure: true`。ATS 不是该 WS 链路的阻塞项（详见 [ios/README.md](../ios/README.zh-CN.md)）。
5. 只切换显式导入兼容模块/兼容头的源文件；`CoreBluetooth.*` 限定名、未导入兼容头的 ObjC 文件、预编译 SDK 不会被接管。

> Demo 的 `BLEMode.h` 映射了 `CBCentralManager/CBCentralManagerDelegate/CBPeripheral/CBPeripheralDelegate/CBService/CBCharacteristic/CBDescriptor`；ObjC 宿主可按同样方式在自己的兼容头中为 `CBDescriptor` 加 `#define CBDescriptor BLE2WiFiDescriptor`。

### 1.2 支持的 API

**CBCentralManager / CBCentralManagerDelegate**

| API | 状态 | 说明 |
| --- | --- | --- |
| `init(delegate:queue:)`、`init(delegate:queue:options:)` | supported | init 后异步打开 WS；`options` 只识别 `BLE2WiFiReconnect`（Bool，WS 断线指数退避重连 0.5s→8s） |
| `scanForPeripherals(withServices:options:)` | supported | 映射 `scan.start`；`serviceUUIDs` 过滤；`options` 只识别 `CBCentralManagerScanOptionAllowDuplicatesKey` |
| `stopScan()` | supported | 映射 `scan.stop` |
| `connect(_:options:)` | supported | 映射 `connect`；`options` 未读取 |
| `cancelPeripheralConnection(_:)` | supported | 映射 `disconnect` |
| `retrievePeripherals(withIdentifiers:)` | supported | 只返回已缓存（扫描/连接过）的 peripheral，未知 identifier 返回 `[]` |
| `retrieveConnectedPeripherals(withServices:)` | supported | 只返回当前已连接 link，可按服务 UUID 过滤 |
| `synchronizeCallbacks(_:)` | **localOnly** | 只在中央队列执行 block，无 WS 交互 |
| `state` / `isScanning` / `delegate` | supported | `state` 由 WS 状态驱动：未配置或 socket 关闭 → `.poweredOff`，WS 打开 → `.poweredOn`；不会出现 `.unsupported/.unauthorized/.resetting` |
| `centralManagerDidUpdateState(_:)` | supported | required 回调 |
| `centralManager(_:didDiscoverPeripheral:advertisementData:rssi:)` | supported | `scan.result` → 回调；`advertisementData` 见常量 |
| `centralManager(_:didConnectPeripheral:)` | supported | connect 成功 |
| `centralManager(_:didFailToConnectPeripheral:error:)` | supported | 连接中失败 |
| `centralManager(_:didDisconnectPeripheral:error:)` | supported | 主动 cancel / 远端 `disconnected` / socket 关闭 |

**CBPeripheral / CBPeripheralDelegate**

| API | 状态 | 说明 |
| --- | --- | --- |
| `discoverServices(_:)` | supported | 映射 `discover`；可按 service UUID 过滤 |
| `discoverCharacteristics(_:for:)` | supported | 本地从 discover 结果生成；按 UUID 过滤 |
| `discoverDescriptors(for:)` | supported | 本地生成 `CBDescriptor`；CCCD `0x2902` 自动合成，自定义 descriptor 来自 discover |
| `readValue(for: CBCharacteristic)` | supported | 映射 `read`；结果写入 `characteristic.value` 后回调 `didUpdateValueFor` |
| `readValue(for: CBDescriptor)` | supported | 映射 `descriptor.read` |
| `writeValue(_:for:type:)` | supported | 映射 `write`；`.withResponse` 完成后回调 `didWriteValueFor`；已知 `mtu` 时自动 `offset/final` 分片 |
| `writeValue(_:for descriptor:)` | supported | 映射 `descriptor.write` |
| `setNotifyValue(_:for:)` | supported | 映射 `subscribe`；回调 `didUpdateNotificationStateFor` |
| `maximumWriteValueLength(for:)` | supported | 返回 connect 的 `maxWriteLength`（默认 512）；两种 write type 返回同一值 |
| `pair()` / `pair(completion:)` | supported | BLE2WiFi 扩展：发送 `pair`，经 `didCompletePairing` / completion 回调；失败带 `gattStatus 0x05` |
| `isPaired` / `maximumWriteLength` / `mtu` / `bridgeAddress` | supported | BLE2WiFi 扩展属性；`mtu` 来自 connect 结果，`bridgeAddress` 来自 `scan.result.address` |
| `identifier` / `name` / `state` / `services` / `delegate` | supported | 常规属性；`identifier` 由 `scan.result.deviceId` 映射 |
| `readRSSI()` | **localOnly** | 用最近 `scan.result` 的 RSSI（无则 `-60`）本地回调 `didReadRSSI`；无 WS 请求 |
| `discoverIncludedServices(_:for:)` | **localOnly** | 本地把 `includedServices` 设为 `[]` 并回调；WS 无 included services 数据源 |
| `canSendWriteWithoutResponse` | **localOnly** | 仅等于 `state == .connected`；无流控，也不会触发 `peripheralIsReady` |
| `didDiscoverServices` / `didDiscoverCharacteristicsFor` / `didDiscoverDescriptorsFor` | supported | 发现回调 |
| `didUpdateValueFor`（特征 / 描述符）` | supported | 读值 / 通知 / 描述符读 |
| `didWriteValueFor`（特征 / 描述符）` | supported | withResponse 写完成（分片仅最终一次） |
| `didUpdateNotificationStateFor` | supported | setNotifyValue 回调 |
| `didCompletePairing` | supported | BLE2WiFi 扩展回调 |
| `didReadRSSI`、`didDiscoverIncludedServicesFor` | **localOnly** | 仅由本地 `readRSSI()` / `discoverIncludedServices` 触发 |
| `didModifyServices` | **unsupported** | 协议有声明但 SDK 从不调用（无 WS 事件源） |
| `peripheralIsReady(toSendWriteWithoutResponse:)` | **unsupported** | `CBPeripheralDelegate` 未声明该回调 |
| `didOpenL2CAPChannel` / `openL2CAPChannel` | **unsupported** | 未实现 L2CAP |
| `didUpdateANCSAuthorizationFor` | **unsupported** | 未声明，不处理 ANCS 授权 |

**CBService / CBCharacteristic / CBDescriptor**

- `CBService`：`uuid`、`peripheral`、`characteristics` 可用；`isPrimary` 恒 `true`、`includedServices` 在 discover 前为 `nil` 之后恒 `[]`（**localOnly**）。
- `CBCharacteristic`：`uuid`、`properties`、`service`、`value`、`isNotifying`、`descriptors` 可用（`descriptors` 在 `discoverDescriptors(for:)` 前为 `nil`，与 CoreBluetooth 的惰性语义一致）。
- `CBDescriptor`：`uuid`、`characteristic`、`value` 可用，经 `readValue(for:)` / `writeValue(_:for:)` 读写。

**常量与配置类型**

| 常量 / 类型 | 说明 |
| --- | --- |
| `CBAdvertisementDataLocalNameKey` | `scan.result.name` |
| `CBAdvertisementDataServiceUUIDsKey` | `scan.result.serviceUuids` |
| `CBAdvertisementDataIsConnectable` | 恒 `true` |
| `CBAdvertisementDataManufacturerDataKey` | `scan.result.manufacturerData`（完整 raw `Data`） |
| `CBAdvertisementDataServiceDataKey` | `scan.result.serviceData` → `[CBUUID: Data]` |
| `CBAdvertisementDataTxPowerLevelKey` | `scan.result.txPower` → `NSNumber` |
| `CBCentralManagerScanOptionAllowDuplicatesKey` | 唯一被识别的 scan option |
| `CBManagerState` / `CBPeripheralState` / `CBCharacteristicProperties` / `CBCharacteristicWriteType` / `CBAdvertisementData` / `CBUUID` | CoreBluetooth 的 typealias；ObjC 常量（`CBManagerStatePoweredOn`、`CBCharacteristicPropertyNotify`、`CBCharacteristicWriteWithoutResponse` 等）直接来自 CoreBluetooth |
| `BLE2WiFiConfiguration` | `configure(url:bearerToken:allowInsecure:)`、`configure(endpoint:bearerToken:allowInsecure:)`、`endpoint`、`configurationRequiredNotification` |
| `ObjectiveCBridge`（ObjC `BLE2WiFiBridge`） | `configureWithURL:bearerToken:allowInsecure:error:`、`configureWithEndpoint:bearerToken:allowInsecure:error:` |
| `BLE2WiFiError` | `message`、`errorDescription`、`gattStatus`（失败 result 的可选 `1...255` 状态） |
| `BLE2WiFiReconnect` | 自定义 init option key，Boolean |

### 1.3 iOS 缺口清单

**明确不支持 / 不会生效（unsupported）**

| 项 | 原因 / 建议 |
| --- | --- |
| `CBPeripheralManager`、`CBPeripheralManagerDelegate`、`CBATTRequest`、`CBMutableService`、`CBMutableCharacteristic`、`CBPeripheralManagerAuthorizationStatus` | SDK 只实现 Central 角色；这些类型未定义，引用会落回系统 CoreBluetooth（若同时 import）或编译失败。外设/广播请用真实蓝牙。 |
| `CBCentralManagerOptionRestoreIdentifierKey`、`willRestoreState` | 未实现状态恢复；init option 被忽略。 |
| `CBCentralManagerOptionShowPowerAlertKey` | init options 只读取 `BLE2WiFiReconnect`，其余忽略。 |
| `CBCentralManagerScanOptionSolicitedServiceUUIDsKey` | scan options 只读取 `AllowDuplicates`；改用 `serviceUUIDs` 参数过滤。 |
| `CBConnectPeripheralOptionEnableAutoReconnect`、`CBConnectPeripheralOptionNotifyOnConnectionKey` 等 `CBConnectPeripheralOption*` | `connect(options:)` 未读取 options；自动重连只用 init 的 `BLE2WiFiReconnect`。 |
| `CBPeripheral.openL2CAPChannel` / `didOpenL2CAPChannel` | 未实现 L2CAP 通道 API 与回调。 |
| `peripheralIsReady(toSendWriteWithoutResponse:)` | delegate 未声明；`canSendWriteWithoutResponse` 仅等于 connected，无流控事件。 |
| `peripheral(_:didModifyServices:)` | 协议里有声明（可选），但 SDK 从不调用。 |
| `centralManager(_:didUpdateANCSAuthorizationFor:)` | 协议未声明，SDK 不处理 ANCS。 |
| `CoreBluetooth.<Type>` 显式模块限定（如 `CoreBluetooth.CBCentralManager`） | 不会切换，仍走系统 CoreBluetooth；请用 `#if BLE2WIFI` 选择 import 并直接写类型名。 |
| 后台扫描 / `UIBackgroundModes=bluetooth-central` / 状态恢复 | SDK 不提供后台 BLE；仅适合前台 Debug 联调。 |

**部分支持 / 语义近似（需要知道的边界）**

- 写入分片：**只有已知 `mtu`**（来自 connect 结果的 `mtu`）且超过 `min(mtu-3, maximumWriteLength)` 时自动 `offset/final` 分片；`mtu == nil` 时保持单次 `write`。`withResponse` 仅最终块回调一次。
- iOS **没有公开的 MTU 请求 API**；`mtu` 只来自 connect 结果，不能主动协商。
- `maximumWriteValueLength(for:)` 两种 write type 返回同一值。
- `state` 是 WS 连接状态，不是真实射频状态。
- `readRSSI`、`discoverIncludedServices`、`synchronizeCallbacks`、`canSendWriteWithoutResponse`、`isPrimary`、`includedServices` 是 localOnly（见上表）。
- `pair` 是 mock 配对门禁（首次 GATT 操作遇 `Link is not paired` / `gattStatus 0x05` 会自动 `pair` 后重试一次）；无 SMP、链路加密、系统配对弹窗。
- `retrievePeripherals` 只覆盖已缓存 peripheral；`retrieveConnectedPeripherals` 只覆盖已连接 link。
- 读取/写入前需已 `discover` 到对应 characteristic/descriptor；对象归属校验不通过会本地报错。
- WS 断线后若未启用 `BLE2WiFiReconnect`，需要重新创建 `CBCentralManager`；`configure` 新地址后也建议重新创建。
- 回调在传入 queue（默认 main）执行；`synchronizeCallbacks` 只做队列同步。

### 1.4 iOS 备注

- 仅 Central / GATT Client；不模拟真实射频、SMP 配对/加密、系统配对弹窗、后台扫描、状态恢复、HID/ANCS 系统服务。
- `CBUUID`、`CBManagerState` 等仍是 CoreBluetooth typealias；`CBUUID(string:)` 等由 CoreBluetooth 提供。
- `CBPeripheralDelegate` 的 `didReadRSSI` / `didDiscoverIncludedServicesFor` 属于 localOnly（无 WS 事件源）。
- `didModifyServices` 仅声明不调用；`peripheralIsReady`、`didUpdateANCSAuthorizationFor`、L2CAP、`CBPeripheralManager` 未实现。
- `init(options:)` 只识别 `BLE2WiFiReconnect`；`scan options` 只识别 `AllowDuplicates`；`connect options` 忽略。
- `configure` 线程安全（内部 NSLock）；建议在创建 manager 前调用。`endpoint` 可读回当前配置。

---

## 2. Android（Java / Kotlin + Gradle Hook）

Android 采用**Gradle 字节码 Hook**：只在 Debug 构建对 `ble2wifi.packages` 前缀内的项目源码做类型/调用重映射，把 `android.bluetooth.*` 类型替换为 `dev.ble2wifi.BridgeBle` 内嵌类。

### 2.1 接入方式

```gradle
// App 模块 build.gradle
plugins {
    id 'com.android.application'
    id 'dev.ble2wifi.hook' version '0.1.1'
}
dependencies { debugImplementation 'dev.ble2wifi:runtime:0.1.1' }
```

```properties
# gradle.properties：覆盖使用 BLE 类型与回调的源码包（逗号分隔）
ble2wifi.packages=com.example.app.ble
```

```java
// Debug 启动代码、主线程、开始扫描之前
BridgeBle.configure("ws://127.0.0.1:8765/ble", null, true);
BluetoothManager manager = getSystemService(BluetoothManager.class); // 必须是 Class 重载
```

必做项：

1. `settings.gradle` 的 `pluginManagement.repositories` / `dependencyResolutionManagement.repositories` 加入 SDK Maven 仓库（参见 [android/demo/settings.gradle](../android/demo/settings.gradle)）。
2. App 模块应用 `dev.ble2wifi.hook` 插件并 `debugImplementation 'dev.ble2wifi:runtime:0.1.1'`。
3. `gradle.properties` 设置 `ble2wifi.packages=<包前缀>`（逗号分隔）；空值不插桩。
4. Debug 启动代码在主线程调用 `BridgeBle.configure(url, bearerToken, allowInsecure)`。
5. `ws://` 明文需 Debug manifest 的 `android:usesCleartextTraffic="true"` 或 network security config（`BridgeBle.configure` 会检测并抛出说明）；`wss://` 不需要。
6. targetSdk ≥ 37（Android 17）访问局域网前需请求 `ACCESS_LOCAL_NETWORK` 运行时权限（Runtime 合并清单已声明）。
7. Release 不链接 runtime、不插桩。

### 2.2 支持的 API

Hook 重映射的类型（`BleVisitor.TYPES`）：

| 原类型 | 映射到 |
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

另外 Hook 改写 `Context.getSystemService(Class)` 与 `Context.registerReceiver` / `unregisterReceiver`（见 2.4）。

`BluetoothGattService` / `BluetoothGattCharacteristic` / `BluetoothGattDescriptor` / `BluetoothProfile` / `BluetoothStatusCodes` / `ScanFilter` / `ScanSettings` / `ParcelUuid` 仍是系统类：BridgeBle 在 discover 时构造并填充它们，`getUuid()` / `getProperties()` / `getValue()` / `setValue()` 等正常可用。

**BridgeBle / Manager / Adapter / Device**

| API | 状态 | 说明 |
| --- | --- | --- |
| `BridgeBle.configure(Context, url, token, allowInsecure)` / `configure(url, token, allowInsecure)` | supported | 主线程调用；校验 `wss://` 或 `ws:// + allowInsecure`；会关闭旧 socket 并新建 Session |
| `BridgeBle.getSystemService(Context, Class)` | supported | Hook 把 `Context.getSystemService(Class)` 改写到这里 |
| `BridgeBle.registerReceiver` / `unregisterReceiver` | supported | Hook 改写 Context 对应方法，用于 bond/UUID 广播代理 |
| `BluetoothManager.getAdapter()` | supported | 返回 mock Adapter |
| `getConnectionState(device, profile)` | supported | 仅 GATT profile；按已连接 link 返回 CONNECTED / DISCONNECTED |
| `getConnectedDevices(profile)` / `getDevicesMatchingConnectionStates(profile, states)` | supported | 仅 GATT profile / 仅匹配 STATE_CONNECTED |
| `BluetoothAdapter.getDefaultAdapter()` | supported | 返回 mock Adapter（静态调用也被重映射） |
| `isEnabled()` / `getState()` | supported | enabled = 已 configure 且 socket 未关闭；STATE_ON / STATE_OFF |
| `getBluetoothLeScanner()` | supported | enabled 时返回 Scanner，否则 `null` |
| `getRemoteDevice(String)` / `getRemoteDevice(byte[])` / `getRemoteLeDevice(String, int)` | supported | 按地址构造/缓存 Device，校验 MAC 格式 |
| `getBondedDevices()` | supported | 返回 mock bond 为 BONDED 的设备 |
| `checkBluetoothAddress(String)` | supported | 标准 MAC 校验 |
| `BluetoothDevice.getAddress()` / `getName()` | supported | 来自 `scan.result` / 构造参数 |
| `getUuids()` / `fetchUuidsWithSdp()` | supported | `getUuids` 为上次 discover 缓存（discover 前 `null`）；`fetchUuidsWithSdp` 在连接时广播 `ACTION_UUID` |
| `createBond()` / `createBond(int)` | supported | mock bond：BONDING 广播 → pair 成功 → BONDED；失败 → NONE |
| `getBondState()` | supported | mock bond 状态 |
| `connectGatt(Context, boolean, GattCallback[, transport[, phy[, Handler]]])` | supported | 4 个重载均映射 connect；只接受 `TRANSPORT_LE` / `TRANSPORT_AUTO`，其它 transport 失败 |

**Scanner / ScanCallback / ScanResult / ScanRecord**

| API | 状态 | 说明 |
| --- | --- | --- |
| `startScan(ScanCallback)` | supported | 全量扫描，映射 `scan.start` |
| `startScan(List<ScanFilter>, ScanSettings, ScanCallback)` | supported | 支持 `deviceAddress` / `deviceName` / `serviceUuid(+mask)` 过滤；不支持的 settings/filter 触发 `onScanFailed(FEATURE_UNSUPPORTED)` |
| `stopScan(ScanCallback)` | supported | 映射 `scan.stop`（仅停止匹配的 callback） |
| `onScanResult(int, ScanResult)` / `onScanFailed(int)` | supported | 扫描回调 / 失败回调（1/3/4） |
| `ScanResult.getDevice()` / `getRssi()` / `getScanRecord()` / `getTimestampNanos()` | supported | scan.result 字段 |
| `isConnectable()` / `isLegacy()` / `getDataStatus()` / `getPrimaryPhy()` / `getSecondaryPhy()` / `getAdvertisingSid()` / `getTxPower()` / `getPeriodicAdvertisingInterval()` | supported | 常量 / 扫描值；`getTxPower` 缺失为 `TX_POWER_NOT_PRESENT` |
| `ScanRecord.getDeviceName()` / `getServiceUuids()` / `getManufacturerSpecificData(...)` / `getServiceData(...)` / `getTxPowerLevel()` | supported | 广播字段；`manufacturerData` 前 2 字节按 little-endian company id 拆分（<2 字节不放入 SparseArray） |
| `ScanRecord.getAppearance()` / `getRawManufacturerData()` | supported | **Mock 自有扩展**（android.jar 无此方法；普通源码需按扩展调用或反射）；缺失 `appearance` 为 `-1`，raw 缺失为 `null` |
| `ScanRecord.getBytes()` / `getAdvertisingDataMap()` / `getAdvertiseFlags()` / `getServiceSolicitationUuids()` / `toString()` | supported | 由 `scan.result` 结构化字段合成完整 AD 字节（含可选 `advertiseFlags`、`serviceSolicitationUuids`；默认 flags `0x06`），getter 与 AD map 从同一份字节读取；支持自定义 WS fixture 或 Profile 扩展字段；服务端不保存原始空口广播 |
| `ScanResult` `Parcelable` / `equals` / `hashCode` / `DATA_TYPE_*` / `ScanCallback.SCAN_FAILED_*` 常量 | supported | Mock 自洽的 Parcelable 往返；常量与 android-35 对齐，`scripts/android-api-diff.mjs` 审计 |

**BluetoothGatt / BluetoothGattCallback**

| API | 状态 | 说明 |
| --- | --- | --- |
| `discoverServices()` | supported | 映射 `discover`；解析 services/characteristics/descriptors 并回调 `onServicesDiscovered` |
| `getServices()` / `getService(UUID)` | supported | 返回已发现服务（discover 前为空） |
| `readCharacteristic(c)` | supported | 映射 `read`；成功写入 `characteristic.value` 并回调 4 参 `onCharacteristicRead` |
| `writeCharacteristic(c)` / `writeCharacteristic(c, byte[], int)` | supported | 映射 `write`；`writeLimit` 内可发；已知 mtu 时自动 `offset/final` 分片；FIFO 串行 |
| `setCharacteristicNotification(c, boolean)` | supported | **仅本地通知注册**（不发送 `subscribe`、不写 CCCD）；仅 notify/indicate 特征接受 |
| `writeDescriptor(d)` / `writeDescriptor(d, byte[])` | supported | CCCD 写入驱动 `subscribe`（ENABLE_NOTIFICATION / ENABLE_INDICATION / DISABLE；重复相同值幂等，不重复触发服务端 hooks/rules，仍回调 `onDescriptorWrite`）；自定义 descriptor → `descriptor.write`；通知交付需本地注册开启且 CCCD 已订阅 |
| `readDescriptor(d)` | supported | CCCD 本地回 `cccdValue`；自定义 descriptor → `descriptor.read`；回调 4 参 `onDescriptorRead` |
| `requestMtu(int)` | supported | 映射 `mtu.request`（23..517）；更新该 link 分片阈值并回调 `onMtuChanged`；**不是真实 ATT MTU 交换** |
| `connect()` | supported | 同一 mock Gatt 重新连接（断开后可复用） |
| `disconnect()` / `close()` | supported | `disconnect` 会回调 `onConnectionStateChange(DISCONNECTED)`；`close` 不回调 |
| `getConnectionState(device)` / `getConnectedDevices()` / `getDevicesMatchingConnectionStates(int[])` | supported | 按该 Gatt 连接状态返回 |
| `onConnectionStateChange` / `onServicesDiscovered` | supported | 连接 / 发现回调 |
| `onCharacteristicRead`（3 参 / 4 参）` | supported | SDK 调用 4 参（`byte[] value, int status`）；3 参默认委托 |
| `onCharacteristicWrite` | supported | 写完成/失败（分片只回调一次） |
| `onCharacteristicChanged`（2 参 / 3 参）` | supported | SDK 调用 3 参（`byte[] value`）；2 参默认委托 |
| `onDescriptorRead`（3 参 / 4 参）` / `onDescriptorWrite` | supported | 3 参默认委托到 4 参 |
| `onMtuChanged` | supported | requestMtu 回调 |
| `requestConnectionPriority` / `readRemoteRssi` / `beginReliableWrite` / `executeReliableWrite` / `abortReliableWrite` / `readPhy` / `setPreferredPhy` | **localOnly** | 见 2.3 |
| `onConnectionPriorityChanged` / `onReadRemoteRssi` / `onReliableWriteCompleted` / `onPhyUpdate` / `onPhyRead` / `onServiceChanged` | **localOnly** | 见 2.3 |

**主要常量**

- `BluetoothGatt.GATT_SUCCESS` (0)、`GATT_FAILURE` (257) 及 `GATT_READ_NOT_PERMITTED` 2 / `GATT_WRITE_NOT_PERMITTED` 3 / `GATT_INSUFFICIENT_AUTHENTICATION` 5 / `GATT_REQUEST_NOT_SUPPORTED` 6 / `GATT_INVALID_OFFSET` 7 / `GATT_INSUFFICIENT_AUTHORIZATION` 8 / `GATT_INVALID_ATTRIBUTE_LENGTH` 13 / `GATT_INSUFFICIENT_ENCRYPTION` 15 / `GATT_CONNECTION_CONGESTED` 143 / `GATT_CONNECTION_TIMEOUT` 147。
- `BluetoothGatt.CONNECTION_PRIORITY_BALANCED` / `HIGH` / `LOW_POWER` / `DCK`；`BluetoothGattCharacteristic.WRITE_TYPE_DEFAULT` / `WRITE_TYPE_NO_RESPONSE`；`BluetoothGattDescriptor.ENABLE_NOTIFICATION_VALUE` / `ENABLE_INDICATION_VALUE` / `DISABLE_NOTIFICATION_VALUE`。
- `BluetoothDevice.BOND_NONE` / `BOND_BONDING` / `BOND_BONDED`、`TRANSPORT_AUTO` / `TRANSPORT_LE` / `TRANSPORT_BREDR`、`PHY_LE_1M` / `2M` / `CODED`；`BluetoothAdapter.STATE_ON` / `OFF` / `TURNING_ON` / `TURNING_OFF`；`BluetoothProfile.STATE_CONNECTED` / `STATE_DISCONNECTED` / `GATT`。
- `ScanCallback.SCAN_FAILED_ALREADY_STARTED` 1 / `INTERNAL_ERROR` 3 / `FEATURE_UNSUPPORTED` 4；`ScanSettings.CALLBACK_TYPE_ALL_MATCHES`；`ScanResult.DATA_COMPLETE` / `TX_POWER_NOT_PRESENT` / `PHY_UNUSED` / `SID_NOT_PRESENT`；`BluetoothStatusCodes.SUCCESS` / `ERROR_UNKNOWN`。
- `ScanFilter.Builder.setDeviceName` / `setDeviceAddress` / `setServiceUuid(+mask)` 受支持。

### 2.3 Android 缺口清单

**明确不支持 / 不会生效（unsupported）**

| 项 | 原因 / 建议 |
| --- | --- |
| `BluetoothLeAdvertiser`、`startAdvertising` / `stopAdvertising`、`getBluetoothLeAdvertiser` | 未实现 BLE 外设广播；`getBluetoothLeAdvertiser()` 恒 `null`。仅 Central 可用。 |
| `BluetoothGattServer`、`openGattServer` | 未实现 GATT Server 角色。 |
| `BluetoothAdapter.startLeScan` / `stopLeScan` / `LeScanCallback` | 旧版 LE 扫描 API 未映射（Hook TYPES 无 `LeScanCallback`，Adapter 无 `startLeScan` 方法）；改用 `BluetoothLeScanner.startScan(...)`。 |
| `BluetoothAdapter.startDiscovery` | 经典 discovery 未模拟（恒 `false`）。`cancelDiscovery` / `isDiscovering` 是 localOnly。 |
| PendingIntent 版 `startScan` / `stopScan` | `startScan(..., PendingIntent)` 返回 `ERROR_UNKNOWN`；`stopScan(PendingIntent)` 空实现。改用 `ScanCallback` 版。 |
| `ScanSettings.Builder.setReportDelay(long)` | reportDelay ≠ 0 会 `onScanFailed(SCAN_FAILED_FEATURE_UNSUPPORTED)`。 |
| `ScanFilter.Builder.setManufacturerData` / `setServiceData` / `setServiceSolicitationUuid` | 会 `onScanFailed(SCAN_FAILED_FEATURE_UNSUPPORTED)`；仅 `deviceAddress` / `deviceName` / `serviceUuid(+mask)`。 |
| `getSystemService(Context.BLUETOOTH_SERVICE)` / `getSystemService("bluetooth")` | **Hook 只改写 `getSystemService(Class)` 重载**；字符串/常量重载返回系统真实 `BluetoothManager`，不会走 mock。改用 `getSystemService(BluetoothManager.class)`。 |
| `ContextCompat.getSystemService` / `ContextCompat.registerReceiver` / `unregisterReceiver` | androidx.core 辅助方法在预编译依赖内，Hook 不改写；直接调用 Context 方法。 |
| 反射访问 `android.bluetooth.*`（`Class.forName` / `getDeclaredMethod` 等） | Hook 是字节码静态改写，反射 / 预编译依赖不会重映射。 |
| `onBatchScanResults(List<ScanResult>)` | 批处理扫描未实现，不会调用；结果总是逐条 `onScanResult`。 |
| `onCharacteristicChanged` 4 参状态重载（`…, byte[] value, int status`） | 该重载只声明不调用；SDK 只调用 3 参 `onCharacteristicChanged(gatt, characteristic, byte[] value)`。覆盖 3 参（旧 2 参默认委托）。 |
| `BluetoothDevice.createRfcommSocketToServiceRecord` 等经典蓝牙 Socket / `listenUsingRfcomm…` | 未映射；仅 GATT 模拟。 |

**仅本地 / 无 WS 事件源（localOnly）**

| 项 | 说明 |
| --- | --- |
| `BluetoothGatt.requestConnectionPriority(int)` | 本地记录并异步回调 `onConnectionPriorityChanged`；无 WS 请求，对链路无影响。 |
| `BluetoothGatt.readRemoteRssi()` | 用最近 `scan.result` 的 RSSI 本地回调 `onReadRemoteRssi`；无 WS 请求（未知时 `-127`）。 |
| `beginReliableWrite` / `executeReliableWrite` / `abortReliableWrite` | 只置/清本地标志；`execute` 本地回调 `onReliableWriteCompleted(SUCCESS)`；无 WS，无真实可靠写。 |
| `readPhy()` / `setPreferredPhy(int, int, int)` | 本地记录并回调 `onPhyRead` / `onPhyUpdate`；初始 txPhy/rxPhy 来自 `connectGatt` 的 phy 参数。 |
| `onConnectionPriorityChanged` / `onReadRemoteRssi` / `onReliableWriteCompleted` / `onPhyUpdate` / `onPhyRead` | 只由对应本地方法触发，无 WS 事件源。 |
| `onServiceChanged` | 声明但 mock 没有自然事件源，SDK 不会主动调用（只能被直接手动调用）。 |
| `flushPendingScanResults` | 空实现；结果总是立即逐条 `onScanResult`。 |
| `BluetoothAdapter.enable()` / `disable()` | no-op；可用状态由 `configure` / socket 决定。 |
| `isLe2MPhySupported` 等能力查询、`getLeMaximumAdvertisingDataLength`、`getMaxConnectedAudioDevices`、`getScanMode`、`getProfileConnectionState` | 本地常量/固定值（Le2M=true，其余 false；31；1；SCAN_MODE_CONNECTABLE；STATE_DISCONNECTED）。 |
| `setPin(byte[])` / `setPairingConfirmation(boolean)` | mock 配对输入：任意非空 PIN 接受、确认恒 `true`；无系统弹窗。 |
| `getAlias` / `setAlias`、`getBluetoothClass`（恒 `null`）、`getType` / `getAddressType`、`BluetoothAdapter.getAddress()` / `getName()` | 本地 alias / 固定值（LE、PUBLIC、02:00:00:00:00:00、BLE2WiFi Mock）。 |
| `cancelDiscovery` / `isDiscovering` | `cancelDiscovery` 恒 `true`（no-op）；`isDiscovering` 恒 `false`。 |
| `ScanSettings.Builder.setScanMode` / `setNumOfMatches` / `setMatchMode` / `setLegacy` / `setPhy` | 这些 settings 字段被忽略（只检查 callbackType 与 reportDelay）。 |

**部分支持 / 语义近似**

- `requestMtu` 映射 `mtu.request` 并更新该 link 分片阈值；**不做真实 ATT MTU 交换**。
- `connectGatt` 仅 `TRANSPORT_LE` / `TRANSPORT_AUTO`；其它 transport 失败。
- 分片写：`chunkLimit = min(mtu-3, writeLimit)`；总写上限来自 connect 的 `maxWriteLength`（缺省 512，最高 8192）；不是真实 GATT prepare/execute。
- `createBond` 是 mock bond（BONDING → BONDED/NONE 广播）；无 SMP / 系统配对弹窗 / 真实系统 bond 广播。Android 14+ 标准 protected broadcast 被拒时改发 `dev.ble2wifi.action.BOND_STATE_CHANGED` 代理 action，只有被 Hook 的 `registerReceiver` 会翻译回标准 action/extras。
- 首次 GATT 操作遇 `Link is not paired`（或 `gattStatus 0x05`）会自动 `pair` 后重试一次。
- 扫描过滤只支持 `deviceAddress` / `deviceName` / `serviceUuid(+mask)`；`serviceUuid` 过滤在服务端做，mask 在本地匹配。
- `getUuids()` 在 discover 前为 `null`；`fetchUuidsWithSdp()` 只在连接时有效。
- `BluetoothDevice.getType()` 恒 `DEVICE_TYPE_LE`，`getAddressType()` 恒 `ADDRESS_TYPE_PUBLIC`。

### 2.4 Hook 限制（重要）

- **仅 debug buildType**：`BleHookPlugin` 用 `components.selector().withBuildType("debug")` 注册，Release 不插桩。
- **仅 `ble2wifi.packages` 前缀**：`isInstrumentable` 要求类名以 `prefix + "."` 开头且不以 `dev.ble2wifi.BridgeBle` 开头；空值直接不插桩。前缀必须符合 `[a-zA-Z_$][\w$]*(\.[a-zA-Z_$][\w$]*)+`，否则插件报错。
- **仅 PROJECT scope**：只改写 App 自己的项目源码类（`InstrumentationScope.PROJECT`）；依赖库 / AAR / 预编译 SDK / 注解处理器生成的代码不插桩。
- **只改写 9 个类型 + 3 组 Context 方法**（见 2.2）。其它 `android.bluetooth.*` 类型（`BluetoothGattService`、`BluetoothLeAdvertiser`、`BluetoothGattServer` 等）仍是系统类；其中 `BluetoothGattService/Characteristic/Descriptor` 作为值对象正常工作。
- **`getSystemService` 只改写 `(Ljava/lang/Class;)Ljava/lang/Object;` 重载**。字符串 `getSystemService("bluetooth")`、`getSystemService(Context.BLUETOOTH_SERVICE)` 不会被改写（自检会标 unsupported）。
- **`registerReceiver` / `unregisterReceiver` 只改写 4 个 `BroadcastReceiver` 重载 + `unregisterReceiver(BroadcastReceiver)`**，且要求调用 owner 为 `android.content.Context` 或其父类链含 `android.content.Context`（`ClassContext` 可解析）——通过 `isContext()` 判定。`ContextCompat.registerReceiver`、manifest receiver、其它 helper 不在代理范围。
- **反射 / 动态调用不会改写**：`Class.forName("android.bluetooth.BluetoothAdapter")`、`getDeclaredMethod`、动态代理、JNI 等仍指向系统类。自检只能识别 `Class.forName("android.bluetooth…")` 这类字面量。
- **字符串常量池 / 常量字段的类型签名**：ClassRemapper 会重映射类型描述符，但字符串里的类名（如 `"android.bluetooth.BluetoothGatt"`）不受影响。
- `ble2wifi.packages` 必须覆盖**调用 BLE 类型的类与回调类**（匿名内部类 / lambda 的合成类也在包内）。
- `BridgeBle.configure` 必须在主线程、在扫描前调用；未 configure 时 `BluetoothAdapter.isEnabled()` 为 false、`getBluetoothLeScanner()` 返回 `null`、`startScan` 触发 `onScanFailed(INTERNAL_ERROR)`。
- 一个 session 同时只允许一个 scan；再次 `startScan` 会 `onScanFailed(SCAN_FAILED_ALREADY_STARTED)`。
- WS 断线后需重新 `configure` 再扫描/连接；`configure` 会关闭旧 socket 并新建 Session。
- Android 14+（API 34）App 不能发 protected broadcast：Hook 的 `registerReceiver` 代理只对**被 Hook 的 registerReceiver 调用**有效；manifest 声明 / 其它接收器收不到 mock 的 bond 广播。

### 2.5 Android 备注

- `BluetoothGattService` / `BluetoothGattCharacteristic` / `BluetoothGattDescriptor` 等由 BridgeBle 构造，`getUuid` / `getProperties` / `getValue` / `setValue` / `getDescriptor` 等系统方法正常。
- `getServices()` 返回 `ArrayList` 拷贝；discover 前为空。
- `onServiceChanged` 无自然事件源；`onCharacteristicChanged` 4 参状态重载不会被调用；localOnly 列表见 2.3。
- **请求超时与断线**：单个 WS 请求 8s 超时只失败当前请求（GATT 回调失败状态、scan 映射 `SCAN_FAILED_INTERNAL_ERROR`），不关闭 WebSocket 或会话；迟到 result 被忽略；畸形 JSON/非 v1/二进制帧仍关闭会话。`requestTimeoutFailsOnlyTheGattOperationAndKeepsLinkAndSessionAlive` 由 Robolectric 测试覆盖。
- **android-35 公共 API 表面审计**：`scripts/android-api-diff.mjs` 对比 9 个被 Hook 重映射类型与 android-35 `android.jar`，当前 **308/308 成员覆盖、0 missing、0 conflicts**（`android/api-diff-baseline.json` 为空）；覆盖不等于全部可用，无法模拟的 `openGattServer`、RFCOMM/L2CAP socket、旧 `startLeScan` 抛含方法名的 `UnsupportedOperationException`，`getProfileProxy`/`startDiscovery` 等 no-op/近似行为按 2.3 与缺口说明。
- `getScanMode()` 恒 `SCAN_MODE_CONNECTABLE`；`isMultipleAdvertisementSupported` 等能力查询恒 `false`（`isLe2MPhySupported` 恒 `true`）。
- Android 17（API 37）targetSdk ≥ 37 需要 `ACCESS_LOCAL_NETWORK` 运行时权限（Runtime 合并清单已声明，宿主需请求）。
- 一个 Session 最多 16 条 GATT link（协议上限）；多设备由桌面端多设备模式 / `devices` 数组提供。

---

## 3. 缺口 Top 列表（按影响排序）

1. **iOS 外设角色 / 广播**：`CBPeripheralManager` 等完全未实现（只做 Central）。
2. **iOS 后台 / 状态恢复**：`CBCentralManagerOptionRestoreIdentifierKey`、`willRestoreState`、`UIBackgroundModes` 均不支持。
3. **iOS 显式 `CoreBluetooth.*` / 未导入兼容头 / 预编译 SDK 不接管**：只切换显式导入 BLE2WiFi 的源码；仅加 Pod 不够。
4. **Android 广播 / 外设**：`BluetoothLeAdvertiser` 恒 `null`、`BluetoothGattServer` / `openGattServer` 未实现（后者调用抛清晰 `UnsupportedOperationException`，不再静默 `NoSuchMethodError`）。
5. **Android Hook 覆盖面**：字符串 `getSystemService`、`ContextCompat`、反射、预编译依赖、非 debug、未列入 `ble2wifi.packages` 的类都不生效。
6. **Android 扫描限制**：PendingIntent 扫描、`setReportDelay`、`setCallbackType` ≠ ALL_MATCHES、`setManufacturerData` / `setServiceData` / `setServiceSolicitationUuid` 过滤、`onBatchScanResults` 均不支持。
7. **Android 经典蓝牙 / 旧扫描**：`startDiscovery` no-op/false；`startLeScan`、RFCOMM/L2CAP socket 创建/监听抛清晰 `UnsupportedOperationException`，`stopLeScan` 为安全 no-op。
8. **localOnly（Android）**：`requestConnectionPriority`、`readRemoteRssi`、reliable write、PHY、`onServiceChanged`、`onConnectionPriorityChanged` 等无 WS 事件源。
9. **localOnly（iOS）**：`readRSSI`、`discoverIncludedServices`、`synchronizeCallbacks`、`canSendWriteWithoutResponse`、`isPrimary`、`includedServices`。
10. **声明但不触发 / 未声明回调**：`didModifyServices`、`peripheralIsReady`、`didUpdateANCSAuthorizationFor`、`onCharacteristicChanged` 4 参状态重载、`onServiceChanged`。
11. **真实链路能力边界**：无真实射频/HCI、无 SMP 配对/链路加密、无真实 ATT MTU / prepare-execute 长写、无后台 BLE、无 HID/ANCS 系统服务。
12. **Android 14+ bond 广播代理**：只对 Hook 改写的 `registerReceiver` 调用有效；manifest receiver / `ContextCompat.registerReceiver` 不生效。
13. **iOS ObjC 兼容层自动化覆盖有限**：`BLEMode.h` 已映射 `CBDescriptor` 且 Demo 可编译/真机 Legacy smoke 通过，但逐项 ObjC API 单测仍少于 Swift；新增 API 时需同步兼容头映射与 ObjC 测试。

---

## 4. 兼容性自检工具（sdk-selfcheck）

### 4.1 快速开始

```sh
# 在仓库根执行：扫描 iOS + Android Demo（默认路径就是这两个 Demo）
node scripts/sdk-selfcheck.mjs

# 指定平台与路径（--path 可重复；目录递归）
node scripts/sdk-selfcheck.mjs --platform all --path ios/demo --path android/demo

# 只扫 Android 宿主源码，输出 JSON 给 CI
node scripts/sdk-selfcheck.mjs --platform android --path android/demo/src --json

# 让 unknown 也失败；或完全关闭失败判定
node scripts/sdk-selfcheck.mjs --path app/src --fail-on unsupported,unknown
node scripts/sdk-selfcheck.mjs --path app/src --fail-on none

# 测试（11 项）
node --test scripts/sdk-selfcheck.test.mjs

# 中文输出：默认英文；加 --lang zh-CN 或设置 BLE2WIFI_LANG=zh-CN
node scripts/sdk-selfcheck.mjs --lang zh-CN
```

根脚本（由 lead 在根 `package.json` 添加）：

```sh
npm run selfcheck:sdk -- --platform all --path ios/demo --path android/demo
npm run test:tools
```

`selfcheck:sdk` 等价于 `node scripts/sdk-selfcheck.mjs`；`test:tools` 会跑 `node --test scripts/sdk-selfcheck.test.mjs`（以及其它工具测试）。

### 4.2 参数

| 参数 | 说明 |
| --- | --- |
| `--platform <android\|ios\|all>` | 扫描平台，默认 `all`。只扫描对应扩展名的源码并过滤 integration hints。 |
| `--path <file\|dir>` | 可重复。目录递归扫描；省略时默认仓库 Demo：`ios/demo` + `android/demo`（`--platform ios` 时只 `ios/demo`）。相对路径按 cwd 解析，默认路径按仓库根解析。 |
| `--json` | 只向 stdout 输出 JSON 报告（可 `JSON.parse`）；退出码语义不变。 |
| `--fail-on <statuses>` | 逗号分隔，可重复：`unsupported`、`unknown`、`localOnly`、`supported`、`none`。默认 `unsupported`（来自 manifest `selfcheck.defaultFailOn`）。 |
| `--manifest <file>` | 覆盖清单路径，默认仓库根 `sdk-coverage.json`。 |
| `--lang <en\|zh-CN>` | 输出语言，默认 `en`（也可用 `BLE2WIFI_LANG`）。本地化可读的消息/advice；标签、状态、路径与计数不变。 |
| `-h` / `--help` | 帮助。 |

### 4.3 退出码

| 退出码 | 含义 |
| --- | --- |
| `0` | 扫描完成，未命中 `--fail-on` 指定的状态（默认只查 `unsupported`；unknown / localOnly / supported 不失败） |
| `1` | 用法 / IO 错误：未知参数、路径不存在、无 `--platform` 合法值、没有可扫描文件、manifest 不可读等 |
| `2` | 命中 `--fail-on` 指定的状态（默认 `unsupported`）。`--fail-on unknown` 时 unknown 也会返回 2。`--fail-on none` 永不返回 2。 |

> 注意：`--json` 模式下 stdout 是纯 JSON；错误信息走 stderr。管道提前关闭（如 `| head`）会安静退出。

### 4.4 扫描范围

- 源码：`.swift` / `.m` / `.mm` / `.h` → iOS；`.java` / `.kt` → Android。
- 配置文件（只用于 integration hints，不产生 findings）：`Podfile`、`gradle.properties`、`AndroidManifest.xml`、`Info.plist`、`*.gradle` / `*.gradle.kts`、`*.xcconfig`、`*.pbxproj`。
- 默认忽略目录（见 manifest `selfcheck.ignoreDirectories`）：`.git`、`node_modules`、`build`、`.build`、`.gradle`、`DerivedData`、`Pods`、`out`、`dist`、`test-results`、`playwright-report`、`.swiftpm`、`.idea`、`coverage`。
- 注释会被剥离；**默认不匹配字符串字面量**（避免日志里提到 CBPeripheralManager 被误报）。仅 `matchInStrings: true` 的规则（`getSystemService("bluetooth")`、`Class.forName("android.bluetooth…")`）会看字符串内容。
- 显式传入的非源码/非配置文件会被跳过并列入 `warnings`；显式目录里的不支持文件静默忽略。
- **自检对象是宿主 App 源码**，不要用 `--path .` 扫本仓库根：那会扫到 SDK 自身实现、Thinkcar 子规格与 SDK 测试（预期会出现 unsupported/unknown，例如 `CBPeripheralManager`、`BLE2WiFiThinkcar*`）。默认（无 `--path`）只扫 `ios/demo` 与 `android/demo`，是 PASS 的 Demo 基线。

### 4.5 规则来源与 manifest 结构

`sdk-coverage.json` 同时是**文档数据源**与**扫描规则源**：

```text
version: 1
schema: "ble2wifi-sdk-coverage/v1"
platforms.ios   = { displayName, languages, fileExtensions, supported{classes,methods,callbacks,constants},
                    unsupported[], localOnly[], integration{}, notes[] }
platforms.android = 同上
selfcheck = {
  schema, defaultFailOn, exitCodes, ignoreDirectories,
  configFileNames[], configFileSuffixes[],
  rules: [{ id, platform, status, kind, label, patterns[], advice, source, matchInStrings? }],
  unknown: { ios:{pattern, knownSymbols[], advice}, android:{...} }
}
```

- 每条 `rules` 的 `patterns` 是 JavaScript 正则（全局匹配）；按 `platform` 只作用于对应文件。
- `status` ∈ `supported | unsupported | localOnly | unknown`；`kind` ∈ `class | method | callback | constant | option | property | usage | hook | token`。
- `matchInStrings: true` 表示该规则在保留字符串内容的文本上匹配；其余规则在「注释剥离 + 字符串内容抹空」的文本上匹配。
- `unknown` 的 `pattern` 在同样抹空字符串的文本上匹配；命中的 token 若不在 `knownSymbols` 中即报 `unknown`（规则 id 为 `unknown-token`）。
- 每条 finding 会带 `rule`、`label`、`matched`、`file`、`line`、`column`、`snippet`、`advice`、`source`（源码依据）。
- 修改 SDK 后：改 manifest → 跑 `node --test scripts/sdk-selfcheck.test.mjs` → 跑 Demo 自检 → 更新本文件与 `sdk-coverage.json` 的 `updated`。

示例规则（iOS 扫描）：

```json
{
  "id": "ios-central-scan",
  "platform": "ios",
  "status": "supported",
  "kind": "method",
  "label": "CBCentralManager.scanForPeripherals(withServices:options:)",
  "patterns": ["\\bscanForPeripherals\\s*\\(", "\\bscanForPeripheralsWithServices\\s*:"],
  "advice": "已映射 scan.start；options 只识别 CBCentralManagerScanOptionAllowDuplicatesKey。",
  "source": "Central.swift:132"
}
```

### 4.6 如何看报告

**文本报告**（默认）：先给摘要（扫描文件数 / 结果计数 / PASS|FAIL），然后按 `UNSUPPORTED → UNKNOWN → LOCALONLY → SUPPORTED` 分组列出每条 finding。`UNSUPPORTED` / `UNKNOWN` / `LOCALONLY` 逐条给出匹配项、规则、建议与源码行；命中很多的 `SUPPORTED` 用单行 `file:line:col + label + advice` 展示（完整字段用 `--json`）。以下为中文模式（`--lang zh-CN` 或 `BLE2WIFI_LANG=zh-CN`）下的输出示例；默认英文输出使用 `Match` / `Advice` / `Source` 等英文标签（示例见英文版）：

```text
[android] android/demo/src/.../GenericSmokeActivity.java:360:26  BluetoothAdapter.cancelDiscovery() / isDiscovering()
    匹配: cancelDiscovery(  · 规则: android-local-cancel-discovery
    建议: localOnly：cancelDiscovery 恒 true（no-op）、isDiscovering 恒 false；经典 discovery 不模拟。
    源码: !adapter.cancelDiscovery() || !adapter.getBondedDevices().isEmpty()) {
```

最后是 `INTEGRATION HINTS`（仅提示，不影响退出码）与可选的 `WARNINGS`。重点看 `UNSUPPORTED`：它表示该调用明确不会生效，需要改代码或接受限制；`UNKNOWN` 需要人工确认；`LOCALONLY` 不是错误，但要知道它没有 WS 效果。

**JSON 报告**（`--json`）：

| 字段 | 说明 |
| --- | --- |
| `schema` | `"ble2wifi-sdk-selfcheck/v1"` |
| `manifestVersion` / `manifest` | manifest 版本与路径 |
| `generatedAt` / `platform` / `failOn` / `paths` | 本次运行的输入 |
| `summary.filesScanned` / `codeFiles{ios,android}` / `configFiles` / `skippedByPlatform` | 扫描范围统计 |
| `summary.findings{supported,unsupported,localOnly,unknown}` | 与 `findings[]` 计数一致 |
| `summary.integrationHints{found,missing,warning,info}` | 提示计数 |
| `summary.failed` / `summary.exitCode` | 是否命中 fail-on / 对应退出码 |
| `findings[]` | `platform`、`status`、`rule`、`kind`、`label`、`matched`、`file`、`line`、`column`、`snippet`、`advice`、`source` |
| `integration[]` | `platform`、`id`、`status`（`found/missing/warning/info`）、`message`、`file`、`line`、`snippet`、`advice` |
| `warnings[]` | 跳过/读取问题等非致命告警 |

**integration hints**（只提示，不计入 `findings`、不影响退出码）：

- iOS：`Podfile` 的 BLE2WiFi pod、`import BLE2WiFi`、`@import/#import <BLE2WiFi/…>`、`#if BLE2WIFI`、`BLE2WiFiConfiguration.configure` / `configureWithURL/Endpoint`、Xcode 工程里的 `BLE2WIFI` 编译条件、`Info.plist` 的 `NSLocalNetworkUsageDescription`；缺失时给 `missing` 提示（例如未发现 `#if BLE2WIFI` / 未发现 configure / ObjC 文件未导入兼容头 / 未发现 `allowInsecure: true`）。
- Android：`dev.ble2wifi.hook` 插件、`dev.ble2wifi:runtime` 依赖、`ble2wifi.packages`、`BridgeBle.configure(...)`、`getSystemService(BluetoothManager.class)`、`usesCleartextTraffic="true"`、`ACCESS_LOCAL_NETWORK`；缺失时给 `missing` / `info` / `warning`。
- 若 `--path` 没覆盖构建文件（例如只扫 `android/demo/src`），`android-gradle` 会显示 `info` 提示「未扫描到 Gradle 构建文件」，这不是错误。

### 4.7 Demo 试跑结果（2026-12-23，真实输出）

命令：`BLE2WIFI_LANG=zh-CN node scripts/sdk-selfcheck.mjs --platform all --path ios/demo --path android/demo`（或 `--lang zh-CN`）

当前实现的中文模式输出：

```text
BLE2WiFi SDK selfcheck  ·  manifest v1  ·  platform=all  ·  fail-on=unsupported
路径: ios/demo, android/demo
扫描: 16 个源码文件 (ios 13, android 3), 8 个配置文件
结果: supported 210 · unsupported 0 · localOnly 21 · unknown 0  =>  PASS (exit 0)
```

> 默认英文输出的首行/路径/扫描/结果标签为 `Paths:` / `Scanned:` / `Results:`（完整英文示例见英文版 §4.7）。更早一次 2026-12-23 试跑（英文成为默认之前）记录的是 14 个源码文件（ios 11）；之后新增了 2 个本地化源码文件，所以现在是 16 个（ios 13）；该历史中文输出在英文版中保留并标注为历史记录。

- iOS：13 个源码文件（Swift 3 + ObjC .m 5 + 头文件 5，含共享本地化 helper）、3 个配置文件（Podfile / Info.plist / project.pbxproj）；supported 81 / localOnly 2 / unsupported 0 / unknown 0；hints 7 found。
- Android：3 个源码文件（`android/demo/src/debug/java/dev/ble2wifi/demo/*.java`）+ 5 个配置（build.gradle / settings.gradle / gradle.properties / 两个 AndroidManifest）；supported 129 / localOnly 19 / unsupported 0 / unknown 0；全量 hints 6 found（只扫 `android/demo/src` 时为 3 found + 1 info，提示缺少 Gradle 文件）。
- 全量：supported 210，localOnly 21，unsupported 0，unknown 0，integration found 13（iOS 7 + Android 6）。
- localOnly 命中主要来自 Demo 主动验证的 API 面：`requestConnectionPriority`、`readRemoteRssi`、reliable write、`readPhy` / `setPreferredPhy`、`onConnectionPriorityChanged`、`onReadRemoteRssi`、`onReliableWriteCompleted`、`onPhyUpdate` / `onPhyRead`、`onServiceChanged`、`flushPendingScanResults`、`cancelDiscovery`、`getAlias`、`getBluetoothClass`、`BluetoothAdapter.getAddress/getName` 等；iOS 的 `readRSSI` / `discoverIncludedServices` / `canSendWriteWithoutResponse` / `synchronizeCallbacks` / `didReadRSSI` / `didDiscoverIncludedServicesFor`。
- 0 个 unknown：Demo 使用的 BLE 类型都在 manifest 的 knownSymbols 中；0 个 unsupported：Demo 只使用受支持 API（且注释/字符串中的不支持名称已被正确忽略）。
- 只扫 `--platform android --path android/demo/src`：3 个源码文件，supported 129 / localOnly 19 / unsupported 0 / unknown 0，exit 0；integration 3 found + 1 info（未扫描到 Gradle 文件）。

Demo 的 `android/demo/build.gradle`、`gradle.properties`、`ios/demo/Podfile`、`Info.plist`、`project.pbxproj` 都覆盖了 integration hints，因此全量扫描为 13 found。

### 4.8 测试

`node --test scripts/sdk-selfcheck.test.mjs`：11 项全部通过（`node --test` 约 2–4 秒）。fixture 位于 `scripts/fixtures/sdk-selfcheck/`：

| fixture | 覆盖 |
| --- | --- |
| `ios/supported.swift` | supported 命中、localOnly 命中、注释/字符串里的 unsupported 名称不误报 |
| `ios/unsupported.swift` | `CBPeripheralManager` / restore option / `CoreBluetooth.*` → exit 2，file:line 正确 |
| `ios/unknown.swift` | `CBAdvertisementDataScanResponseDataKey` → unknown，默认 exit 0；`--fail-on unknown` → exit 2 |
| `android/SupportedHost.java` | Android supported / localOnly 命中，注释/字符串不误报 |
| `android/UnsupportedHost.java` | 广播、discovery、字符串 `getSystemService`、`startLeScan`、`setReportDelay`、`setManufacturerData` → exit 2 |
| `android/UnknownHost.java` | `BluetoothHeadset` token 与 `setCallbackType` → unknown，exit 0 |
| `integration/**` | Podfile / import / `#if BLE2WIFI` / hook / packages / configure / cleartext 等 10 条 found hints |

测试还覆盖：`--json` 可解析与计数一致、`--platform` 过滤与 skipped 计数、`--fail-on` 逗号列表 / `none`、`--path` 可重复 + 目录递归、Demo 扫描（supported > 100、无 unsupported/unknown、integration 全部 found）、路径不存在 / 未知参数 / 非法 platform → exit 1、`--help` → exit 0。

---

## 5. 已知无法静态判断项（限制）

自检是**文本/正则静态扫描**，不是编译器、类型检查器或运行时验证：

1. **反射 / 动态分派 / 动态代理 / JNI**：`Class.forName` 以外的动态类名、`getDeclaredMethod`、变量方法名无法识别（只识别字面量 `Class.forName("android.bluetooth…")`）。
2. **预编译依赖 / AAR / 生成代码**：这些代码不在扫描范围，也不被 Android Hook 改写；需人工确认它们是否也调用 BLE API。
3. **跨文件条件编译与构建变体**：`#if BLE2WIFI`、`BuildConfig`、flavor、Gradle 变量拼接不参与判定；扫描按源码文本统计，不判断该分支是否真的编译。
4. **重载 / 泛型 / Kotlin 扩展**：规则是正则，不解析签名；例如 `onCharacteristicChanged` 4 参重载用文本模式识别，多行 / 换行签名可能漏判；同名方法在不同类上的调用可能误判（如 `getServiceData` / `getName` 等已尽量加语境，但不能保证）。
5. **数据流 / 类型推断**：`getSystemService` 的变量参数、`ContextCompat` 的间接调用、包装 helper（`BluetoothHelper.getAdapter()`）无法识别；已知类上的未列方法不会被逐一发现。
6. **未知 token 启发式**：只覆盖 `CB*` / `BLE2WiFi*` / `Bluetooth*` / `Scan*` 命名；其它命名风格的 BLE 封装（如自研 `BleClient`）不会命中，需人工看代码。
7. **integration hints 只做存在性提示**：不解析 Gradle 配置是否正确、是否生效；未扫描到构建文件时的 `missing` 提示不代表配置缺失（可能只是 `--path` 没覆盖），不能当作错误。
8. **动态配置**：运行时 `configure` 的 URL / token / allowInsecure、`ble2wifi.packages` 是否覆盖调用方、是否 debug 构建，都需要构建/运行验证。
9. **默认忽略目录内的源码**（`build`、`Pods`、`DerivedData`、`.build` 等）不扫描；如确有源码放在这些目录需显式 `--path` 指定文件（目录遍历仍会忽略其下同名目录）。
10. **不能替代编译与真机验收**：`unsupported` 是明确不生效项；`unknown` 需人工确认；最终以 `node --test`、各平台构建/测试与真机验收为准。

---

## 6. 维护

- 改 SDK 行为 → 同步 `sdk-coverage.json` 的 `platforms.*` 与 `selfcheck.rules`（`source` 指向源码行）→ 跑 `node --test scripts/sdk-selfcheck.test.mjs` → 跑 Demo 自检 → 更新本文档与 `updated`。
- 新增宿主检测规则：在 `selfcheck.rules` 增加 `{id, platform, status, kind, label, patterns, advice, source}`；若需匹配字符串字面量，加 `"matchInStrings": true`。
- 新增已知符号：更新 `selfcheck.unknown.<platform>.knownSymbols`（否则会被报 `unknown`）。
- 不修改 SDK 源码或 `package.json`（根脚本由 lead 维护）。
