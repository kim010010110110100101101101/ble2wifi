#import "DemoLocalization.h"

NSString * const DemoLanguageEnglish = @"en";
NSString * const DemoLanguageSimplifiedChinese = @"zh-Hans";
NSString * const DemoLocalizationLanguageKey = @"BLE2WiFi.demo.language";

// The two catalogs are embedded on purpose so the Demo needs no .lproj resources.
// Keys must match in both tables; verify-localization.mjs checks this.

// NOTE: the Chinese table is the only place in ios/demo sources that may contain
// Chinese UI text. Keep it in sync with the English table.

static NSDictionary<NSString *, NSString *> *DemoEnglishStrings(void) {
    static NSDictionary<NSString *, NSString *> *strings;
    static dispatch_once_t onceToken;
    dispatch_once(&onceToken, ^{
        strings = @{
            // BEGIN en strings
            @"console.title.swift": @"Swift BLE Console",
            @"console.title.objc": @"Objective-C BLE Console",
            @"console.tab.devices": @"Devices",
            @"console.tab.transfer": @"Send/Receive",
            @"console.tab.log": @"Log",
            @"console.endpoint": @"WebSocket endpoint",
            @"console.tokenPlaceholder": @"Bearer token (LAN only)",
            @"console.tokenAccessibility": @"Bearer token",
            @"console.electronHeading": @"Electron connection",
            @"console.reset": @"Reset session",
            @"console.scan": @"Search Bluetooth",
            @"console.stop": @"Stop scan",
            @"console.disconnect": @"Disconnect",
            @"console.devicesHeading": @"Devices · tap to connect",
            @"console.discover": @"Discover services and characteristics",
            @"console.subscribe": @"Subscribe",
            @"console.unsubscribe": @"Unsubscribe",
            @"console.read": @"Read",
            @"console.writeWithResponse": @"Write with response",
            @"console.writeWithoutResponse": @"Write without response",
            @"console.commandLabel": @"Send data",
            @"console.fragment": @"20 bytes per fragment",
            @"console.send": @"Send command",
            @"console.logLabel": @"BLE traffic log",
            @"console.copyLog": @"Copy log",
            @"console.clearLog": @"Clear log",
            @"console.emptyDevices": @"No devices yet. Search for Bluetooth devices first.",
            @"console.emptyChannels": @"Connect to a device, then discover services and characteristics.",
            @"console.op.read": @"Read",
            @"console.op.write": @"Write",
            @"console.op.writeWithoutResponse": @"Write w/o response",
            @"console.op.subscribed": @"Subscribed",
            @"console.op.notify": @"Notify",
            @"console.selectedCharacteristic": @"Selected characteristic: {name}",
            @"console.noSelection": @"Select a characteristic to operate on",
            @"console.invalidSend": @"Send failed. Enter valid UTF-8 text or complete Hex bytes.",
            @"language.button": @"Language",
            @"language.title": @"Language",
            @"language.followSystem": @"Follow System",
            @"language.cancel": @"Cancel",
            @"status.ready": @"Ready",
            @"status.startingScan": @"Starting scan…",
            @"status.scanStoppedNone": @"Scan stopped. No devices found.",
            @"status.scanStoppedFound": @"Scan stopped. {count} device(s) found.",
            @"status.connecting": @"Connecting to {name}…",
            @"status.connectTimeout": @"Connection timed out. Search again.",
            @"status.disconnecting": @"Disconnecting…",
            @"status.disconnectTimeout": @"Disconnect timed out. Session reset.",
            @"status.sessionReset": @"Session reset",
            @"status.scanning": @"Scanning for Bluetooth devices…",
            @"status.notReady": @"Bluetooth or WebSocket not ready ({state})",
            @"status.connected": @"Connected to {name}",
            @"status.disconnected": @"Bluetooth disconnected",
            @"status.discoveredCharacteristics": @"Discovered {count} characteristic(s)",
            @"status.discoveringServices": @"Discovering services",
            @"device.unnamed": @"Unnamed device",
            @"device.cell": @"{name} · {rssi} dBm",
            @"error.connectionFailed": @"Bluetooth connection failed",
            @"error.noServices": @"No services found",
            @"error.fragmentRequiresNoResponse": @"20-byte fragmentation requires write without response",
            @"error.writeExceedsLimit": @"Write exceeds the {limit}-byte limit",
            @"error.writeAckTimeout": @"Write acknowledgement timed out",
            @"error.sendTimeout": @"Send timed out",
            @"error.invalidEndpoint": @"Invalid WebSocket endpoint",
            @"log.sendCompleteWithoutResponse": @"Send complete (write without response)",
            @"log.foundDevice": @"Found {label} · {id}",
            @"log.subscribed": @"Subscribed {characteristic}",
            @"log.unsubscribed": @"Unsubscribed {characteristic}",
            @"log.writeAcknowledged": @"Write acknowledged {characteristic}",
            @"demo.wsEndpointLabel": @"WS endpoint",
            @"demo.vciRequestHex": @"VCI request Hex",
            @"demo.expectedVciResponseHex": @"Expected VCI response Hex",
            @"demo.runVciTest": @"Run VCI test",
            @"demo.state.running": @"Running",
            @"demo.testTrace": @"Test trace",
            @"demo.hexPairError": @"Enter complete Hex byte pairs for both VCI fields",
            @"vci.roundTrip": @"VCI round trip",
            @"vci.notificationMatched": @"VCI notification matched",
            @"vci.success.summary": @"{name} ({exchanges} exchanges, {sessions} sessions)",
            @"vci.error.scenarioNotFound": @"Diagnostic scenario not found",
            @"vci.error.invalidDiagnosticBytes": @"Invalid diagnostic bytes for {name}",
            @"vci.error.timedOut": @"Test timed out",
            @"vci.error.centralNotReady": @"Central not ready ({state}); check the simulator or Bluetooth",
            @"vci.error.notifyCharacteristicNotFound": @"Notify characteristic {uuid} not found",
            @"vci.error.serviceNotFound": @"Service {uuid} not found",
            @"vci.error.characteristicNotFound": @"Characteristic {uuid} not found",
            @"vci.error.requiredProperties": @"VCI requires FFF2 write without response and FFF1 notify",
            @"vci.error.requiredPropertiesUnavailable": @"Required write and notify properties are unavailable",
            @"vci.error.connectionFailed": @"Connection failed",
            @"vci.error.unexpectedDisconnect": @"Unexpected disconnect",
            @"vci.error.subscriptionFailed": @"Subscription failed",
            @"vci.error.writeCharacteristicMissing": @"Write characteristic missing",
            @"vci.error.invalidFragment": @"Invalid VCI notification fragment",
            @"vci.error.readbackMismatch": @"Characteristic readback does not match",
            @"vci.error.notificationOffset": @"VCI notification does not match at fragment offset {offset}",
            @"vci.error.configurationFailed": @"WebSocket configuration failed",
            @"vci.trace.waitingForCentral": @"Waiting for central",
            @"vci.trace.scanSession": @"Scan  {service} · session {index}/{total}",
            @"vci.trace.scan": @"Scan  {service}",
            @"vci.trace.found": @"Found  {name} [{rssi} dBm]",
            @"vci.trace.mac": @"MAC  {address}",
            @"vci.trace.connected": @"Connected",
            @"vci.trace.disconnected": @"Disconnected",
            @"vci.trace.service": @"Service  {uuid}",
            @"vci.trace.characteristics": @"Characteristics  {write} write / {notify} notify",
            @"vci.trace.subscribed": @"Subscribed",
            @"vci.trace.write": @"Write  {write} · {bytes} B / {fragments} fragments",
            @"vci.trace.readMatched": @"Read matched  {uuid} · {bytes} B",
            @"vci.trace.notificationMatched": @"Notification matched  {uuid} · {bytes} B",
            // END en strings
        };
    });
    return strings;
}

