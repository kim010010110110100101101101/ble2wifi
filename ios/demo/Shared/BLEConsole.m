#import "BLEConsole.h"
#import <CoreBluetooth/CoreBluetooth.h>

NSData *DemoHexData(NSString *text) {
    NSString *digits = [[text componentsSeparatedByCharactersInSet:NSCharacterSet.whitespaceAndNewlineCharacterSet] componentsJoinedByString:@""];
    if (!digits.length || digits.length > 65548 || digits.length % 2) return nil;
    NSCharacterSet *invalid = [[NSCharacterSet characterSetWithCharactersInString:@"0123456789abcdefABCDEF"] invertedSet];
    if ([digits rangeOfCharacterFromSet:invalid].location != NSNotFound) return nil;
    NSMutableData *result = [NSMutableData dataWithCapacity:digits.length / 2];
    for (NSUInteger offset = 0; offset < digits.length; offset += 2) {
        unsigned int number;
        if (![[NSScanner scannerWithString:[digits substringWithRange:NSMakeRange(offset, 2)]] scanHexInt:&number]) return nil;
        uint8_t byte = (uint8_t)number;
        [result appendBytes:&byte length:1];
    }
    return result;
}

NSString *DemoBLEBytes(NSData *data) {
    NSMutableString *hex = [NSMutableString string];
    const uint8_t *bytes = data.bytes;
    for (NSUInteger index = 0; index < MIN(data.length, 128); index++) [hex appendFormat:@"%02X ", bytes[index]];
    if (data.length > 128) [hex appendString:@"…"];
    NSString *utf8 = data.length <= 128 ? [[NSString alloc] initWithData:data encoding:NSUTF8StringEncoding] : nil;
    if (utf8.length && [utf8 rangeOfCharacterFromSet:NSCharacterSet.controlCharacterSet].location == NSNotFound) {
        return [NSString stringWithFormat:@"%lu B · %@· %@", (unsigned long)data.length, hex, utf8];
    }
    return [NSString stringWithFormat:@"%lu B · %@", (unsigned long)data.length, hex];
}

@implementation DemoCharacteristic
- (instancetype)initWithLabel:(NSString *)label properties:(NSUInteger)properties notifying:(BOOL)notifying {
    self = [super init];
    if (self) {
        _label = [label copy];
        _properties = properties;
        _notifying = notifying;
    }
    return self;
}
@end

@interface BLEConsole () <BLEConsoleEvents>
@property (nonatomic, strong) id<DemoBLESession> session;
@property (nonatomic) BOOL usesBridge;
@property (nonatomic, strong) UILabel *status;
@property (nonatomic, strong) UISegmentedControl *tabs;
@property (nonatomic, strong) UITextField *endpoint;
@property (nonatomic, strong) UITextField *token;
@property (nonatomic, strong) UIStackView *devicesPage;
@property (nonatomic, strong) UIStackView *transferPage;
@property (nonatomic, strong) UIStackView *logPage;
@property (nonatomic, strong) UIStackView *deviceList;
@property (nonatomic, strong) UIStackView *channelList;
@property (nonatomic, strong) UILabel *selection;
@property (nonatomic, strong) UISegmentedControl *encoding;
@property (nonatomic, strong) UISegmentedControl *writeType;
@property (nonatomic, strong) UISwitch *fragment;
@property (nonatomic, strong) UITextView *command;
@property (nonatomic, strong) UITextView *output;
@property (nonatomic, strong) NSMutableArray<NSString *> *lines;
@property (nonatomic, strong) NSDateFormatter *clock;
@property (nonatomic, strong) UIButton *scanButton;
@property (nonatomic, strong) UIButton *stopButton;
@property (nonatomic, strong) UIButton *disconnectButton;
@property (nonatomic, strong) UIButton *discoverButton;
@property (nonatomic, strong) UIButton *subscribeButton;
@property (nonatomic, strong) UIButton *readButton;
@property (nonatomic, strong) UIButton *sendButton;
@property (nonatomic, copy, nullable) NSString *selectedChannel;
@end

@implementation BLEConsole
- (instancetype)initWithSession:(id<DemoBLESession>)session title:(NSString *)title usesBridge:(BOOL)usesBridge {
    self = [super init];
    if (self) {
        _session = session;
        _usesBridge = usesBridge;
        _lines = [NSMutableArray array];
        _clock = [[NSDateFormatter alloc] init];
        _clock.dateFormat = @"HH:mm:ss.SSS";
        self.title = title;
    }
    return self;
}

