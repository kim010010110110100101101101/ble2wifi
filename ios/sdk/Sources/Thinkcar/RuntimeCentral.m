#import "ThinkcarRuntime.h"
#import <BLE2WiFi/BLE2WiFi-Swift.h>
#import <objc/runtime.h>
#import <stdlib.h>

typedef id<BLE2WiFiThinkcarManager> ThinkcarManager;

enum {
    ThinkcarDiagnose = 0,
    ThinkcarDPUFirmware = 5,
    ThinkcarConnected = 8,
    ThinkcarScanTimeout = 9
};

@interface BLE2WiFiRuntimeService : CBService
@property (nonatomic, strong) BLE2WiFiService *bridge;
@property (nonatomic, weak) CBPeripheral *owner;
@property (nonatomic, copy) NSArray<CBCharacteristic *> *discovered;
@end

@implementation BLE2WiFiRuntimeService
- (CBUUID *)UUID { return self.bridge.UUID; }
- (CBPeripheral *)peripheral { return self.owner; }
- (BOOL)isPrimary { return self.bridge.isPrimary; }
- (NSArray<CBCharacteristic *> *)characteristics { return self.discovered; }
- (NSArray<CBService *> *)includedServices { return nil; }
@end

@interface BLE2WiFiRuntimeCharacteristic : CBCharacteristic
@property (nonatomic, strong) BLE2WiFiCharacteristic *bridge;
@property (nonatomic, weak) CBService *owner;
@end

@implementation BLE2WiFiRuntimeCharacteristic
- (CBUUID *)UUID { return self.bridge.UUID; }
- (CBService *)service { return self.owner; }
- (CBCharacteristicProperties)properties { return self.bridge.properties; }
- (NSData *)value { return self.bridge.value; }
- (BOOL)isNotifying { return self.bridge.isNotifying; }
- (NSArray<CBDescriptor *> *)descriptors { return nil; }
@end

static NSError *MockError(NSString *message) {
    return [NSError errorWithDomain:@"BLE2WiFi.Thinkcar" code:1 userInfo:@{NSLocalizedDescriptionKey: message}];
}

@class BLE2WiFiRuntimePeripheral;

@interface CBCentralManager (BLE2WiFiRuntimeCallbacks)
- (void)deliverRSSIForPeripheral:(BLE2WiFiRuntimePeripheral *)peripheral;
@end

@interface BLE2WiFiRuntimePeripheral : CBPeripheral <BLE2WiFiPeripheralDelegate>
@property (nonatomic, strong) BLE2WiFiPeripheral *bridge;
@property (nonatomic, weak) id<CBPeripheralDelegate> clientDelegate;
@property (nonatomic, copy) NSArray<CBService *> *discovered;
@property (nonatomic, strong) NSNumber *rssi;
@property (nonatomic, weak) CBCentralManager *central;
@property (nonatomic) BOOL preflighting;
@property (nonatomic) BOOL deliveredConnection;
@property (nonatomic) BOOL deliveredReady;
@property (nonatomic, copy) void (^preflightFinished)(NSError *);
@end

@implementation BLE2WiFiRuntimePeripheral