static NSDictionary<NSString *, NSString *> *DemoSimplifiedChineseStrings(void) {
    static NSDictionary<NSString *, NSString *> *strings;
    static dispatch_once_t onceToken;
    dispatch_once(&onceToken, ^{
        strings = @{
            // BEGIN zh-Hans strings
            @"console.title.swift": @"Swift 蓝牙联调",
            @"console.title.objc": @"Objective-C 蓝牙联调",
            @"console.tab.devices": @"设备",
            @"console.tab.transfer": @"收发",
            @"console.tab.log": @"日志",
            @"console.endpoint": @"WebSocket 地址",
            @"console.tokenPlaceholder": @"Bearer Token（局域网）",
            @"console.tokenAccessibility": @"Bearer Token",
            @"console.electronHeading": @"Electron 连接",
            @"console.reset": @"重置会话",
            @"console.scan": @"搜索蓝牙",
            @"console.stop": @"停止搜索",
            @"console.disconnect": @"断开蓝牙",
            @"console.devicesHeading": @"发现的设备 · 点击连接",
            @"console.discover": @"发现服务与特征",
            @"console.subscribe": @"订阅通知",
            @"console.unsubscribe": @"取消订阅",
            @"console.read": @"读取",
            @"console.writeWithResponse": @"有响应写入",
            @"console.writeWithoutResponse": @"无响应写入",
            @"console.commandLabel": @"发送数据",
            @"console.fragment": @"每片 20 字节",
            @"console.send": @"发送指令",
            @"console.logLabel": @"蓝牙收发日志",
            @"console.copyLog": @"复制日志",
            @"console.clearLog": @"清空日志",
            @"console.emptyDevices": @"暂无设备。请先搜索蓝牙。",
            @"console.emptyChannels": @"连接设备后，发现服务与特征。",
            @"console.op.read": @"读",
            @"console.op.write": @"写",
            @"console.op.writeWithoutResponse": @"无响应写",
            @"console.op.subscribed": @"已订阅",
            @"console.op.notify": @"通知",
            @"console.selectedCharacteristic": @"已选特征：{name}",
            @"console.noSelection": @"请选择要操作的特征",
            @"console.invalidSend": @"发送失败。请输入有效的 UTF-8 或完整 Hex 字节。",
            @"language.button": @"语言",
            @"language.title": @"语言",
            @"language.followSystem": @"跟随系统",
            @"language.cancel": @"取消",
            @"status.ready": @"就绪",
            @"status.startingScan": @"正在启动搜索…",
            @"status.scanStoppedNone": @"搜索已停止，未发现设备",
            @"status.scanStoppedFound": @"搜索已停止，发现 {count} 台设备",
            @"status.connecting": @"正在连接 {name}…",
            @"status.connectTimeout": @"连接超时，请重新搜索",
            @"status.disconnecting": @"正在断开…",
            @"status.disconnectTimeout": @"断开超时，会话已重置",
            @"status.sessionReset": @"会话已重置",
            @"status.scanning": @"正在搜索蓝牙…",
            @"status.notReady": @"蓝牙或 WebSocket 未就绪（{state}）",
            @"status.connected": @"已连接 {name}",
            @"status.disconnected": @"蓝牙已断开",
            @"status.discoveredCharacteristics": @"已发现 {count} 个特征",
            @"status.discoveringServices": @"正在发现服务",
            @"device.unnamed": @"未命名设备",
            @"device.cell": @"{name} · {rssi} dBm",
            @"error.connectionFailed": @"蓝牙连接失败",
            @"error.noServices": @"未发现服务",
            @"error.fragmentRequiresNoResponse": @"20 字节分片需要无响应写入",
            @"error.writeExceedsLimit": @"写入超出 {limit} 字节上限",
            @"error.writeAckTimeout": @"写入确认超时",
            @"error.sendTimeout": @"发送超时",
            @"error.invalidEndpoint": @"WebSocket 地址无效",
            @"log.sendCompleteWithoutResponse": @"发送完成（无响应写入）",
            @"log.foundDevice": @"发现 {label} · {id}",
            @"log.subscribed": @"已订阅 {characteristic}",
            @"log.unsubscribed": @"已取消订阅 {characteristic}",
            @"log.writeAcknowledged": @"写入已确认 {characteristic}",
            @"demo.wsEndpointLabel": @"WS 端点",
            @"demo.vciRequestHex": @"VCI 请求 Hex",
            @"demo.expectedVciResponseHex": @"预期 VCI 响应 Hex",
            @"demo.runVciTest": @"运行 VCI 测试",
            @"demo.state.running": @"运行中",
            @"demo.testTrace": @"测试轨迹",
            @"demo.hexPairError": @"请输入两个 VCI 字段的完整 Hex 字节对",
            @"vci.roundTrip": @"VCI 往返",
            @"vci.notificationMatched": @"VCI 通知已匹配",
            @"vci.success.summary": @"{name} ({exchanges} 次交互，{sessions} 个会话)",
            @"vci.error.scenarioNotFound": @"未找到诊断场景",
            @"vci.error.invalidDiagnosticBytes": @"{name} 的诊断字节无效",
            @"vci.error.timedOut": @"测试超时",
            @"vci.error.centralNotReady": @"蓝牙中枢未就绪（{state}）；请检查模拟器或蓝牙",
            @"vci.error.notifyCharacteristicNotFound": @"未找到通知特征 {uuid}",
            @"vci.error.serviceNotFound": @"未找到服务 {uuid}",
            @"vci.error.characteristicNotFound": @"未找到特征 {uuid}",
            @"vci.error.requiredProperties": @"VCI 需要 FFF2 无响应写入与 FFF1 通知",
            @"vci.error.requiredPropertiesUnavailable": @"缺少必需的写入与通知属性",
            @"vci.error.connectionFailed": @"连接失败",
            @"vci.error.unexpectedDisconnect": @"意外断开",
            @"vci.error.subscriptionFailed": @"订阅失败",
            @"vci.error.writeCharacteristicMissing": @"缺少写入特征",
            @"vci.error.invalidFragment": @"VCI 通知分片无效",
            @"vci.error.readbackMismatch": @"特征回读不匹配",
            @"vci.error.notificationOffset": @"VCI 通知在分片偏移 {offset} 处不匹配",
            @"vci.error.configurationFailed": @"WebSocket 配置失败",
            @"vci.trace.waitingForCentral": @"等待蓝牙中枢",
            @"vci.trace.scanSession": @"扫描  {service} · 会话 {index}/{total}",
            @"vci.trace.scan": @"扫描  {service}",
            @"vci.trace.found": @"发现  {name} [{rssi} dBm]",
            @"vci.trace.mac": @"MAC  {address}",
            @"vci.trace.connected": @"已连接",
            @"vci.trace.disconnected": @"已断开",
            @"vci.trace.service": @"服务  {uuid}",
            @"vci.trace.characteristics": @"特征  {write} 写 / {notify} 通知",
            @"vci.trace.subscribed": @"已订阅",
            @"vci.trace.write": @"写入  {write} · {bytes} B / {fragments} 片",
            @"vci.trace.readMatched": @"回读匹配  {uuid} · {bytes} B",
            @"vci.trace.notificationMatched": @"通知匹配  {uuid} · {bytes} B",
            // END zh-Hans strings
        };
    });
    return strings;
}