- (UILabel *)label:(NSString *)title style:(UIFontTextStyle)style {
    UILabel *label = [[UILabel alloc] init];
    label.text = title;
    label.font = [UIFont preferredFontForTextStyle:style];
    label.adjustsFontForContentSizeCategory = YES;
    label.numberOfLines = 0;
    return label;
}

- (UIButton *)button:(NSString *)title action:(SEL)action {
    UIButton *button = [UIButton buttonWithType:UIButtonTypeSystem];
    button.backgroundColor = UIColor.secondarySystemGroupedBackgroundColor;
    button.layer.cornerRadius = 8;
    button.titleLabel.font = [UIFont preferredFontForTextStyle:UIFontTextStyleBody];
    button.titleLabel.adjustsFontForContentSizeCategory = YES;
    [button setTitle:title forState:UIControlStateNormal];
    [button addTarget:self action:action forControlEvents:UIControlEventTouchUpInside];
    [button.heightAnchor constraintGreaterThanOrEqualToConstant:44].active = YES;
    return button;
}

- (UIStackView *)column:(NSArray<UIView *> *)items {
    UIStackView *stack = [[UIStackView alloc] initWithArrangedSubviews:items];
    stack.axis = UILayoutConstraintAxisVertical;
    stack.spacing = 8;
    return stack;
}

- (UIStackView *)row:(NSArray<UIView *> *)items {
    UIStackView *row = [[UIStackView alloc] initWithArrangedSubviews:items];
    row.distribution = UIStackViewDistributionFillEqually;
    row.alignment = UIStackViewAlignmentCenter;
    row.spacing = 8;
    return row;
}

- (UITextField *)field:(NSString *)label value:(NSString *)value {
    UITextField *field = [[UITextField alloc] init];
    field.borderStyle = UITextBorderStyleRoundedRect;
    field.font = [UIFont preferredFontForTextStyle:UIFontTextStyleBody];
    field.autocorrectionType = UITextAutocorrectionTypeNo;
    field.autocapitalizationType = UITextAutocapitalizationTypeNone;
    field.accessibilityLabel = label;
    field.placeholder = label;
    field.text = value;
    [field.heightAnchor constraintGreaterThanOrEqualToConstant:44].active = YES;
    return field;
}

- (UITextView *)textView:(NSString *)label height:(CGFloat)height {
    UITextView *view = [[UITextView alloc] init];
    view.font = [UIFont monospacedSystemFontOfSize:13 weight:UIFontWeightRegular];
    view.backgroundColor = UIColor.secondarySystemGroupedBackgroundColor;
    view.layer.cornerRadius = 8;
    view.accessibilityLabel = label;
    view.textContainerInset = UIEdgeInsetsMake(10, 8, 10, 8);
    [view.heightAnchor constraintEqualToConstant:height].active = YES;
    return view;
}

