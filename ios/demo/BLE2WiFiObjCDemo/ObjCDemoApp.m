#import <UIKit/UIKit.h>
#import "ObjCVCIRun.h"
#import "ObjCBLESession.h"
#import "../Shared/DemoLocalization.h"

@interface ObjCDemoViewController : UIViewController
@property (nonatomic, strong) UITextField *endpoint;
@property (nonatomic, strong) UITextField *token;
@property (nonatomic, strong) UITextField *payload;
@property (nonatomic, strong) UITextField *expected;
@property (nonatomic, strong) UILabel *state;
@property (nonatomic, strong) UITextView *output;
@property (nonatomic, strong) UIButton *runButton;
@property (nonatomic, strong) ObjCVCIRun *activeRun;
@property (nonatomic) BOOL started;
@end

@implementation ObjCDemoViewController

- (void)viewDidLoad {
    [super viewDidLoad];
    self.view.backgroundColor = UIColor.systemBackgroundColor;
    UILabel *title = [self label:@"BLE2WiFi"];
    title.font = [UIFont boldSystemFontOfSize:24];
#if BLE2WIFI
    UILabel *subtitle = [self label:@"Objective-C / CocoaPods"];
#else
    UILabel *subtitle = [self label:@"Objective-C / Core Bluetooth"];
#endif
    subtitle.textColor = UIColor.secondaryLabelColor;
    NSString *address = NSProcessInfo.processInfo.environment[@"BLE2WIFI_DEMO_URL"] ?: @"ws://127.0.0.1:8765/ble";
    self.endpoint = [self field:address accessibility:[DemoLocalization textForKey:@"console.endpoint"]];
    self.endpoint.keyboardType = UIKeyboardTypeURL;
#if BLE2WIFI
    self.token = [self field:NSProcessInfo.processInfo.environment[@"BLE2WIFI_DEMO_TOKEN"] ?: @"" accessibility:[DemoLocalization textForKey:@"console.tokenAccessibility"]];
    self.token.placeholder = [DemoLocalization textForKey:@"console.tokenPlaceholder"];
    self.token.secureTextEntry = YES;
#else
    self.endpoint.enabled = NO;
#endif
    self.payload = [self field:NSProcessInfo.processInfo.environment[@"BLE2WIFI_DEMO_PAYLOAD"] ?: @"" accessibility:[DemoLocalization textForKey:@"demo.vciRequestHex"]];
    self.payload.placeholder = [DemoLocalization textForKey:@"demo.vciRequestHex"];
    self.expected = [self field:NSProcessInfo.processInfo.environment[@"BLE2WIFI_DEMO_EXPECTED"] ?: @"" accessibility:[DemoLocalization textForKey:@"demo.expectedVciResponseHex"]];
    self.expected.placeholder = [DemoLocalization textForKey:@"demo.expectedVciResponseHex"];
    self.runButton = [UIButton buttonWithType:UIButtonTypeSystem];
    [self.runButton setTitle:[DemoLocalization textForKey:@"demo.runVciTest"] forState:UIControlStateNormal];
    self.runButton.titleLabel.font = [UIFont preferredFontForTextStyle:UIFontTextStyleHeadline];
    [self.runButton addTarget:self action:@selector(runVCI) forControlEvents:UIControlEventTouchUpInside];
    self.state = [self label:[DemoLocalization textForKey:@"status.ready"]];
    self.state.font = [UIFont preferredFontForTextStyle:UIFontTextStyleHeadline];
    self.state.textColor = UIColor.secondaryLabelColor;
    self.output = [[UITextView alloc] init];
    self.output.editable = NO;
    self.output.text = @"";
    self.output.font = [UIFont monospacedSystemFontOfSize:13 weight:UIFontWeightRegular];
    self.output.textColor = UIColor.labelColor;
    self.output.backgroundColor = UIColor.secondarySystemBackgroundColor;
    self.output.textContainerInset = UIEdgeInsetsMake(12, 10, 12, 10);
    self.output.layer.cornerRadius = 8;
    self.output.accessibilityLabel = [DemoLocalization textForKey:@"demo.testTrace"];

    UIStackView *stack = [[UIStackView alloc] initWithArrangedSubviews:@[
        title, subtitle, [self label:[DemoLocalization textForKey:@"demo.wsEndpointLabel"]], self.endpoint,
        self.payload, self.expected, self.runButton, self.state, self.output
    ]];
    stack.axis = UILayoutConstraintAxisVertical;
    stack.spacing = 8;
    [stack setCustomSpacing:22 afterView:subtitle];
    [stack setCustomSpacing:16 afterView:self.expected];
    stack.translatesAutoresizingMaskIntoConstraints = NO;
#if BLE2WIFI
    [stack insertArrangedSubview:self.token atIndex:4];
    [self.token.heightAnchor constraintGreaterThanOrEqualToConstant:44].active = YES;
#endif
    [self.view addSubview:stack];
    UILayoutGuide *safe = self.view.safeAreaLayoutGuide;
    [NSLayoutConstraint activateConstraints:@[
        [stack.topAnchor constraintEqualToAnchor:safe.topAnchor constant:20],
        [stack.leadingAnchor constraintEqualToAnchor:safe.leadingAnchor constant:20],
        [stack.trailingAnchor constraintEqualToAnchor:safe.trailingAnchor constant:-20],
        [stack.bottomAnchor constraintEqualToAnchor:safe.bottomAnchor constant:-20],
        [self.endpoint.heightAnchor constraintGreaterThanOrEqualToConstant:44],
        [self.payload.heightAnchor constraintGreaterThanOrEqualToConstant:44],
        [self.expected.heightAnchor constraintGreaterThanOrEqualToConstant:44],
        [self.runButton.heightAnchor constraintGreaterThanOrEqualToConstant:44]
    ]];
}

