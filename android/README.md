# Android SDK 与集成 Demo

## 运行 Demo

现有 Demo 验证 `FFF1` 原始字节回显。使用 Electron 时选择 **原始字节 / Echo**；它也支持已启用的原始 Mock 规则。使用项目模式接入真实宿主时，按项目配置发现写入和通知特征，App 自身业务代码产生完整帧，桥接 SDK 透传，PC 端仅编辑指令体。

需要 JDK 17、Android SDK 35 和放入 `PATH` 的 `adb`，运行设备为 Android API 24+。Gradle Wrapper 固定为 8.13。先启动 [Electron 联调台](../electron/README.md) 或 [独立 WS 模拟器](../README.md#运行测试)，从仓库根目录执行：

```sh
cd android
./gradlew -p sdk publish
./gradlew -p demo assembleDebug
adb reverse tcp:8765 tcp:8765
adb install -r demo/build/outputs/apk/debug/ble2wifi-android-demo-debug.apk
adb shell am start -n dev.ble2wifi.demo/.IntegrationActivity
```

第一个命令把 Gradle 插件、插件标记、Runtime AAR 和依赖描述发布到 `sdk/build/demo-maven/`。Demo 是独立 Gradle 工程，只从该 Maven 仓库解析两项依赖，不引用 SDK 源码模块，可以在发布后用 Android Studio 打开 `android/demo/`。

点击 **Run BLE test** 查看过程。**Expected response (optional)** 留空时验证原样回显，成功时显示 `PASS: BLE echo matched`。启用 [Electron Mock 示例](../electron/README.md#mock-规则) 后，可以写入 `GET_STATUS`，期望值填 `{"online":true,"battery":86}`，成功时显示 `PASS: BLE response matched`。也可用 ADB 自动触发：

```sh
adb shell am force-stop dev.ble2wifi.demo
adb shell am start -n dev.ble2wifi.demo/.IntegrationActivity --ez smoke true
adb logcat -d -s BLE2WiFiDemo:I
```

仅 Demo 的 Debug manifest 允许明文。本机 `127.0.0.1` 需要 `adb reverse` 才能从 Android 转发到电脑。修改监听端口时，需同步修改转发端口和 Demo 地址。通过桌面 LAN 接口连接时，在 Demo 输入地址和 Token，不需要 `adb reverse`。自动联调支持 `--es url <地址>`、`--es token <Token>`、`--es payload <写入值>` 和 `--es expected <期望值>`。

<a id="generic-gatt"></a>

## 通用设备与可选 GATT 能力（第二轮 + Round 3）

Runtime/Hook 现在把通用设备 Profile v3 的可选能力映射到标准 Android BLE API；默认关闭时旧行为不变：

- **Descriptor**：`discover` 返回的 `descriptors` 会映射为 `BluetoothGattDescriptor`（保留 readable/writable 权限）；CCCD 仍自动合成。实现 `BluetoothGatt.readDescriptor` / `writeDescriptor`（含 API 33 的 3/4 参数 `onDescriptorRead` 回调与旧 `onDescriptorWrite`）；CCCD 读写继续映射订阅状态。自定义 descriptor 禁止声明 `0x2902`。
- **Indication 自动确认**：收到 `ackRequired:true` + `notificationId` 的通知/指示时，先交付 `onCharacteristicChanged`，再自动发送 `indication.ack`，因此 `indicationAck:true` 对 App 透明。
- **Pairing / bond**：首次 GATT 操作遇到 `Link is not paired` 时自动发送 `pair` 并重试一次（模拟系统配对）；`BluetoothDevice.createBond()/getBondState()` 触发 BONDING→BONDED/NONE 状态与 `ACTION_BOND_STATE_CHANGED` 广播（API 35 标准 action 被 protected-broadcast 拒绝时，`BleVisitor` 代理 `Context.registerReceiver` 并还原标准 action/extras；仅覆盖被 Hook 插桩包内的 registerReceiver，非 manifest receiver/ContextCompat）。
- **广播扩展**：`ScanRecord` 增加 `getManufacturerSpecificData()`/`getManufacturerSpecificData(id)`、`getServiceData()`/`getServiceData(uuid)`、`getTxPowerLevel()` 与 Mock 自有扩展 `getAppearance()` / `getRawManufacturerData()`（android.jar 无这两个方法，普通源码需反射或按自有扩展调用）。`manufacturerData` 前两字节按 Android 规则作为 little-endian company id，其余为数据；`<2` 字节时不放入 SparseArray。缺失 `txPower` 时返回 `Integer.MIN_VALUE`；`getAppearance()` 缺失返回 -1，`appearance` 仍以 WS `scan.result` 为准。
- **写上限/MTU/分片长写**：`connect` 结果附带 `maxWriteLength`/`mtu`；`writeCharacteristic` 使用服务端上限（缺省 512，fixture 可配至 8192）。`requestMtu(int)` 映射 `mtu.request` 并回调 `onMtuChanged`，同时更新该 link 的分片阈值（`chunkLimit = mtu-3`，总写上限不变；仍不做真实 ATT MTU 交换）。当 `mtu` 已知且值超过 chunkLimit 时，Android SDK 自动按 `offset/final` 顺序分片，仅最终块回调一次 `onCharacteristicWrite`（`withResponse`/无响应均分片，保留 pairing 重试与 gattStatus 透传）；不是真实 GATT prepare/execute 分段；旧 Echo/VCI 仍固定 512。
- **GATT 状态码/故障注入（Round 3）**：失败回调可拿到 `gattStatus`（read/write/descriptor/subscribe/mtu/connect/discover），Profile 特征 `faults` 支持一次性/持续与按 link 计数；`Link is not paired` 自动 pair 重试同时识别文本与 0x05。新增常用标准 API 面（requestConnectionPriority/readRemoteRssi/reliable write/PHY、GattCallback 新回调、Device/Adapter/Scanner/ScanResult 常用方法；完整清单见源码/最终报告）。真实射频、SMP/系统配对弹窗、真实系统 bond 广播、真实 ATT MTU/分段仍不在范围；详见 [DeviceProfile v3](../docs/device-profile-v3.md) 与 [验收记录](../protocol/ACCEPTANCE.md)。

通用 fixture 端到端 smoke（Debug Demo，需 API 24+ 模拟器/真机与 `adb`）：

```sh
# 仓库根目录：启动共享通用设备 fixture（默认 127.0.0.1:8765）
node simulator/fixtures/serve-generic-sdk.mjs

# 另一个终端构建/安装 Demo。本机已验证环境：
#   JAVA_HOME=<HOME>/Library/Java/JavaVirtualMachines/ms-17.0.15/Contents/Home
#   ANDROID_HOME=$HOME/Library/Android/sdk
# 需 JDK 17 与 API 35 build-tools；未提供 local.properties 时用 ANDROID_HOME。
cd android
./gradlew -p sdk publish
./gradlew -p demo assembleDebug
adb reverse tcp:8765 tcp:8765
adb install -r demo/build/outputs/apk/debug/ble2wifi-android-demo-debug.apk
adb shell am start -n dev.ble2wifi.demo/.GenericSmokeActivity --ez smoke true --es url ws://127.0.0.1:8765/ble
adb logcat -d -s BLE2WiFiDemo:I
```

成功日志为 `PASS: Android generic SDK smoke (41 checks)`；旧 Echo 流程仍可用 `IntegrationActivity --ez smoke true`，应输出 `PASS: BLE echo matched`。`GenericSmokeActivity` 覆盖广播扩展、3 服务/5 特征、descriptor 2901/2903 与 CCCD、自动配对与 bond 广播、auto indication.ack、2A19 一次性 0x02 读故障→重试、requestMtu 517 与 700 字节 514+186 分片、requestMtu(100) 后 97×7+21 分片、连续两次分片写 FIFO 串行（不等待前一次完成即发起第二次）、新 API 面与断开。

GATT 状态 smoke（单独 scripted fixture）：

```sh
node android/demo/p0-gatt-status-fixture.mjs          # 默认 8766
adb reverse tcp:8766 tcp:8766
adb shell am start -n dev.ble2wifi.demo/.GattStatusSmokeActivity --ez smoke true --es url ws://127.0.0.1:8766/ble
# 期望 PASS: Android GATT status smoke (9 checks)
```

注意：`generic-sdk-profile` 的 180F/2A19 含一次性读 fault（0x02），每次 GenericSmoke 需重启 fixture；若复用旧 fixture，首次读会直接成功而不是故障。

注意：fixture 的 descriptor/state 在服务端进程内持续（连跑时 2901 会被写入为 `Level!`/`Level?`，smoke 已兼容交替值）。需要初始 pristine 状态时重启 `serve-generic-sdk.mjs`。新验证的 AVD 可用 `avdmanager create avd -n <name> -k 'system-images;android-35;default;arm64-v8a'` 从现有 system image 创建。

## 宿主 App 接入

1. 在 `settings.gradle` 的 `pluginManagement.repositories` 和 `dependencyResolutionManagement.repositories` 添加 SDK Maven 仓库；参见 [Demo settings.gradle](demo/settings.gradle)。
2. 在 App 模块应用 `id 'dev.ble2wifi.hook' version '0.1.0'`，并添加 `debugImplementation 'dev.ble2wifi:runtime:0.1.0'`。
3. 在宿主 `gradle.properties` 用 `ble2wifi.packages=com.example.app.ble` 指定包范围，多个包用逗号分隔。范围要覆盖使用 BLE 类型的调用者与回调类。
4. 在宿主 Debug 启动代码、主线程上调用 `BridgeBle.configure(url, null, allowInsecure)`，再开始扫描。Release 构建不初始化桥接，也不改写 BLE 字节码。
5. 通过局域网使用明文 `ws://` 时，宿主 Debug manifest 必须允许明文，否则 Android 9+ 会直接阻断连接；`BridgeBle.configure` 检测到策略禁止时会抛出带说明的异常。参考 [Demo Debug manifest](demo/src/debug/AndroidManifest.xml)：

```xml
<application android:usesCleartextTraffic="true" ...>
```

更稳妥的做法是只在 Debug 变体添加 network security config，Release 保持禁止明文；使用受信证书的 `wss://` 则不需要该设置。
6. Android 17（API 37）起，targetSdk ≥ 37 的 App 默认禁止访问局域网，需要 `ACCESS_LOCAL_NETWORK` 运行时权限。Runtime AAR 已在合并清单中声明该权限，宿主仍须在连接局域网 `ws://` 前请求一次：

```java
if (Build.VERSION.SDK_INT >= 37 &&
    checkSelfPermission("android.permission.ACCESS_LOCAL_NETWORK") != PackageManager.PERMISSION_GRANTED) {
    requestPermissions(new String[] { "android.permission.ACCESS_LOCAL_NETWORK" }, REQUEST_LOCAL_NETWORK);
}
```

Demo 的 targetSdk 为 35，不受该限制；Android 16 及以下也无需该权限。

Hook 支持 `BluetoothAdapter.getDefaultAdapter()` 和 `getSystemService(BluetoothManager.class)`，不处理字符串形式的 `getSystemService`、反射或预编译依赖中的调用。Demo 的源码使用 `android.bluetooth.*` 类型，Debug 构建的 APK 可以用 `dexdump` 验证改写。WS 断线后，重新 `configure` 再扫描或连接。