- (void)viewDidLoad {
    [super viewDidLoad];
    self.view.backgroundColor = UIColor.systemGroupedBackgroundColor;
    self.status = [self label:@"" style:UIFontTextStyleSubheadline];
    self.status.textColor = UIColor.secondaryLabelColor;
    self.status.accessibilityIdentifier = @"ble-status";
    self.tabs = [[UISegmentedControl alloc] initWithItems:@[@"设备", @"收发", @"日志"]];
    self.tabs.selectedSegmentIndex = 0;
    [self.tabs addTarget:self action:@selector(showPage) forControlEvents:UIControlEventValueChanged];
    [self buildDevicePage];
    [self buildTransferPage];
    [self buildLogPage];

    UIScrollView *scroll = [[UIScrollView alloc] init];
    scroll.keyboardDismissMode = UIScrollViewKeyboardDismissModeInteractive;
    scroll.translatesAutoresizingMaskIntoConstraints = NO;
    UIStackView *pages = [self column:@[self.status, self.devicesPage, self.transferPage, self.logPage]];
    pages.translatesAutoresizingMaskIntoConstraints = NO;
    [scroll addSubview:pages];
    self.tabs.translatesAutoresizingMaskIntoConstraints = NO;
    [self.view addSubview:self.tabs];
    [self.view addSubview:scroll];
    UILayoutGuide *safe = self.view.safeAreaLayoutGuide;
    [NSLayoutConstraint activateConstraints:@[
        [self.tabs.topAnchor constraintEqualToAnchor:safe.topAnchor constant:8],
        [self.tabs.leadingAnchor constraintEqualToAnchor:safe.leadingAnchor constant:16],
        [self.tabs.trailingAnchor constraintEqualToAnchor:safe.trailingAnchor constant:-16],
        [scroll.topAnchor constraintEqualToAnchor:self.tabs.bottomAnchor constant:8],
        [scroll.bottomAnchor constraintEqualToAnchor:safe.bottomAnchor],
        [scroll.leadingAnchor constraintEqualToAnchor:safe.leadingAnchor],
        [scroll.trailingAnchor constraintEqualToAnchor:safe.trailingAnchor],
        [pages.topAnchor constraintEqualToAnchor:scroll.contentLayoutGuide.topAnchor constant:8],
        [pages.bottomAnchor constraintEqualToAnchor:scroll.contentLayoutGuide.bottomAnchor constant:-16],
        [pages.centerXAnchor constraintEqualToAnchor:scroll.contentLayoutGuide.centerXAnchor],
        [pages.leadingAnchor constraintEqualToAnchor:scroll.contentLayoutGuide.leadingAnchor constant:16],
        [pages.widthAnchor constraintEqualToAnchor:scroll.frameLayoutGuide.widthAnchor constant:-32]
    ]];
    self.session.events = self;
    [self showPage];
    [self consoleUpdated];
}

- (void)buildDevicePage {
    self.devicesPage = [self column:@[]];
    if (self.usesBridge) {
        NSDictionary *environment = NSProcessInfo.processInfo.environment;
        self.endpoint = [self field:@"WebSocket 地址" value:environment[@"BLE2WIFI_DEMO_URL"] ?: @"ws://127.0.0.1:8765/ble"];
        self.endpoint.keyboardType = UIKeyboardTypeURL;
        self.token = [self field:@"Bearer Token（局域网）" value:environment[@"BLE2WIFI_DEMO_TOKEN"] ?: @""];
        self.token.secureTextEntry = YES;
        [self.devicesPage addArrangedSubview:[self label:@"Electron 连接" style:UIFontTextStyleHeadline]];
        [self.devicesPage addArrangedSubview:self.endpoint];
        [self.devicesPage addArrangedSubview:self.token];
        [self.devicesPage addArrangedSubview:[self button:@"重置会话" action:@selector(reset)]];
    }
    self.scanButton = [self button:@"搜索蓝牙" action:@selector(scan)];
    self.stopButton = [self button:@"停止搜索" action:@selector(stop)];
    self.disconnectButton = [self button:@"断开蓝牙" action:@selector(disconnect)];
    self.deviceList = [self column:@[]];
    [self.devicesPage addArrangedSubview:[self row:@[self.scanButton, self.stopButton]]];
    [self.devicesPage addArrangedSubview:self.disconnectButton];
    [self.devicesPage addArrangedSubview:[self label:@"发现的设备 · 点击连接" style:UIFontTextStyleHeadline]];
    [self.devicesPage addArrangedSubview:self.deviceList];
}