- (NSUUID *)identifier { return self.bridge.identifier; }
- (NSString *)name { return self.bridge.name; }
- (CBPeripheralState)state { return self.preflighting ? CBPeripheralStateConnecting : self.bridge.state; }
- (id<CBPeripheralDelegate>)delegate { return self.clientDelegate; }
- (void)setDelegate:(id<CBPeripheralDelegate>)delegate { self.clientDelegate = delegate; }
- (NSArray<CBService *> *)services { return self.discovered; }
- (BOOL)canSendWriteWithoutResponse { return self.bridge.canSendWriteWithoutResponse; }
- (NSUInteger)maximumWriteValueLengthForType:(CBCharacteristicWriteType)type {
    return [self.bridge maximumWriteValueLengthForType:type];
}
- (void)readRSSI {
    id central = self.central;
    [central deliverRSSIForPeripheral:self];
}
- (void)discoverServices:(NSArray<CBUUID *> *)UUIDs { [self.bridge discoverServices:UUIDs]; }
- (void)discoverCharacteristics:(NSArray<CBUUID *> *)UUIDs forService:(CBService *)service {
    if ([service isKindOfClass:BLE2WiFiRuntimeService.class] && service.peripheral == self) {
        [self.bridge discoverCharacteristics:UUIDs forService:((BLE2WiFiRuntimeService *)service).bridge];
    }
}
- (void)readValueForCharacteristic:(CBCharacteristic *)characteristic {
    if ([characteristic isKindOfClass:BLE2WiFiRuntimeCharacteristic.class] && characteristic.service.peripheral == self) {
        [self.bridge readValueForCharacteristic:((BLE2WiFiRuntimeCharacteristic *)characteristic).bridge];
    }
}
- (void)writeValue:(NSData *)data forCharacteristic:(CBCharacteristic *)characteristic type:(CBCharacteristicWriteType)type {
    if ([characteristic isKindOfClass:BLE2WiFiRuntimeCharacteristic.class] && characteristic.service.peripheral == self) {
        [self.bridge writeValue:data forCharacteristic:((BLE2WiFiRuntimeCharacteristic *)characteristic).bridge type:type];
    }
}
- (void)setNotifyValue:(BOOL)enabled forCharacteristic:(CBCharacteristic *)characteristic {
    if ([characteristic isKindOfClass:BLE2WiFiRuntimeCharacteristic.class] && characteristic.service.peripheral == self) {
        [self.bridge setNotifyValue:enabled forCharacteristic:((BLE2WiFiRuntimeCharacteristic *)characteristic).bridge];
    }
}
- (BLE2WiFiRuntimeService *)serviceForBridge:(BLE2WiFiService *)bridge {
    for (BLE2WiFiRuntimeService *service in self.discovered) if (service.bridge == bridge) return service;
    return nil;
}
- (BLE2WiFiRuntimeCharacteristic *)characteristicForBridge:(BLE2WiFiCharacteristic *)bridge {
    for (BLE2WiFiRuntimeCharacteristic *characteristic in [self serviceForBridge:bridge.service].discovered) {
        if (characteristic.bridge == bridge) return characteristic;
    }
    return nil;
}
- (void)finishPreflight:(NSError *)error {
    if (!self.preflighting) return;
    void (^completion)(NSError *) = self.preflightFinished;
    self.preflightFinished = nil;
    self.preflighting = NO;
    completion(error);
}
- (void)peripheral:(BLE2WiFiPeripheral *)peripheral didDiscoverServices:(NSError *)error {
    NSMutableArray *services = [NSMutableArray array];
    for (BLE2WiFiService *bridge in peripheral.services) {
        BLE2WiFiRuntimeService *service = [self serviceForBridge:bridge];
        if (!service) {
            service = class_createInstance(BLE2WiFiRuntimeService.class, 0);
            service.bridge = bridge;
            service.owner = self;
        }
        [services addObject:service];
    }
    self.discovered = services;
    if (self.preflighting) {
        ThinkcarManager manager = (ThinkcarManager)self.central.delegate;
        NSString *expected = manager.currentPeripheralService.service;
        for (CBService *service in self.discovered) {
            if (expected.length && [service.UUID.UUIDString caseInsensitiveCompare:expected] == NSOrderedSame) {
                [self discoverCharacteristics:nil forService:service];
                return;
            }
        }
        [self finishPreflight:error ?: MockError(@"The mock does not advertise the selected connector service")];
    } else if ([self.delegate respondsToSelector:_cmd]) {
        [self.delegate peripheral:self didDiscoverServices:error];
    }
}
- (void)peripheral:(BLE2WiFiPeripheral *)peripheral didDiscoverCharacteristicsForService:(BLE2WiFiService *)bridge
             error:(NSError *)error {
    BLE2WiFiRuntimeService *service = [self serviceForBridge:bridge];
    NSMutableArray *characteristics = [NSMutableArray array];
    for (BLE2WiFiCharacteristic *item in bridge.characteristics) {
        BLE2WiFiRuntimeCharacteristic *characteristic = [self characteristicForBridge:item];
        if (!characteristic) {
            characteristic = class_createInstance(BLE2WiFiRuntimeCharacteristic.class, 0);
            characteristic.bridge = item;
            characteristic.owner = service;
        }
        [characteristics addObject:characteristic];
    }
    service.discovered = characteristics;
    if (self.preflighting) {
        ThinkcarManager manager = (ThinkcarManager)self.central.delegate;
        id<BLE2WiFiThinkcarService> expected = manager.currentPeripheralService;
        BOOL canWrite = NO;
        CBCharacteristic *notification = nil;
        for (CBCharacteristic *characteristic in characteristics) {
            NSString *UUID = characteristic.UUID.UUIDString.uppercaseString;
            if ([UUID isEqualToString:expected.writeCharacteristicStr.uppercaseString] &&
                (characteristic.properties & CBCharacteristicPropertyWriteWithoutResponse)) canWrite = YES;
            if ([UUID isEqualToString:expected.readAndWriteCharacteristicStr.uppercaseString] &&
                (characteristic.properties & CBCharacteristicPropertyWrite)) canWrite = YES;
            if ([UUID isEqualToString:expected.notifyCharacteristicStr.uppercaseString] &&
                (characteristic.properties & (CBCharacteristicPropertyNotify | CBCharacteristicPropertyIndicate))) {
                notification = characteristic;
            }
        }
        if (error || !canWrite || !notification) {
            [self finishPreflight:error ?: MockError(@"The mock is missing the connector write or notification characteristic")];
            return;
        }
        [self setNotifyValue:YES forCharacteristic:notification];
    } else if (service && [self.delegate respondsToSelector:_cmd]) {
        [self.delegate peripheral:self didDiscoverCharacteristicsForService:service error:error];
        // Thinkcar's state delegate is notified by the production characteristic callback.
        ThinkcarManager manager = (ThinkcarManager)self.central.delegate;
        id testDelegate = manager.tdelegate;
        SEL update = @selector(bluetoothManager:didUpdateState:);
        if (!self.deliveredReady && manager.workMode == ThinkcarDiagnose && manager.state == ThinkcarConnected &&
            testDelegate != manager.stateDelegate && [testDelegate respondsToSelector:update]) {
            self.deliveredReady = YES;
            [(id<BLE2WiFiThinkcarStateDelegate>)testDelegate bluetoothManager:manager didUpdateState:ThinkcarConnected];
        }
    }
}
- (void)peripheral:(BLE2WiFiPeripheral *)peripheral didUpdateNotificationStateForCharacteristic:(BLE2WiFiCharacteristic *)bridge
             error:(NSError *)error {
    if (self.preflighting) {
        [self finishPreflight:error ?: (bridge.isNotifying ? nil : MockError(@"Notification subscription did not become active"))];
        return;
    }
    CBCharacteristic *characteristic = [self characteristicForBridge:bridge];
    if (characteristic && [self.delegate respondsToSelector:_cmd]) {
        [self.delegate peripheral:self didUpdateNotificationStateForCharacteristic:characteristic error:error];
    }
}
- (void)peripheral:(BLE2WiFiPeripheral *)peripheral didUpdateValueForCharacteristic:(BLE2WiFiCharacteristic *)bridge
             error:(NSError *)error {
    CBCharacteristic *characteristic = [self characteristicForBridge:bridge];
    // The production peripheral delegate expects a value and reads its first bytes.
    if (!error && characteristic.value.length && [self.delegate respondsToSelector:_cmd]) {
        [self.delegate peripheral:self didUpdateValueForCharacteristic:characteristic error:nil];
    }
}
- (void)peripheral:(BLE2WiFiPeripheral *)peripheral didWriteValueForCharacteristic:(BLE2WiFiCharacteristic *)bridge
             error:(NSError *)error {
    CBCharacteristic *characteristic = [self characteristicForBridge:bridge];
    if (characteristic && [self.delegate respondsToSelector:_cmd]) {
        [self.delegate peripheral:self didWriteValueForCharacteristic:characteristic error:error];
    }
}
@end

