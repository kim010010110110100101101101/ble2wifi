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