- (void)buildTransferPage {
    self.discoverButton = [self button:@"发现服务与特征" action:@selector(discover)];
    self.discoverButton.accessibilityIdentifier = @"discover-services";
    self.channelList = [self column:@[]];
    self.selection = [self label:@"" style:UIFontTextStyleFootnote];
    self.subscribeButton = [self button:@"订阅通知" action:@selector(subscribe)];
    self.subscribeButton.accessibilityIdentifier = @"subscribe";
    self.readButton = [self button:@"读取" action:@selector(read)];
    self.encoding = [[UISegmentedControl alloc] initWithItems:@[@"UTF-8", @"Hex"]];
    self.encoding.selectedSegmentIndex = 0;
    self.writeType = [[UISegmentedControl alloc] initWithItems:@[@"有响应写入", @"无响应写入"]];
    self.writeType.selectedSegmentIndex = 0;
    [self.writeType addTarget:self action:@selector(updateChannelControls) forControlEvents:UIControlEventValueChanged];
    self.command = [self textView:@"发送数据" height:94];
    self.command.autocorrectionType = UITextAutocorrectionTypeNo;
    self.command.autocapitalizationType = UITextAutocapitalizationTypeNone;
    self.command.text = NSProcessInfo.processInfo.environment[@"BLE2WIFI_DEMO_PAYLOAD"] ?: @"BLE2WiFi";
    self.fragment = [[UISwitch alloc] init];
    self.fragment.accessibilityLabel = @"每片 20 字节";
    UIStackView *fragmentRow = [[UIStackView alloc] initWithArrangedSubviews:@[
        [self label:@"VCI · 每片 20 字节" style:UIFontTextStyleBody], self.fragment
    ]];
    fragmentRow.alignment = UIStackViewAlignmentCenter;
    self.sendButton = [self button:@"发送指令" action:@selector(send)];
    self.transferPage = [self column:@[self.discoverButton, self.channelList, self.selection,
        [self row:@[self.subscribeButton, self.readButton]], [self label:@"发送数据" style:UIFontTextStyleHeadline],
        self.encoding, self.command, self.writeType, fragmentRow, self.sendButton]];
}

- (void)buildLogPage {
    self.output = [self textView:@"蓝牙收发日志" height:420];
    self.output.accessibilityIdentifier = @"ble-log";
    self.output.editable = NO;
    self.logPage = [self column:@[[self row:@[[self button:@"复制日志" action:@selector(copyLog)],
        [self button:@"清空日志" action:@selector(clearLog)]]], self.output]];
}

- (void)showPage {
    [self.view endEditing:YES];
    self.devicesPage.hidden = self.tabs.selectedSegmentIndex != 0;
    self.transferPage.hidden = self.tabs.selectedSegmentIndex != 1;
    self.logPage.hidden = self.tabs.selectedSegmentIndex != 2;
    if (!self.logPage.hidden) [self.output scrollRangeToVisible:NSMakeRange(self.output.text.length, 0)];
}

- (void)replaceItems:(UIStackView *)stack labels:(NSArray<NSString *> *)labels empty:(NSString *)empty action:(SEL)action enabled:(BOOL)enabled {
    for (UIView *item in stack.arrangedSubviews) [item removeFromSuperview];
    if (!labels.count) [stack addArrangedSubview:[self label:empty style:UIFontTextStyleFootnote]];
    [labels enumerateObjectsUsingBlock:^(NSString *label, NSUInteger index, BOOL *stop) {
        UIButton *button = [self button:label action:action];
        button.titleLabel.numberOfLines = 2;
        button.tag = index;
        button.enabled = enabled;
        [stack addArrangedSubview:button];
    }];
}

- (NSInteger)channelIndex {
    return [self.session.channels indexOfObjectPassingTest:^BOOL(DemoCharacteristic *channel, NSUInteger index, BOOL *stop) {
        return [channel.label isEqualToString:self.selectedChannel];
    }];
}

- (void)consoleUpdated {
    self.status.text = self.session.status;
    self.scanButton.enabled = !self.session.scanning && !self.session.linked && !self.session.connecting;
    self.stopButton.enabled = self.session.scanning;
    self.disconnectButton.enabled = self.session.linked || self.session.connecting;
    self.discoverButton.enabled = self.session.linked && !self.session.sending;
    self.endpoint.enabled = self.token.enabled = self.scanButton.enabled;
    [self replaceItems:self.deviceList labels:self.session.devices empty:@"暂无设备。请先搜索蓝牙。" action:@selector(connect:) enabled:!self.session.linked && !self.session.connecting];
    NSArray<DemoCharacteristic *> *channels = self.session.channels;
    if (!channels.count) self.selectedChannel = nil;
    NSMutableArray *labels = [NSMutableArray array];
    for (DemoCharacteristic *channel in channels) {
        NSMutableArray *operations = [NSMutableArray array];
        if (channel.properties & CBCharacteristicPropertyRead) [operations addObject:@"读"];
        if (channel.properties & CBCharacteristicPropertyWrite) [operations addObject:@"写"];
        if (channel.properties & CBCharacteristicPropertyWriteWithoutResponse) [operations addObject:@"无响应写"];
        if (channel.properties & (CBCharacteristicPropertyNotify | CBCharacteristicPropertyIndicate)) [operations addObject:channel.notifying ? @"已订阅" : @"通知"];
        [labels addObject:[NSString stringWithFormat:@"%@   %@", channel.label, [operations componentsJoinedByString:@" / "]]];
    }
    [self replaceItems:self.channelList labels:labels empty:@"连接设备后，发现服务与特征。" action:@selector(selectChannel:) enabled:YES];
    [self updateChannelControls];
}