@interface BLE2WiFiRuntimeCentral : CBCentralManager <BLE2WiFiCentralManagerDelegate>
@property (nonatomic, strong) BLE2WiFiCentralManager *bridge;
@property (nonatomic, weak) id<CBCentralManagerDelegate> clientDelegate;
@property (nonatomic, strong) NSMutableDictionary<NSUUID *, BLE2WiFiRuntimePeripheral *> *peripherals;
- (void)deliverRSSIForPeripheral:(BLE2WiFiRuntimePeripheral *)peripheral;
@end

@implementation BLE2WiFiRuntimeCentral
- (id<CBCentralManagerDelegate>)delegate { return self.clientDelegate; }
- (void)setDelegate:(id<CBCentralManagerDelegate>)delegate { self.clientDelegate = delegate; }
- (CBManagerState)state { return self.bridge.state; }
- (BOOL)isScanning { return self.bridge.isScanning; }
- (void)scanForPeripheralsWithServices:(NSArray<CBUUID *> *)UUIDs options:(NSDictionary<NSString *, id> *)options {
    [self.bridge scanForPeripheralsWithServices:UUIDs options:options];
}
- (void)stopScan { [self.bridge stopScan]; }
- (NSArray<CBPeripheral *> *)retrievePeripheralsWithIdentifiers:(NSArray<NSUUID *> *)identifiers {
    NSMutableArray *result = [NSMutableArray array];
    @synchronized (self.peripherals) {
        for (NSUUID *identifier in identifiers) {
            BLE2WiFiRuntimePeripheral *peripheral = self.peripherals[identifier];
            if (peripheral) [result addObject:peripheral];
        }
    }
    return result;
}
- (NSArray<CBPeripheral *> *)retrieveConnectedPeripheralsWithServices:(NSArray<CBUUID *> *)UUIDs {
    NSMutableArray *result = [NSMutableArray array];
    @synchronized (self.peripherals) {
        for (BLE2WiFiRuntimePeripheral *peripheral in self.peripherals.allValues) {
            if (peripheral.state != CBPeripheralStateConnected) continue;
            for (CBService *service in peripheral.services) {
                if ([UUIDs containsObject:service.UUID]) {
                    [result addObject:peripheral];
                    break;
                }
            }
        }
    }
    return result;
}
- (void)connectPeripheral:(CBPeripheral *)peripheral options:(NSDictionary<NSString *, id> *)options {
    if ([peripheral isKindOfClass:BLE2WiFiRuntimePeripheral.class] &&
        ((BLE2WiFiRuntimePeripheral *)peripheral).central == self) {
        [self.bridge connectPeripheral:((BLE2WiFiRuntimePeripheral *)peripheral).bridge options:options];
    }
}
- (void)cancelPeripheralConnection:(CBPeripheral *)peripheral {
    if ([peripheral isKindOfClass:BLE2WiFiRuntimePeripheral.class] &&
        ((BLE2WiFiRuntimePeripheral *)peripheral).central == self) {
        [self.bridge cancelPeripheralConnection:((BLE2WiFiRuntimePeripheral *)peripheral).bridge];
    }
}
- (void)deliverRSSIForPeripheral:(BLE2WiFiRuntimePeripheral *)peripheral {
    [self.bridge synchronizeCallbacks:^{
        id<CBPeripheralDelegate> delegate = peripheral.delegate;
        if ([delegate respondsToSelector:@selector(peripheral:didReadRSSI:error:)]) {
            [delegate peripheral:peripheral didReadRSSI:peripheral.rssi error:nil];
        }
    }];
}
- (void)centralManagerDidUpdateState:(BLE2WiFiCentralManager *)bridge {
    if (bridge.state != CBManagerStatePoweredOn) BLE2WiFiAbortThinkcarRequests(self);
    [self.delegate centralManagerDidUpdateState:self];
}
- (void)centralManager:(BLE2WiFiCentralManager *)bridge didDiscoverPeripheral:(BLE2WiFiPeripheral *)discovered
     advertisementData:(NSDictionary<NSString *, id> *)advertisement RSSI:(NSNumber *)rssi {
    BLE2WiFiRuntimePeripheral *peripheral;
    @synchronized (self.peripherals) {
        peripheral = self.peripherals[discovered.identifier];
        if (!peripheral) {
            peripheral = class_createInstance(BLE2WiFiRuntimePeripheral.class, 0);
            peripheral.central = self;
            peripheral.bridge = discovered;
            self.peripherals[discovered.identifier] = peripheral;
        }
    }
    peripheral.rssi = rssi;
    if ([self.delegate respondsToSelector:_cmd]) {
        [self.delegate centralManager:self didDiscoverPeripheral:peripheral advertisementData:advertisement RSSI:rssi];
    }
}
- (BLE2WiFiRuntimePeripheral *)peripheralForBridge:(BLE2WiFiPeripheral *)bridge {
    @synchronized (self.peripherals) {
        return self.peripherals[bridge.identifier];
    }
}
- (void)centralManager:(BLE2WiFiCentralManager *)bridge didConnectPeripheral:(BLE2WiFiPeripheral *)connected {
    BLE2WiFiRuntimePeripheral *peripheral = [self peripheralForBridge:connected];
    if (!peripheral) return;
    peripheral.bridge.delegate = peripheral;
    __weak typeof(self) weakSelf = self;
    __weak typeof(peripheral) weakPeripheral = peripheral;
    peripheral.preflighting = YES;
    peripheral.preflightFinished = ^(NSError *error) {
        BLE2WiFiRuntimeCentral *central = weakSelf;
        BLE2WiFiRuntimePeripheral *ready = weakPeripheral;
        if (!central || !ready) return;
        ThinkcarManager manager = (ThinkcarManager)central.delegate;
        if (error) {
            NSLog(@"[BLE2WiFi] %@", error.localizedDescription);
            [central cancelPeripheralConnection:ready];
            manager.state = ThinkcarScanTimeout;
            if ([manager respondsToSelector:@selector(centralManager:didFailToConnectPeripheral:error:)]) {
                [manager centralManager:central didFailToConnectPeripheral:ready error:error];
            }
            return;
        }
        ready.deliveredConnection = YES;
        // The production didConnect callback sends an early connected event to tdelegate.
        if (manager.workMode == ThinkcarDiagnose) {
            id testDelegate = manager.tdelegate;
            manager.tdelegate = nil;
            @try {
                [manager centralManager:central didConnectPeripheral:ready];
            } @finally {
                if (!manager.tdelegate) manager.tdelegate = testDelegate;
            }
        } else {
            [manager centralManager:central didConnectPeripheral:ready];
        }
    };
    [peripheral discoverServices:nil];
}
- (void)centralManager:(BLE2WiFiCentralManager *)bridge didFailToConnectPeripheral:(BLE2WiFiPeripheral *)failed error:(NSError *)error {
    ThinkcarManager manager = (ThinkcarManager)self.delegate;
    manager.state = ThinkcarScanTimeout;
    if ([manager respondsToSelector:_cmd]) [manager centralManager:self didFailToConnectPeripheral:[self peripheralForBridge:failed] error:error];
}
- (void)centralManager:(BLE2WiFiCentralManager *)bridge didDisconnectPeripheral:(BLE2WiFiPeripheral *)disconnected error:(NSError *)error {
    BLE2WiFiAbortThinkcarRequests(self);
    BLE2WiFiRuntimePeripheral *peripheral = [self peripheralForBridge:disconnected];
    peripheral.discovered = nil;
    peripheral.deliveredReady = NO;
    if (peripheral.preflighting) [peripheral finishPreflight:error ?: MockError(@"Connector disconnected during discovery")];
    if (peripheral.deliveredConnection) {
        peripheral.deliveredConnection = NO;
        if ([self.delegate respondsToSelector:_cmd]) [self.delegate centralManager:self didDisconnectPeripheral:peripheral error:error];
    }
}
@end

