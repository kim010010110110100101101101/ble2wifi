#import "ObjCVCIRun.h"
#import "BLEMode.h"
#import "../Shared/DemoLocalization.h"

@interface ObjCVCIRun () <CBCentralManagerDelegate, CBPeripheralDelegate>
@property (nonatomic, strong) CBCentralManager *central;
@property (nonatomic, strong) CBPeripheral *peripheral;
@property (nonatomic, strong) CBUUID *serviceID;
@property (nonatomic, strong) CBUUID *characteristicID;
@property (nonatomic, strong) CBUUID *writeID;
@property (nonatomic, strong) CBCharacteristic *writeCharacteristic;
@property (nonatomic, copy) NSData *payload;
@property (nonatomic, copy) NSData *expected;
@property (nonatomic) NSUInteger receivedBytes;
@property (nonatomic, copy) void (^trace)(NSString *);
@property (nonatomic, copy) void (^finished)(NSError *);
@property (nonatomic) BOOL verified;
@property (nonatomic) BOOL done;
@end

@implementation ObjCVCIRun

- (instancetype)initWithPayload:(NSData *)payload expected:(NSData *)expected
                          trace:(void (^)(NSString *))trace finished:(void (^)(NSError *))finished {
    self = [super init];
    if (self) {
        _payload = [payload copy];
        _expected = [expected copy];
        _trace = [trace copy];
        _finished = [finished copy];
        _serviceID = [CBUUID UUIDWithString:@"FFF0"];
        _characteristicID = [CBUUID UUIDWithString:@"FFF1"];
        _writeID = [CBUUID UUIDWithString:@"FFF2"];
    }
    return self;
}

- (void)startWithEndpoint:(NSString *)endpoint bearerToken:(NSString *)bearerToken {
#if BLE2WIFI
    NSError *error = nil;
    if (![BLE2WiFiBridge configureWithEndpoint:endpoint bearerToken:bearerToken allowInsecure:YES error:&error]) {
        [self fail:error.localizedDescription ?: [DemoLocalization textForKey:@"vci.error.configurationFailed"]];
        return;
    }
#endif
    __weak ObjCVCIRun *weakSelf = self;
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 15 * NSEC_PER_SEC), dispatch_get_main_queue(), ^{
        [weakSelf fail:[DemoLocalization textForKey:@"vci.error.timedOut"]];
    });
    self.trace([DemoLocalization textForKey:@"vci.trace.waitingForCentral"]);
    self.central = [[CBCentralManager alloc] initWithDelegate:self queue:dispatch_get_main_queue()];
}

- (void)centralManagerDidUpdateState:(CBCentralManager *)central {
    if (self.done) return;
    if (central.state == CBManagerStatePoweredOn) {
        self.trace([DemoLocalization textForKey:@"vci.trace.scan" arguments:@{@"service": self.serviceID.UUIDString}]);
        [central scanForPeripheralsWithServices:@[self.serviceID] options:nil];
    } else if (central.state != CBManagerStateUnknown && central.state != CBManagerStateResetting) {
        [self fail:[DemoLocalization textForKey:@"vci.error.centralNotReady" arguments:@{@"state": [NSString stringWithFormat:@"%ld", (long)central.state]}]];
    }
}

- (void)centralManager:(CBCentralManager *)central didDiscoverPeripheral:(CBPeripheral *)peripheral
     advertisementData:(NSDictionary<NSString *, id> *)advertisementData RSSI:(NSNumber *)RSSI {
    if (self.done || self.peripheral) return;
    [central stopScan];
    self.peripheral = peripheral;
    self.trace([DemoLocalization textForKey:@"vci.trace.found" arguments:@{
        @"name": peripheral.name ?: peripheral.identifier.UUIDString, @"rssi": [RSSI stringValue]
    }]);
#if BLE2WIFI
    if (peripheral.bridgeAddress) self.trace([DemoLocalization textForKey:@"vci.trace.mac" arguments:@{@"address": peripheral.bridgeAddress}]);
#endif
    [central connectPeripheral:peripheral options:nil];
}

- (void)centralManager:(CBCentralManager *)central didConnectPeripheral:(CBPeripheral *)peripheral {
    if (self.done) return;
    self.trace([DemoLocalization textForKey:@"vci.trace.connected"]);
    peripheral.delegate = self;
    [peripheral discoverServices:@[self.serviceID]];
}

- (void)centralManager:(CBCentralManager *)central didFailToConnectPeripheral:(CBPeripheral *)peripheral error:(NSError *)error {
    [self fail:error.localizedDescription ?: [DemoLocalization textForKey:@"vci.error.connectionFailed"]];
}

- (void)centralManager:(CBCentralManager *)central didDisconnectPeripheral:(CBPeripheral *)peripheral error:(NSError *)error {
    if (self.done) return;
    if (error || !self.verified) { [self fail:error.localizedDescription ?: [DemoLocalization textForKey:@"vci.error.unexpectedDisconnect"]]; return; }
    self.trace([DemoLocalization textForKey:@"vci.trace.disconnected"]);
    [self finish:nil];
}