static BOOL DemoIsSimplifiedChinese(void) {
    return [[DemoLocalization language] isEqualToString:DemoLanguageSimplifiedChinese];
}

@implementation DemoLocalization

+ (NSString *)language {
    NSString *selected = [[NSUserDefaults standardUserDefaults] stringForKey:DemoLocalizationLanguageKey];
    if ([selected isEqualToString:DemoLanguageEnglish] || [selected isEqualToString:DemoLanguageSimplifiedChinese]) {
        return selected;
    }
    return [self systemLanguage];
}

+ (NSString *)systemLanguage {
    NSString *preferred = [NSLocale preferredLanguages].firstObject;
    if (preferred.length && [[preferred lowercaseString] hasPrefix:@"zh"]) {
        return DemoLanguageSimplifiedChinese;
    }
    return DemoLanguageEnglish;
}

+ (void)setLanguage:(NSString *)language {
    if (![language isEqualToString:DemoLanguageEnglish] && ![language isEqualToString:DemoLanguageSimplifiedChinese]) return;
    [[NSUserDefaults standardUserDefaults] setObject:language forKey:DemoLocalizationLanguageKey];
}

+ (void)useSystemLanguage {
    [[NSUserDefaults standardUserDefaults] removeObjectForKey:DemoLocalizationLanguageKey];
}