BOOL BLE2WiFiIsThinkcarMockCentral(CBCentralManager *central) {
    return [central isKindOfClass:BLE2WiFiRuntimeCentral.class];
}

static BOOL ShouldMock(id delegate) {
    Class manager = NSClassFromString(@"NTBluetoothManager");
    return manager && [delegate isKindOfClass:manager] &&
        [(ThinkcarManager)delegate supplier] != ThinkcarDPUFirmware;
}

static CBCentralManager *CreateMockCentral(id delegate, dispatch_queue_t queue) {
    BLE2WiFiRuntimeCentral *central = class_createInstance(BLE2WiFiRuntimeCentral.class, 0);
    central.clientDelegate = delegate;
    central.peripherals = [NSMutableDictionary dictionary];
    central.bridge = [[BLE2WiFiCentralManager alloc] initWithDelegate:central queue:queue
        options:@{@"BLE2WiFiReconnect": @YES}];
    return central;
}

@interface CBCentralManager (BLE2WiFiThinkcarInitialization)
- (instancetype)initBLE2WiFiWithDelegate:(id<CBCentralManagerDelegate>)delegate queue:(dispatch_queue_t)queue;
- (instancetype)initBLE2WiFiWithDelegate:(id<CBCentralManagerDelegate>)delegate queue:(dispatch_queue_t)queue
                                 options:(NSDictionary<NSString *, id> *)options;