- (void)updateChannelControls {
    NSInteger index = [self channelIndex];
    DemoCharacteristic *channel = index != NSNotFound ? self.session.channels[index] : nil;
    self.selection.text = channel ? [@"已选特征 " stringByAppendingString:channel.label] : @"请选择要操作的特征";
    self.readButton.enabled = (channel.properties & CBCharacteristicPropertyRead) != 0;
    self.subscribeButton.enabled = (channel.properties & (CBCharacteristicPropertyNotify | CBCharacteristicPropertyIndicate)) != 0;
    [self.subscribeButton setTitle:channel.notifying ? @"取消订阅" : @"订阅通知" forState:UIControlStateNormal];
    NSUInteger writeProperty = self.writeType.selectedSegmentIndex == 0 ? CBCharacteristicPropertyWrite : CBCharacteristicPropertyWriteWithoutResponse;
    self.fragment.enabled = !self.session.sending && self.writeType.selectedSegmentIndex == 1 && (channel.properties & writeProperty) != 0;
    self.sendButton.enabled = !self.session.sending && (channel.properties & writeProperty) != 0;
}

- (void)selectChannel:(UIButton *)sender {
    DemoCharacteristic *channel = self.session.channels[sender.tag];
    self.selectedChannel = channel.label;
    if (!(channel.properties & CBCharacteristicPropertyWrite) && (channel.properties & CBCharacteristicPropertyWriteWithoutResponse)) self.writeType.selectedSegmentIndex = 1;
    if (!(channel.properties & CBCharacteristicPropertyWriteWithoutResponse) && (channel.properties & CBCharacteristicPropertyWrite)) self.writeType.selectedSegmentIndex = 0;
    [self updateChannelControls];
}

- (void)scan {
    [self.view endEditing:YES];
    [self.session scanAt:self.endpoint.text ?: @"" token:self.token.text];
}
- (void)stop { [self.session stopScan]; }
- (void)connect:(UIButton *)sender { [self.session connectAtIndex:sender.tag]; }
- (void)disconnect { [self.session disconnect]; }
- (void)discover { [self.session discover]; }
- (void)reset { [self.session reset]; }
- (void)read { [self.session readAtIndex:[self channelIndex]]; }
- (void)subscribe {
    NSInteger index = [self channelIndex];
    if (index != NSNotFound) [self.session subscribeAtIndex:index enabled:!self.session.channels[index].notifying];
}

- (void)send {
    [self.view endEditing:YES];
    NSInteger index = [self channelIndex];
    if (index == NSNotFound) return;
    NSData *data = self.encoding.selectedSegmentIndex == 1 ? DemoHexData(self.command.text) : [self.command.text dataUsingEncoding:NSUTF8StringEncoding];
    if (data.length == 0 || data.length > 32774) {
        [self consoleLog:@"发送失败。请输入有效的 UTF-8 或完整 Hex 字节。"];
        self.tabs.selectedSegmentIndex = 2;
        [self showPage];
        return;
    }
    BOOL acknowledged = self.writeType.selectedSegmentIndex == 0;
    [self.session writeData:data atIndex:index acknowledged:acknowledged fragment:!acknowledged && self.fragment.isOn];
}

- (void)consoleLog:(NSString *)message {
    [self.lines addObject:[NSString stringWithFormat:@"%@  %@", [self.clock stringFromDate:NSDate.date], message]];
    if (self.lines.count > 200) [self.lines removeObjectAtIndex:0];
    self.output.text = [self.lines componentsJoinedByString:@"\n\n"];
    if (!self.logPage.hidden) [self.output scrollRangeToVisible:NSMakeRange(self.output.text.length, 0)];
    NSLog(@"BLEConsole: %@", message);
}
- (void)copyLog { UIPasteboard.generalPasteboard.string = self.output.text; }
- (void)clearLog { [self.lines removeAllObjects]; self.output.text = @""; }
@end
