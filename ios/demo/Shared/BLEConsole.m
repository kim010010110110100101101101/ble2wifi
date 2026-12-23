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

NSString *DemoBLEHex(NSData *data) {
    NSMutableString *hex = [NSMutableString stringWithCapacity:data.length * 3];
    const uint8_t *bytes = data.bytes;
    for (NSUInteger index = 0; index < data.length; index++) {
        if (index > 0) [hex appendString:@" "];
        [hex appendFormat:@"%02X", bytes[index]];
    }
    return hex;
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
@property (nonatomic, copy) NSString *titleKey;
@property (nonatomic, strong) UIBarButtonItem *languageItem;
@property (nonatomic, strong) UILabel *electronHeading;
@property (nonatomic, strong) UILabel *devicesHeading;
@property (nonatomic, strong) UILabel *sendHeading;
@property (nonatomic, strong) UILabel *fragmentLabel;
@property (nonatomic, strong) UIButton *resetButton;
@property (nonatomic, strong) UIButton *logCopyButton;
@property (nonatomic, strong) UIButton *clearButton;
@end

@implementation BLEConsole
- (instancetype)initWithSession:(id<DemoBLESession>)session titleKey:(NSString *)titleKey usesBridge:(BOOL)usesBridge {
    self = [super init];
    if (self) {
        _session = session;
        _usesBridge = usesBridge;
        _titleKey = [titleKey copy];
        _lines = [NSMutableArray array];
        _clock = [[NSDateFormatter alloc] init];
        _clock.dateFormat = @"HH:mm:ss.SSS";
        self.title = [DemoLocalization textForKey:titleKey];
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
    self.tabs = [[UISegmentedControl alloc] initWithItems:@[
        [DemoLocalization textForKey:@"console.tab.devices"],
        [DemoLocalization textForKey:@"console.tab.transfer"],
        [DemoLocalization textForKey:@"console.tab.log"]
    ]];
    self.tabs.selectedSegmentIndex = 0;
    [self.tabs addTarget:self action:@selector(showPage) forControlEvents:UIControlEventValueChanged];
    self.languageItem = [[UIBarButtonItem alloc] initWithTitle:[DemoLocalization textForKey:@"language.button"]
                                                         style:UIBarButtonItemStylePlain
                                                        target:self
                                                        action:@selector(chooseLanguage)];
    self.languageItem.accessibilityIdentifier = @"language";
    self.navigationItem.rightBarButtonItem = self.languageItem;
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
        self.endpoint = [self field:[DemoLocalization textForKey:@"console.endpoint"] value:environment[@"BLE2WIFI_DEMO_URL"] ?: @"ws://127.0.0.1:8765/ble"];
        self.endpoint.keyboardType = UIKeyboardTypeURL;
        self.token = [self field:[DemoLocalization textForKey:@"console.tokenPlaceholder"] value:environment[@"BLE2WIFI_DEMO_TOKEN"] ?: @""];
        self.token.secureTextEntry = YES;
        self.electronHeading = [self label:[DemoLocalization textForKey:@"console.electronHeading"] style:UIFontTextStyleHeadline];
        [self.devicesPage addArrangedSubview:self.electronHeading];
        [self.devicesPage addArrangedSubview:self.endpoint];
        [self.devicesPage addArrangedSubview:self.token];
        self.resetButton = [self button:[DemoLocalization textForKey:@"console.reset"] action:@selector(reset)];
        [self.devicesPage addArrangedSubview:self.resetButton];
    }
    self.scanButton = [self button:[DemoLocalization textForKey:@"console.scan"] action:@selector(scan)];
    self.stopButton = [self button:[DemoLocalization textForKey:@"console.stop"] action:@selector(stop)];
    self.disconnectButton = [self button:[DemoLocalization textForKey:@"console.disconnect"] action:@selector(disconnect)];
    self.deviceList = [self column:@[]];
    [self.devicesPage addArrangedSubview:[self row:@[self.scanButton, self.stopButton]]];
    [self.devicesPage addArrangedSubview:self.disconnectButton];
    self.devicesHeading = [self label:[DemoLocalization textForKey:@"console.devicesHeading"] style:UIFontTextStyleHeadline];
    [self.devicesPage addArrangedSubview:self.devicesHeading];
    [self.devicesPage addArrangedSubview:self.deviceList];
}

- (void)buildTransferPage {
    self.discoverButton = [self button:[DemoLocalization textForKey:@"console.discover"] action:@selector(discover)];
    self.discoverButton.accessibilityIdentifier = @"discover-services";
    self.channelList = [self column:@[]];
    self.selection = [self label:@"" style:UIFontTextStyleFootnote];
    self.subscribeButton = [self button:[DemoLocalization textForKey:@"console.subscribe"] action:@selector(subscribe)];
    self.subscribeButton.accessibilityIdentifier = @"subscribe";
    self.readButton = [self button:[DemoLocalization textForKey:@"console.read"] action:@selector(read)];
    self.encoding = [[UISegmentedControl alloc] initWithItems:@[@"UTF-8", @"Hex", @"UTF-8 + CR"]];
    self.encoding.selectedSegmentIndex = 0;
    self.writeType = [[UISegmentedControl alloc] initWithItems:@[
        [DemoLocalization textForKey:@"console.writeWithResponse"],
        [DemoLocalization textForKey:@"console.writeWithoutResponse"]
    ]];
    self.writeType.selectedSegmentIndex = 0;
    [self.writeType addTarget:self action:@selector(updateChannelControls) forControlEvents:UIControlEventValueChanged];
    self.command = [self textView:[DemoLocalization textForKey:@"console.commandLabel"] height:94];
    self.command.autocorrectionType = UITextAutocorrectionTypeNo;
    self.command.autocapitalizationType = UITextAutocapitalizationTypeNone;
    self.command.text = NSProcessInfo.processInfo.environment[@"BLE2WIFI_DEMO_PAYLOAD"] ?: @"BLE2WiFi";
    self.fragment = [[UISwitch alloc] init];
    self.fragment.accessibilityLabel = [DemoLocalization textForKey:@"console.fragment"];
    self.fragmentLabel = [self label:[DemoLocalization textForKey:@"console.fragment"] style:UIFontTextStyleBody];
    UIStackView *fragmentRow = [[UIStackView alloc] initWithArrangedSubviews:@[
        self.fragmentLabel, self.fragment
    ]];
    fragmentRow.alignment = UIStackViewAlignmentCenter;
    self.sendButton = [self button:[DemoLocalization textForKey:@"console.send"] action:@selector(send)];
    self.sendHeading = [self label:[DemoLocalization textForKey:@"console.commandLabel"] style:UIFontTextStyleHeadline];
    self.transferPage = [self column:@[self.discoverButton, self.channelList, self.selection,
        [self row:@[self.subscribeButton, self.readButton]], self.sendHeading,
        self.encoding, self.command, self.writeType, fragmentRow, self.sendButton]];
}

- (void)buildLogPage {
    self.output = [self textView:[DemoLocalization textForKey:@"console.logLabel"] height:420];
    self.output.accessibilityIdentifier = @"ble-log";
    self.output.editable = NO;
    self.logCopyButton = [self button:[DemoLocalization textForKey:@"console.copyLog"] action:@selector(copyLog)];
    self.clearButton = [self button:[DemoLocalization textForKey:@"console.clearLog"] action:@selector(clearLog)];
    self.logPage = [self column:@[[self row:@[self.logCopyButton, self.clearButton]], self.output]];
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
    [self replaceItems:self.deviceList labels:self.session.devices
        empty:[DemoLocalization textForKey:@"console.emptyDevices"]
        action:@selector(connect:) enabled:!self.session.linked && !self.session.connecting];
    NSArray<DemoCharacteristic *> *channels = self.session.channels;
    if (!channels.count) self.selectedChannel = nil;
    NSMutableArray *labels = [NSMutableArray array];
    for (DemoCharacteristic *channel in channels) {
        NSMutableArray *operations = [NSMutableArray array];
        if (channel.properties & CBCharacteristicPropertyRead) [operations addObject:[DemoLocalization textForKey:@"console.op.read"]];
        if (channel.properties & CBCharacteristicPropertyWrite) [operations addObject:[DemoLocalization textForKey:@"console.op.write"]];
        if (channel.properties & CBCharacteristicPropertyWriteWithoutResponse) [operations addObject:[DemoLocalization textForKey:@"console.op.writeWithoutResponse"]];
        if (channel.properties & (CBCharacteristicPropertyNotify | CBCharacteristicPropertyIndicate)) {
            [operations addObject:[DemoLocalization textForKey:channel.notifying ? @"console.op.subscribed" : @"console.op.notify"]];
        }
        [labels addObject:[NSString stringWithFormat:@"%@   %@", channel.label, [operations componentsJoinedByString:@" / "]]];
    }
    [self replaceItems:self.channelList labels:labels
        empty:[DemoLocalization textForKey:@"console.emptyChannels"]
        action:@selector(selectChannel:) enabled:YES];
    [self updateChannelControls];
}

- (void)updateChannelControls {
    NSInteger index = [self channelIndex];
    DemoCharacteristic *channel = index != NSNotFound ? self.session.channels[index] : nil;
    self.selection.text = channel
        ? [DemoLocalization textForKey:@"console.selectedCharacteristic" arguments:@{@"name": channel.label}]
        : [DemoLocalization textForKey:@"console.noSelection"];
    self.readButton.enabled = (channel.properties & CBCharacteristicPropertyRead) != 0;
    self.subscribeButton.enabled = (channel.properties & (CBCharacteristicPropertyNotify | CBCharacteristicPropertyIndicate)) != 0;
    NSString *subscribeKey = channel.notifying ? @"console.unsubscribe" : @"console.subscribe";
    [self.subscribeButton setTitle:[DemoLocalization textForKey:subscribeKey] forState:UIControlStateNormal];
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
    NSInteger encoding = self.encoding.selectedSegmentIndex;
    NSString *command = self.command.text;
    if (encoding == 2) {
        command = [command stringByTrimmingCharactersInSet:NSCharacterSet.newlineCharacterSet];
        if (command.length) command = [command stringByAppendingString:@"\r"];
    }
    NSData *data = encoding == 1 ? DemoHexData(command) : [command dataUsingEncoding:NSUTF8StringEncoding];
    if (data.length == 0 || data.length > 32774) {
        [self consoleLog:[DemoLocalization textForKey:@"console.invalidSend"]];
        self.tabs.selectedSegmentIndex = 2;
        [self showPage];
        return;
    }
    BOOL acknowledged = self.writeType.selectedSegmentIndex == 0;
    [self.session writeData:data atIndex:index acknowledged:acknowledged fragment:!acknowledged && self.fragment.isOn];
}

- (void)applyLocalization {
    self.title = [DemoLocalization textForKey:self.titleKey];
    self.languageItem.title = [DemoLocalization textForKey:@"language.button"];
    NSArray<NSString *> *tabKeys = @[@"console.tab.devices", @"console.tab.transfer", @"console.tab.log"];
    for (NSUInteger index = 0; index < tabKeys.count; index++) {
        [self.tabs setTitle:[DemoLocalization textForKey:tabKeys[index]] forSegmentAtIndex:index];
    }
    self.endpoint.placeholder = [DemoLocalization textForKey:@"console.endpoint"];
    self.endpoint.accessibilityLabel = [DemoLocalization textForKey:@"console.endpoint"];
    self.token.placeholder = [DemoLocalization textForKey:@"console.tokenPlaceholder"];
    self.token.accessibilityLabel = [DemoLocalization textForKey:@"console.tokenAccessibility"];
    self.electronHeading.text = [DemoLocalization textForKey:@"console.electronHeading"];
    self.devicesHeading.text = [DemoLocalization textForKey:@"console.devicesHeading"];
    self.sendHeading.text = [DemoLocalization textForKey:@"console.commandLabel"];
    self.fragmentLabel.text = [DemoLocalization textForKey:@"console.fragment"];
    self.fragment.accessibilityLabel = [DemoLocalization textForKey:@"console.fragment"];
    self.command.accessibilityLabel = [DemoLocalization textForKey:@"console.commandLabel"];
    self.output.accessibilityLabel = [DemoLocalization textForKey:@"console.logLabel"];
    [self.resetButton setTitle:[DemoLocalization textForKey:@"console.reset"] forState:UIControlStateNormal];
    [self.scanButton setTitle:[DemoLocalization textForKey:@"console.scan"] forState:UIControlStateNormal];
    [self.stopButton setTitle:[DemoLocalization textForKey:@"console.stop"] forState:UIControlStateNormal];
    [self.disconnectButton setTitle:[DemoLocalization textForKey:@"console.disconnect"] forState:UIControlStateNormal];
    [self.discoverButton setTitle:[DemoLocalization textForKey:@"console.discover"] forState:UIControlStateNormal];
    [self.readButton setTitle:[DemoLocalization textForKey:@"console.read"] forState:UIControlStateNormal];
    [self.sendButton setTitle:[DemoLocalization textForKey:@"console.send"] forState:UIControlStateNormal];
    [self.logCopyButton setTitle:[DemoLocalization textForKey:@"console.copyLog"] forState:UIControlStateNormal];
    [self.clearButton setTitle:[DemoLocalization textForKey:@"console.clearLog"] forState:UIControlStateNormal];
    [self.writeType setTitle:[DemoLocalization textForKey:@"console.writeWithResponse"] forSegmentAtIndex:0];
    [self.writeType setTitle:[DemoLocalization textForKey:@"console.writeWithoutResponse"] forSegmentAtIndex:1];
    [self consoleUpdated];
}

- (void)chooseLanguage {
    UIAlertController *sheet = [UIAlertController alertControllerWithTitle:[DemoLocalization textForKey:@"language.title"]
                                                                   message:nil
                                                            preferredStyle:UIAlertControllerStyleAlert];
    __weak typeof(self) weakSelf = self;
    [sheet addAction:[UIAlertAction actionWithTitle:[DemoLocalization displayNameForLanguage:DemoLanguageEnglish]
                                              style:UIAlertActionStyleDefault
                                            handler:^(UIAlertAction *action) { [weakSelf selectLanguage:DemoLanguageEnglish]; }]];
    [sheet addAction:[UIAlertAction actionWithTitle:[DemoLocalization displayNameForLanguage:DemoLanguageSimplifiedChinese]
                                              style:UIAlertActionStyleDefault
                                            handler:^(UIAlertAction *action) { [weakSelf selectLanguage:DemoLanguageSimplifiedChinese]; }]];
    [sheet addAction:[UIAlertAction actionWithTitle:[DemoLocalization textForKey:@"language.followSystem"]
                                              style:UIAlertActionStyleDefault
                                            handler:^(UIAlertAction *action) { [weakSelf followSystemLanguage]; }]];
    [sheet addAction:[UIAlertAction actionWithTitle:[DemoLocalization textForKey:@"language.cancel"]
                                              style:UIAlertActionStyleCancel
                                            handler:nil]];
    [self presentViewController:sheet animated:YES completion:nil];
}

- (void)selectLanguage:(NSString *)language {
    [DemoLocalization setLanguage:language];
    [self applyLocalization];
}

- (void)followSystemLanguage {
    [DemoLocalization useSystemLanguage];
    [self applyLocalization];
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