@end

@implementation CBCentralManager (BLE2WiFiThinkcarInitialization)
- (instancetype)initBLE2WiFiWithDelegate:(id<CBCentralManagerDelegate>)delegate queue:(dispatch_queue_t)queue {
    if (ShouldMock(delegate)) return (id)CreateMockCentral(delegate, queue);
    return [self initBLE2WiFiWithDelegate:delegate queue:queue];
}
- (instancetype)initBLE2WiFiWithDelegate:(id<CBCentralManagerDelegate>)delegate queue:(dispatch_queue_t)queue
                                 options:(NSDictionary<NSString *, id> *)options {
    if (ShouldMock(delegate)) return (id)CreateMockCentral(delegate, queue);
    return [self initBLE2WiFiWithDelegate:delegate queue:queue options:options];
}
@end

BOOL BLE2WiFiInstallThinkcarMock(NSURL *URL, NSString *bearerToken, BOOL allowInsecure) {
    if (!URL) {
        NSLog(@"[BLE2WiFi] Invalid mock endpoint: missing URL");
        return NO;
    }
    NSError *error = nil;
    if (![BLE2WiFiBridge configureWithURL:URL bearerToken:bearerToken allowInsecure:allowInsecure error:&error]) {
        NSLog(@"[BLE2WiFi] Invalid mock endpoint %@: %@", URL.absoluteString,
              error.localizedDescription ?: @"invalid URL");
        return NO;
    }
    static BOOL installed = NO;
    if (installed) return YES; // Reconfiguring updates the endpoint and token without re-swizzling.
    Class central = CBCentralManager.class;
    Method shortInit = class_getInstanceMethod(central, @selector(initWithDelegate:queue:));
    Method fullInit = class_getInstanceMethod(central, @selector(initWithDelegate:queue:options:));
    if (!shortInit || !fullInit) {
        NSLog(@"[BLE2WiFi] CBCentralManager initialization methods are unavailable");
        return NO;
    }
    if (!BLE2WiFiInstallThinkcarCommunication()) {
        NSLog(@"[BLE2WiFi] Thinkcar Communication is incompatible with this mock adapter");
    }
    method_exchangeImplementations(shortInit,
        class_getInstanceMethod(central, @selector(initBLE2WiFiWithDelegate:queue:)));
    method_exchangeImplementations(fullInit,
        class_getInstanceMethod(central, @selector(initBLE2WiFiWithDelegate:queue:options:)));
    installed = YES;
    return YES;
}