- (void)peripheral:(CBPeripheral *)peripheral didDiscoverServices:(NSError *)error {
    if (self.done) return;
    if (error) { [self fail:error.localizedDescription]; return; }
    for (CBService *service in peripheral.services) {
        if (![service.UUID isEqual:self.serviceID]) continue;
        self.trace([DemoLocalization textForKey:@"vci.trace.service" arguments:@{@"uuid": self.serviceID.UUIDString}]);
        [peripheral discoverCharacteristics:@[self.characteristicID, self.writeID] forService:service];
        return;
    }
    [self fail:[DemoLocalization textForKey:@"vci.error.serviceNotFound" arguments:@{@"uuid": self.serviceID.UUIDString}]];
}

- (void)peripheral:(CBPeripheral *)peripheral didDiscoverCharacteristicsForService:(CBService *)service error:(NSError *)error {
    if (self.done) return;
    if (error) { [self fail:error.localizedDescription]; return; }
    CBCharacteristic *notify = nil;
    for (CBCharacteristic *characteristic in service.characteristics) {
        if ([characteristic.UUID isEqual:self.characteristicID]) notify = characteristic;
        if ([characteristic.UUID isEqual:self.writeID]) self.writeCharacteristic = characteristic;
    }
    if (!notify) { [self fail:[DemoLocalization textForKey:@"vci.error.characteristicNotFound" arguments:@{@"uuid": self.characteristicID.UUIDString}]]; return; }
    if (!(self.writeCharacteristic.properties & CBCharacteristicPropertyWriteWithoutResponse) ||
        !(notify.properties & CBCharacteristicPropertyNotify)) {
        [self fail:[DemoLocalization textForKey:@"vci.error.requiredProperties"]];
        return;
    }
    self.trace([DemoLocalization textForKey:@"vci.trace.characteristics" arguments:@{@"write": self.writeID.UUIDString, @"notify": self.characteristicID.UUIDString}]);
    [peripheral setNotifyValue:YES forCharacteristic:notify];
}

- (void)peripheral:(CBPeripheral *)peripheral didUpdateNotificationStateForCharacteristic:(CBCharacteristic *)characteristic error:(NSError *)error {
    if (self.done) return;
    if (error || !characteristic.isNotifying || !self.writeCharacteristic) { [self fail:error.localizedDescription ?: [DemoLocalization textForKey:@"vci.error.subscriptionFailed"]]; return; }
    self.trace([DemoLocalization textForKey:@"vci.trace.subscribed"]);
    for (NSUInteger offset = 0; offset < self.payload.length; offset += 20) {
        NSData *fragment = [self.payload subdataWithRange:NSMakeRange(offset, MIN(20, self.payload.length - offset))];
        [peripheral writeValue:fragment forCharacteristic:self.writeCharacteristic type:CBCharacteristicWriteWithoutResponse];
    }
    self.trace([DemoLocalization textForKey:@"vci.trace.write" arguments:@{
        @"write": self.writeID.UUIDString,
        @"bytes": [NSString stringWithFormat:@"%lu", (unsigned long)self.payload.length],
        @"fragments": [NSString stringWithFormat:@"%lu", (unsigned long)((self.payload.length + 19) / 20)]
    }]);
}

- (void)peripheral:(CBPeripheral *)peripheral didUpdateValueForCharacteristic:(CBCharacteristic *)characteristic error:(NSError *)error {
    if (self.done || self.verified || ![characteristic.UUID isEqual:self.characteristicID]) return;
    NSData *fragment = characteristic.value;
    if (error || fragment.length == 0 || fragment.length > 20) {
        [self fail:error.localizedDescription ?: [DemoLocalization textForKey:@"vci.error.invalidFragment"]];
        return;
    }
    NSUInteger end = self.receivedBytes + fragment.length;
    if (end > self.expected.length || ![fragment isEqualToData:[self.expected subdataWithRange:NSMakeRange(self.receivedBytes, fragment.length)]]) {
        [self fail:[DemoLocalization textForKey:@"vci.error.notificationOffset" arguments:@{@"offset": [NSString stringWithFormat:@"%lu", (unsigned long)self.receivedBytes]}]];
        return;
    }
    self.receivedBytes = end;
    if (end == self.expected.length) {
        self.verified = YES;
        self.trace([DemoLocalization textForKey:@"vci.trace.notificationMatched" arguments:@{@"uuid": self.characteristicID.UUIDString, @"bytes": [NSString stringWithFormat:@"%lu", (unsigned long)end]}]);
        [self.central cancelPeripheralConnection:peripheral];
    }
}

- (void)fail:(NSString *)message {
    [self finish:[NSError errorWithDomain:@"BLE2WiFiObjCDemo" code:1
                                userInfo:@{NSLocalizedDescriptionKey: message}]];
}

- (void)finish:(NSError *)error {
    if (self.done) return;
    self.done = YES;
    [self.central stopScan];
    if (self.peripheral && self.peripheral.state != CBPeripheralStateDisconnected) {
        [self.central cancelPeripheralConnection:self.peripheral];
    }
    self.finished(error);
}
@end