+ (BOOL)usesSystemLanguage {
    NSString *selected = [[NSUserDefaults standardUserDefaults] stringForKey:DemoLocalizationLanguageKey];
    return ![selected isEqualToString:DemoLanguageEnglish] && ![selected isEqualToString:DemoLanguageSimplifiedChinese];
}

+ (NSString *)textForKey:(NSString *)key {
    if (key.length == 0) return @"";
    NSString *localized = DemoIsSimplifiedChinese() ? DemoSimplifiedChineseStrings()[key] : nil;
    if (localized) return localized;
    return DemoEnglishStrings()[key] ?: key;
}

+ (NSString *)textForKey:(NSString *)key arguments:(NSDictionary<NSString *, NSString *> *)arguments {
    NSString *template = [self textForKey:key];
    if (arguments.count == 0 || template.length == 0) return template;
    // Single-pass {token} substitution so values are never re-expanded as templates.
    NSMutableString *output = [NSMutableString stringWithCapacity:template.length + 32];
    NSUInteger index = 0;
    NSUInteger length = template.length;
    while (index < length) {
        unichar character = [template characterAtIndex:index];
        if (character == '{') {
            NSRange close = [template rangeOfString:@"}" options:0 range:NSMakeRange(index + 1, length - index - 1)];
            if (close.location != NSNotFound) {
                NSString *name = [template substringWithRange:NSMakeRange(index + 1, close.location - index - 1)];
                NSString *value = arguments[name];
                if (value) {
                    [output appendString:value];
                    index = NSMaxRange(close);
                    continue;
                }
            }
        }
        [output appendFormat:@"%C", character];
        index += 1;
    }
    return output;
}

+ (NSString *)displayNameForLanguage:(NSString *)language {
    if ([language isEqualToString:DemoLanguageSimplifiedChinese]) return @"\u7B80\u4F53\u4E2D\u6587";
    return @"English";
}

@end