static NSString *BLE2WiFiSetting(NSString *key) {
    const char *value = getenv(key.UTF8String);
    if (value && *value) return @(value);
    id configured = [NSBundle.mainBundle objectForInfoDictionaryKey:key];
    return [configured isKindOfClass:NSString.class] && [configured length] ? configured : nil;
}

@interface BLE2WiFiThinkcarLoader : NSObject
@end

@implementation BLE2WiFiThinkcarLoader
+ (void)load {
    // The Thinkcar subspec is linked into Debug builds only; do not gate the
    // loader on the DEBUG macro so a host with custom build settings still
    // activates the mock when it is explicitly configured.
    NSString *mode = BLE2WiFiSetting(@"BLE2WIFI_MODE");
    if (![mode.lowercaseString isEqualToString:@"mock"]) return;

    NSString *address = BLE2WiFiSetting(@"BLE2WIFI_URL");
    NSString *token = BLE2WiFiSetting(@"BLE2WIFI_TOKEN");
    if (!address && !token && [BLE2WiFiSetting(@"BLE2WIFI_AUTO_CONFIG") isEqualToString:@"1"]) {
        NSURL *configURL = [NSBundle.mainBundle URLForResource:@"BLE2WiFiListener" withExtension:@"json"];
        NSData *data = configURL ? [NSData dataWithContentsOfURL:configURL] : nil;
        id config = data ? [NSJSONSerialization JSONObjectWithData:data options:0 error:NULL] : nil;
        if ([config isKindOfClass:NSDictionary.class]) {
            id endpoint = config[@"endpoint"];
            id bearerToken = config[@"token"];
            if ([endpoint isKindOfClass:NSString.class]) address = endpoint;
            if ([bearerToken isKindOfClass:NSString.class]) token = bearerToken;
        }
        if (!address.length) {
            NSLog(@"[BLE2WiFi] No active desktop listener was found at build time. Start listening in the standard BLE2WiFi window and Run again in Xcode.");
            return;
        }
    }
    address = address ?: @"ws://127.0.0.1:8765/ble";
    if (![address containsString:@"://"]) address = [@"ws://" stringByAppendingString:address];
    NSURL *url = [NSURL URLWithString:address];
    if (!url) {
        NSLog(@"[BLE2WiFi] Invalid mock endpoint '%@': include the scheme, e.g. ws://192.168.1.20:8765/ble", address);
        return;
    }
    BOOL local = [@[@"127.0.0.1", @"localhost", @"::1", @"[::1]"] containsObject:url.host.lowercaseString ?: @""];
    NSString *insecure = BLE2WiFiSetting(@"BLE2WIFI_ALLOW_INSECURE");
    BOOL allowInsecure = local || (insecure != nil && [insecure isEqualToString:@"1"]);
    NSString *scheme = url.scheme.lowercaseString ?: @"";
    if (!allowInsecure && ([scheme isEqualToString:@"ws"] || [scheme isEqualToString:@"http"])) {
        NSLog(@"[BLE2WiFi] %@ is a plain LAN endpoint; set BLE2WIFI_ALLOW_INSECURE=1, add the matching Info.plist key, "
              "call BLE2WiFiInstallThinkcarMock directly, or use wss://.", address);
        return;
    }
    BLE2WiFiInstallThinkcarMock(url, token, allowInsecure);
}
@end