- (void)viewDidAppear:(BOOL)animated {
    [super viewDidAppear:animated];
    NSArray<NSString *> *arguments = NSProcessInfo.processInfo.arguments;
    if (!self.started && ([arguments containsObject:@"--smoke"] || [arguments containsObject:@"--vci-smoke"])) {
        self.started = YES;
        [self runVCI];
    }
}

- (UILabel *)label:(NSString *)text {
    UILabel *label = [[UILabel alloc] init];
    label.text = text;
    label.font = [UIFont preferredFontForTextStyle:UIFontTextStyleSubheadline];
    return label;
}

- (UITextField *)field:(NSString *)text accessibility:(NSString *)label {
    UITextField *field = [[UITextField alloc] init];
    field.text = text;
    field.borderStyle = UITextBorderStyleRoundedRect;
    field.autocapitalizationType = UITextAutocapitalizationTypeNone;
    field.autocorrectionType = UITextAutocorrectionTypeNo;
    field.clearButtonMode = UITextFieldViewModeWhileEditing;
    field.accessibilityLabel = label;
    return field;
}

- (void)runVCI {
    if (self.activeRun) return;
    [self.view endEditing:YES];
    self.output.text = @"";
    NSData *bytes = DemoHexData(self.payload.text);
    NSData *expectedBytes = DemoHexData(self.expected.text);
    if (!bytes || !expectedBytes) {
        [self report:[NSError errorWithDomain:@"BLE2WiFiObjCDemo" code:2
                                     userInfo:@{NSLocalizedDescriptionKey: [DemoLocalization textForKey:@"demo.hexPairError"]}]];
        return;
    }
    self.runButton.enabled = NO;
    self.state.text = [DemoLocalization textForKey:@"demo.state.running"];
    self.state.textColor = UIColor.labelColor;
    __weak ObjCDemoViewController *weakSelf = self;
    ObjCVCIRun *run = [[ObjCVCIRun alloc] initWithPayload:bytes expected:expectedBytes trace:^(NSString *line) {
        [weakSelf append:line];
    } finished:^(NSError *error) {
        [weakSelf report:error];
    }];
    self.activeRun = run;
    NSString *address = [self.endpoint.text stringByTrimmingCharactersInSet:NSCharacterSet.whitespaceAndNewlineCharacterSet];
    NSString *bearer = [self.token.text stringByTrimmingCharactersInSet:NSCharacterSet.whitespaceAndNewlineCharacterSet];
    [run startWithEndpoint:address ?: @"" bearerToken:bearer.length ? bearer : nil];
}

- (void)append:(NSString *)line {
    self.output.text = [self.output.text stringByAppendingFormat:@"%@\n", line];
    [self.output scrollRangeToVisible:NSMakeRange(self.output.text.length, 0)];
    NSLog(@"BLE2WiFiObjCDemo: %@", line);
}

- (void)report:(NSError *)error {
    self.activeRun = nil;
    self.runButton.enabled = YES;
    self.state.text = error ? @"FAIL" : @"PASS";
    self.state.textColor = error ? UIColor.systemRedColor : UIColor.systemGreenColor;
    [self append:error ? [@"FAIL: " stringByAppendingString:error.localizedDescription] : [@"PASS: " stringByAppendingString:[DemoLocalization textForKey:@"vci.notificationMatched"]]];
}
@end

@interface ObjCDemoSceneDelegate : UIResponder <UIWindowSceneDelegate>
@property (nonatomic, strong) UIWindow *window;
@end

@implementation ObjCDemoSceneDelegate
- (void)scene:(UIScene *)scene willConnectToSession:(UISceneSession *)session options:(UISceneConnectionOptions *)options {
    if (![scene isKindOfClass:UIWindowScene.class]) return;
    self.window = [[UIWindow alloc] initWithWindowScene:(UIWindowScene *)scene];
    NSArray<NSString *> *arguments = NSProcessInfo.processInfo.arguments;
    if ([arguments containsObject:@"--smoke"] || [arguments containsObject:@"--vci-smoke"]) {
        self.window.rootViewController = [[ObjCDemoViewController alloc] init];
    } else {
#if BLE2WIFI
        BOOL usesBridge = YES;
#else
        BOOL usesBridge = NO;
#endif
        BLEConsole *console = [[BLEConsole alloc] initWithSession:[[ObjCBLESession alloc] init]
                                                         titleKey:@"console.title.objc" usesBridge:usesBridge];
        self.window.rootViewController = [[UINavigationController alloc] initWithRootViewController:console];
    }
    [self.window makeKeyAndVisible];
}
@end

@interface ObjCDemoAppDelegate : UIResponder <UIApplicationDelegate>
@end

@implementation ObjCDemoAppDelegate
@end

int main(int argc, char *argv[]) {
    @autoreleasepool {
        return UIApplicationMain(argc, argv, nil, NSStringFromClass(ObjCDemoAppDelegate.class));
    }
}
