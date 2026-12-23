# Android SDK 与集成 Demo

> [English](README.md) | **简体中文**

## 运行 Demo

现有 Demo 验证 `FFF1` 原始字节回显。使用 Electron 时选择 **原始字节 / Echo**；它也支持已启用的原始 Mock 规则。使用项目模式接入真实宿主时，按项目配置发现写入和通知特征，App 自身业务代码产生完整帧，桥接 SDK 透传，PC 端仅编辑指令体。

需要 JDK 17、Android SDK 35 和放入 `PATH` 的 `adb`，运行设备为 Android API 24+。Gradle Wrapper 固定为 8.13。先启动 [Electron 联调台](../electron/README.zh-CN.md) 或 [独立 WS 模拟器](../README.zh-CN.md#运行测试)，从仓库根目录执行：

```sh
cd android
./gradlew -p sdk publish
./gradlew -p demo assembleDebug
adb reverse tcp:8765 tcp:8765
adb install -r demo/build/outputs/apk/debug/ble2wifi-android-demo-debug.apk
adb shell am start -n dev.ble2wifi.demo/.IntegrationActivity
```

第一个命令把 Gradle 插件、插件标记、Runtime AAR 和依赖描述发布到 `sdk/build/demo-maven/`。Demo 是独立 Gradle 工程，只从该 Maven 仓库解析两项依赖，不引用 SDK 源码模块，可以在发布后用 Android Studio 打开 `android/demo/`。

点击 **Run BLE test** 查看过程。**Expected response (optional)** 留空时验证原样回显，成功时显示 `PASS: BLE echo matched`。启用 [Electron Mock 示例](../electron/README.zh-CN.md#mock-规则) 后，可以写入 `GET_STATUS`，期望值填 `{"online":true,"battery":86}`，成功时显示 `PASS: BLE response matched`。也可用 ADB 自动触发：

```sh
adb shell am force-stop dev.ble2wifi.demo
adb shell am start -n dev.ble2wifi.demo/.IntegrationActivity --ez smoke true
adb logcat -d -s BLE2WiFiDemo:I
```

仅 Demo 的 Debug manifest 允许明文。本机 `127.0.0.1` 需要 `adb reverse` 才能从 Android 转发到电脑。修改监听端口时，需同步修改转发端口和 Demo 地址。通过桌面 LAN 接口连接时，在 Demo 输入地址和 Token，不需要 `adb reverse`。自动联调支持 `--es url <地址>`、`--es token <Token>`、`--es payload <写入值>` 和 `--es expected <期望值>`。

<a id="generic-gatt"></a>

## 通用设备与可选 GATT 能力（第二轮 + Round 3）

Runtime/Hook 现在把通用设备 Profile v3 的可选能力映射到标准 Android BLE API；默认关闭时旧行为不变：

- **Descriptor / CCCD 订阅语义**：`discover` 返回的 `descriptors` 会映射为 `BluetoothGattDescriptor`（保留 readable/writable 权限）；CCCD 仍自动合成。实现 `BluetoothGatt.readDescriptor` / `writeDescriptor`（含 API 33 的 3/4 参数 `onDescriptorRead` 回调与旧 `onDescriptorWrite`）。**CCCD 与 `setCharacteristicNotification` 对齐 Android 语义**：`setCharacteristicNotification(c, enabled)` 只切换本地通知注册，不发送 `subscribe`；真正的外设订阅由写 CCCD（`ENABLE_NOTIFICATION` / `ENABLE_INDICATION` / `DISABLE`）触发；重复写入相同 CCCD 值幂等（不再重复发送 `subscribe`、不重复触发服务端 hooks/rules，仍异步回调 `onDescriptorWrite`）；`onCharacteristicChanged` 仅在本地注册开启且 CCCD 已订阅时交付；`setCharacteristicNotification(false)` 只停止本地交付，不取消外设订阅，需写 CCCD `DISABLE` 才取消。自定义 descriptor 禁止声明 `0x2902`。
- **Indication 自动确认**：收到 `ackRequired:true` + `notificationId` 的通知/指示时，先交付 `onCharacteristicChanged`，再自动发送 `indication.ack`，因此 `indicationAck:true` 对 App 透明。
- **Pairing / bond**：首次 GATT 操作遇到 `Link is not paired` 时自动发送 `pair` 并重试一次（模拟系统配对）；`BluetoothDevice.createBond()/getBondState()` 触发 BONDING→BONDED/NONE 状态与 `ACTION_BOND_STATE_CHANGED` 广播（API 35 标准 action 被 protected-broadcast 拒绝时，`BleVisitor` 代理 `Context.registerReceiver` 并还原标准 action/extras；仅覆盖被 Hook 插桩包内的 registerReceiver，非 manifest receiver/ContextCompat）。
- **广播扩展**：`ScanRecord` 增加 `getManufacturerSpecificData()`/`getManufacturerSpecificData(id)`、`getServiceData()`/`getServiceData(uuid)`、`getTxPowerLevel()` 与 Mock 自有扩展 `getAppearance()` / `getRawManufacturerData()`（android.jar 无这两个方法，普通源码需反射或按自有扩展调用）。`manufacturerData` 前两字节按 Android 规则作为 little-endian company id，其余为数据；`<2` 字节时不放入 SparseArray。缺失 `txPower` 时返回 `Integer.MIN_VALUE`；`getAppearance()` 缺失返回 -1，`appearance` 仍以 WS `scan.result` 为准。
- **android-35 公共 API 兼容面**：Hook 会把这些 `android.bluetooth.*` 调用改写到 `BridgeBle$*`，因此补齐了 android-35 `android.jar` 的全部公共成员（审计见下）：`ScanRecord` 新增 `getBytes()` / `getAdvertisingDataMap()` / `getAdvertiseFlags()` / `getServiceSolicitationUuids()` / `toString()` 及全部 `DATA_TYPE_*` 常量；`ScanResult` 实现 `Parcelable`（`CREATOR`/`writeToParcel`/`describeContents`）与 `equals`/`hashCode`；`BluetoothLeScanner`/`ScanCallback` 的 `EXTRA_*`、`SCAN_FAILED_*` 常量补全；`Adapter` 新增 `setName`（启用时更新 `getName()`，不发 `ACTION_LOCAL_NAME_CHANGED`）、`getDiscoverableTimeout`（返回 `Duration.ZERO`；签名引用 `java.time.Duration`，API 24–25 需 core library desugaring，API 26+ 直接可用）、`isLeAudio*`（返回 `FEATURE_NOT_SUPPORTED`）、`getProfileProxy`/`closeProfileProxy`（始终无 proxy）。`ScanRecord.getBytes()` 返回由 `scan.result` 结构化字段按 AD 结构合成的原始字节（on-air 小端；默认 flags `0x06`，fixture 可用可选字段 `advertiseFlags`、`serviceSolicitationUuids` 覆盖/提供）；`getAdvertisingDataMap()` 返回 AD type → payload 的防御性拷贝；所有 getter 都从同一份字节回读，编码/解析可无损往返。`BluetoothManager.openGattServer`、经典 RFCOMM/L2CAP socket（`listenUsing*`、`create*Socket*`）和旧 `startLeScan` 无法由 BLE GATT mock 模拟，调用时抛出包含方法名与 `BLE2WiFi mock` 的 `UnsupportedOperationException`（`stopLeScan` 为安全 no-op），不会静默 `NoSuchMethodError`。
- **写上限/MTU/分片长写**：`connect` 结果附带 `maxWriteLength`/`mtu`；`writeCharacteristic` 使用服务端上限（缺省 512，fixture 可配至 8192）。`requestMtu(int)` 映射 `mtu.request` 并回调 `onMtuChanged`，同时更新该 link 的分片阈值（`chunkLimit = mtu-3`，总写上限不变；仍不做真实 ATT MTU 交换）。当 `mtu` 已知且值超过 chunkLimit 时，Android SDK 自动按 `offset/final` 顺序分片，仅最终块回调一次 `onCharacteristicWrite`（`withResponse`/无响应均分片，保留 pairing 重试与 gattStatus 透传）；不是真实 GATT prepare/execute 分段；旧 Echo/VCI 仍固定 512。
- **GATT 状态码/故障注入（Round 3）**：失败回调可拿到 `gattStatus`（read/write/descriptor/subscribe/mtu/connect/discover），Profile 特征 `faults` 支持一次性/持续与按 link 计数；`Link is not paired` 自动 pair 重试同时识别文本与 0x05。新增常用标准 API 面（requestConnectionPriority/readRemoteRssi/reliable write/PHY、GattCallback 新回调、Device/Adapter/Scanner/ScanResult 常用方法；完整清单见源码/最终报告）。真实射频、SMP/系统配对弹窗、真实系统 bond 广播、真实 ATT MTU/分段仍不在范围；详见 [DeviceProfile v3](../docs/device-profile-v3.zh-CN.md) 与 [验收记录](../protocol/ACCEPTANCE.zh-CN.md)。
- **请求超时/断线**：`BridgeSocket` 单个 WS 请求 8 秒未收到 result 时只失败当前请求（`BridgeSocket.Reply.fail("Request timed out after 8000 ms: <op>")`；GATT 层映射为失败状态、`scan.start` 映射为 `SCAN_FAILED_INTERNAL_ERROR`），不再关闭整条 WebSocket 或会话；迟到的 result 被忽略，其他 pending 请求与已连接 GATT link 继续可用。畸形 JSON、非 v1 帧、二进制帧仍会关闭会话并失败所有 pending 请求。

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

## 自动化验证（本地单测 / API 审计 / Emulator smoke）

以下命令从仓库根目录执行（除特别注明）。需要 JDK 17、Android SDK 35（`ANDROID_HOME`）与 `adb`；macOS 未设置 `JAVA_HOME` 时脚本会用 `/usr/libexec/java_home -v 17` 动态探测。

### 1. 本地 JVM 单测（无需模拟器/真机）

```sh
cd android
./gradlew -p sdk :runtime:testReleaseUnitTest --console=plain
# 报告：android/sdk/runtime/build/reports/tests/testReleaseUnitTest/index.html
```

- 测试源码在 `android/sdk/runtime/src/test/java/dev/ble2wifi/`；`testImplementation` 仅加入 JUnit 4.13.2、Robolectric 4.14.1、OkHttp MockWebServer 4.12.0（不会进入 Runtime AAR）。`android/sdk/gradle.properties` 启用 `android.useAndroidX=true`（Robolectric 的 androidx.test 依赖需要）。
- 首次运行会从 Maven Central 下载 Robolectric 的 `android-all-instrumented` API 35（约 190 MB，缓存于 `~/.m2/repository`）；之后整套约 5 秒。`BridgeBleGattTest`/`BridgeSocketTest` 在进程内启动真实本地 WebSocket 服务，用 Robolectric 主 Looper 确定性推进延迟任务（8 秒超时用虚拟时钟测试）。
- 2026-12-23 实跑：**28 tests passed**（`BUILD SUCCESSFUL`）：
  - `ScanRecordTest`（6）：generic fixture 广播合成 AD 字节（精确 hex）、手工 on-air AD 解析（flags/UUID 列表/solicitation/service data/manufacturer/128-bit）、空与畸形字段、防御性拷贝、`ScanResult` Parcelable/equals/hashCode 往返。
  - `BridgeSocketTest`（12）：v1 请求帧与成功结果、无 gattStatus 失败走旧 `fail(String)`、仅 1..255 走 `fail(error, status)`、事件分发与未知 id 忽略、畸形 JSON/非 v1/二进制帧关闭会话、`close()` 失败 pending 并本地拒绝后续请求、超长请求本地拒绝、128 pending 上限、**8 秒超时仅失败超时请求且 socket 保持可用（含多请求独立超时）**。
  - `BridgeBleGattTest`（5）：扫描过滤/不匹配丢弃/重复扫描与不支持 filter 的失败码、兼容广播 getter；`setCharacteristicNotification` 仅本地置位 + CCCD 驱动 `subscribe` + 重复 CCCD 幂等 + 本地开关门控 + indication 自动 ack；MTU 分片（517→514+186；100→97×7+21）、连续两次长写 FIFO 串行、无响应写、本地校验；gattStatus 2/3/8/10/5/6 回调映射、`Link is not paired` 自动 pair 重试、pair 失败保留旧 FAILURE(257) 与 bond 广播；**GATT 请求超时仅失败该操作，link/session 保持连接，后续操作成功**。
  - `BridgeBleCompatTest`（5）：`Adapter.setName`/`getDiscoverableTimeout`/LE Audio/profile proxy；不支持 API 的清晰 `UnsupportedOperationException`；与 android-35 的 `ScanRecord.DATA_TYPE_*`、`ScanCallback.SCAN_FAILED_*`、`BluetoothLeScanner.EXTRA_*` 常量逐一对比；核心兼容方法签名探测。

### 2. android.jar API 审计

```sh
# 先编译 runtime（已有 android/sdk/runtime/build/.../classes 可跳过）
(cd android && ./gradlew -p sdk :runtime:compileReleaseJavaWithJavac)
node scripts/android-api-diff.mjs            # 退出码 0 = 无回归；1 = 新缺口/冲突/核心方法缺失；2 = 工具链错误
node scripts/android-api-diff.mjs --json     # 机器可读输出
node scripts/android-api-diff.mjs --update-baseline  # 有意变更后重写 android/api-diff-baseline.json（本仓库当前 gaps 为空）
```

- 脚本取 `javap -public -s`，把 `BridgeBle$*` 与 android-35 `android.jar` 对应类（Manager/Adapter/Device/Gatt/GattCallback/Scanner/ScanCallback/ScanResult/ScanRecord）的公共成员逐项对比，并归一化 Hook 重映射的类型描述符；检测缺失成员、同参数不同返回值的签名冲突、mock 额外扩展，并与 `android/api-diff-baseline.json` 做基线漂移检查（新增缺口、已实现却未清理的基线、核心方法缺失、冲突都会失败）。
- 当前结果：**308/308 成员覆盖，0 missing，0 conflicts**（Manager 5/5、Adapter 70/70、Device 74/74、Gatt 42/42、GattCallback 16/16、Scanner 9/9、ScanCallback 9/9、ScanResult 24/24、ScanRecord 59/59；mock 扩展 5 项）。工具链：`javap` 来自 `JAVA_HOME`/PATH/系统 `/usr/libexec/java_home`，`android.jar` 来自 `ANDROID_HOME/platforms/android-35`。

### 3. Emulator 自动化 smoke（真实 android-35 镜像）

```sh
# 一条命令：创建临时 AVD → 无窗口启动 → 构建/发布/安装 → 依次跑 GenericSmoke(41) / GattStatusSmoke(9) / Echo → 关闭 emulator → 删除 AVD
node scripts/android-smoke.mjs --avd ble2wifi-review-api35 --create-avd

# 复用已启动的 emulator/真机（CI 由 android-emulator-runner 提供设备时）
node scripts/android-smoke.mjs --serial emulator-5554 --skip-build

# 只跑一个场景 / 保留现场排查
node scripts/android-smoke.mjs --avd ble2wifi-review-api35 --create-avd --scenario echo
node scripts/android-smoke.mjs --avd ble2wifi-review-api35 --create-avd --keep-emulator --keep-avd
```

- 脚本行为：默认先执行 `./gradlew -p sdk publish` 与 `./gradlew -p demo assembleDebug`（`--skip-build` 可跳过，直接使用现有 APK）；用本地 `system-images;android-35;default;<abi>`（macOS arm64 为 `arm64-v8a`）创建临时 AVD（**拒绝覆盖已有 AVD**，只删除本次自己创建的 AVD）；无窗口启动 `emulator -no-window -no-audio -no-boot-anim -no-snapshot -gpu swiftshader_indirect`，等待 `sys.boot_completed=1` 与 `pm path android`；安装 APK；每个场景启动全新的临时 WS fixture（generic→8765、gatt-status→8766、echo→8765），`adb reverse`、`am force-stop`、`logcat -c`、`am start -W` 触发 smoke，并轮询 logcat 匹配精确 PASS 摘要与检查数（41 / 9 / `PASS: BLE echo matched`），命中 `FAIL:`、`FATAL EXCEPTION` 或超时则失败并打印 logcat；结束时（含异常/信号）总是停 fixture、移除 reverse、关闭本次启动的 emulator 并删除本次创建的 AVD（`--keep-emulator` 时保留 emulator 及其 AVD）。
- 2026-12-23 实跑（macOS arm64，android-35 default arm64-v8a，`emulator-5554`，脚本退出码 0；`--create-avd` 与 `--serial emulator-5554 --skip-build` 两条路径均通过）：

```text
Android smoke summary (emulator-5554):
  PASS  generic      41 checks  2234 ms
  PASS  gatt-status   9 checks   967 ms
  PASS  echo                    969 ms
[cleanup] AVD ble2wifi-review-api35 deleted; emulator stopped
```

说明：该验证经 Debug Demo 的 Hook 字节码改写 + 真实 Android 运行时，覆盖 GenericSmoke(41 checks)、GattStatusSmoke(9 checks) 与旧 Echo；仍属**模拟器**证据而非真机。设备上的 smoke 结果使用最新 Runtime（CCCD 新语义、8 秒单请求超时均包含在内）。冷启动 AVD 上曾偶发 1 次 GenericSmoke 失败：异步 bond 广播的 BONDED 晚于自动配对重试后的 read 回调，原代码在 read 回调里立即断言两条广播；已修改 `GenericSmokeActivity` 在收到两条广播后再继续（不再依赖广播与 read 回调的相对时序），随后 `--create-avd` 与 `--serial` 均稳定 PASS。

### 4. CI 集成（root 已接入 `.github/workflows/ci.yml`；供核对/调整）

```yaml
# 在现有 android job 中（Linux/ubuntu 或 macOS runner）：
- name: Android runtime unit tests
  working-directory: android
  run: ./gradlew -p sdk :runtime:testReleaseUnitTest --console=plain
- name: Android API surface audit
  run: node scripts/android-api-diff.mjs

# 可选：模拟器 smoke（需要 runner 支持 KVM/HVF；macOS arm64 用 arm64-v8a 镜像，Linux 用 x86_64）
- uses: reactivecircus/android-emulator-runner@v2
  with:
    api-level: 35
    target: default
    arch: arm64-v8a
    profile: pixel_6
    disable-animations: true
    script: node scripts/android-smoke.mjs --skip-build   # 需在该 job 之前已构建 APK；或去掉 --skip-build
```

建议 root 在根 `package.json` 增加脚本（本轮未改 `package.json`）：`"android:test": "cd android && ./gradlew -p sdk :runtime:testReleaseUnitTest"`、`"android:api-diff": "node scripts/android-api-diff.mjs"`、`"android:smoke": "node scripts/android-smoke.mjs"`。同时请同步 `docs/sdk-coverage.md` 中 `setCharacteristicNotification` 旧描述（原为“映射 subscribe（不写 CCCD）”；现为本地置位 + CCCD 触发 subscribe）。

## 宿主 App 接入

1. 在 `settings.gradle` 的 `pluginManagement.repositories` 和 `dependencyResolutionManagement.repositories` 添加 SDK Maven 仓库；参见 [Demo settings.gradle](demo/settings.gradle)。
2. 在 App 模块应用 `id 'dev.ble2wifi.hook' version '0.1.1'`，并添加 `debugImplementation 'dev.ble2wifi:runtime:0.1.1'`。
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
