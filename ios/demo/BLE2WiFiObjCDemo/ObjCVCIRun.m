#import "ObjCVCIRun.h"
#import "BLEMode.h"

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
    NSURL *url = [NSURL URLWithString:endpoint];
    if (!url) { [self fail:@"Invalid WebSocket URL"]; return; }
    NSError *error = nil;
    if (![BLE2WiFiBridge configureWithURL:url bearerToken:bearerToken allowInsecure:YES error:&error]) {
        [self fail:error.localizedDescription ?: @"WebSocket configuration failed"];
        return;
    }
#endif
    __weak ObjCVCIRun *weakSelf = self;
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 15 * NSEC_PER_SEC), dispatch_get_main_queue(), ^{
        [weakSelf fail:@"Test timed out"];
    });
    self.trace(@"Waiting for central");
    self.central = [[CBCentralManager alloc] initWithDelegate:self queue:dispatch_get_main_queue()];
}

- (void)centralManagerDidUpdateState:(CBCentralManager *)central {
    if (self.done) return;
    if (central.state == CBManagerStatePoweredOn) {
        self.trace(@"Scan  FFF0");
        [central scanForPeripheralsWithServices:@[self.serviceID] options:nil];
    } else if (central.state != CBManagerStateUnknown && central.state != CBManagerStateResetting) {
        [self fail:[NSString stringWithFormat:@"Central not ready (%ld); check the simulator or Bluetooth", (long)central.state]];
    }
}

- (void)centralManager:(CBCentralManager *)central didDiscoverPeripheral:(CBPeripheral *)peripheral
     advertisementData:(NSDictionary<NSString *, id> *)advertisementData RSSI:(NSNumber *)RSSI {
    if (self.done || self.peripheral) return;
    [central stopScan];
    self.peripheral = peripheral;
    self.trace([NSString stringWithFormat:@"Found  %@ [%@ dBm]", peripheral.name ?: peripheral.identifier.UUIDString, RSSI]);
#if BLE2WIFI
    if (peripheral.bridgeAddress) self.trace([@"MAC  " stringByAppendingString:peripheral.bridgeAddress]);
#endif
    [central connectPeripheral:peripheral options:nil];
}

- (void)centralManager:(CBCentralManager *)central didConnectPeripheral:(CBPeripheral *)peripheral {
    if (self.done) return;
    self.trace(@"Connected");
    peripheral.delegate = self;
    [peripheral discoverServices:@[self.serviceID]];
}

- (void)centralManager:(CBCentralManager *)central didFailToConnectPeripheral:(CBPeripheral *)peripheral error:(NSError *)error {
    [self fail:error.localizedDescription ?: @"Connection failed"];
}

- (void)centralManager:(CBCentralManager *)central didDisconnectPeripheral:(CBPeripheral *)peripheral error:(NSError *)error {
    if (self.done) return;
    if (error || !self.verified) { [self fail:error.localizedDescription ?: @"Unexpected disconnect"]; return; }
    self.trace(@"Disconnected");
    [self finish:nil];
}

- (void)peripheral:(CBPeripheral *)peripheral didDiscoverServices:(NSError *)error {
    if (self.done) return;
    if (error) { [self fail:error.localizedDescription]; return; }
    for (CBService *service in peripheral.services) {
        if (![service.UUID isEqual:self.serviceID]) continue;
        self.trace(@"Service  FFF0");
        [peripheral discoverCharacteristics:@[self.characteristicID, self.writeID] forService:service];
        return;
    }
    [self fail:@"Service FFF0 not found"];
}

- (void)peripheral:(CBPeripheral *)peripheral didDiscoverCharacteristicsForService:(CBService *)service error:(NSError *)error {
    if (self.done) return;
    if (error) { [self fail:error.localizedDescription]; return; }
    CBCharacteristic *notify = nil;
    for (CBCharacteristic *characteristic in service.characteristics) {
        if ([characteristic.UUID isEqual:self.characteristicID]) notify = characteristic;
        if ([characteristic.UUID isEqual:self.writeID]) self.writeCharacteristic = characteristic;
    }
    if (!notify) { [self fail:@"Characteristic FFF1 not found"]; return; }
    if (!(self.writeCharacteristic.properties & CBCharacteristicPropertyWriteWithoutResponse) ||
        !(notify.properties & CBCharacteristicPropertyNotify)) {
        [self fail:@"VCI requires FFF2 write without response and FFF1 notify"];
        return;
    }
    self.trace(@"Characteristics  FFF2 write / FFF1 notify");
    [peripheral setNotifyValue:YES forCharacteristic:notify];
}

- (void)peripheral:(CBPeripheral *)peripheral didUpdateNotificationStateForCharacteristic:(CBCharacteristic *)characteristic error:(NSError *)error {
    if (self.done) return;
    if (error || !characteristic.isNotifying || !self.writeCharacteristic) { [self fail:error.localizedDescription ?: @"Subscription failed"]; return; }
    self.trace(@"Subscribed");
    for (NSUInteger offset = 0; offset < self.payload.length; offset += 20) {
        NSData *fragment = [self.payload subdataWithRange:NSMakeRange(offset, MIN(20, self.payload.length - offset))];
        [peripheral writeValue:fragment forCharacteristic:self.writeCharacteristic type:CBCharacteristicWriteWithoutResponse];
    }
    self.trace([NSString stringWithFormat:@"Write  FFF2 · %lu B / %lu fragments",
                (unsigned long)self.payload.length, (unsigned long)((self.payload.length + 19) / 20)]);
}

- (void)peripheral:(CBPeripheral *)peripheral didUpdateValueForCharacteristic:(CBCharacteristic *)characteristic error:(NSError *)error {
    if (self.done || self.verified || ![characteristic.UUID isEqual:self.characteristicID]) return;
    NSData *fragment = characteristic.value;
    if (error || fragment.length == 0 || fragment.length > 20) {
        [self fail:error.localizedDescription ?: @"Invalid VCI notification fragment"];
        return;
    }
    NSUInteger end = self.receivedBytes + fragment.length;
    if (end > self.expected.length || ![fragment isEqualToData:[self.expected subdataWithRange:NSMakeRange(self.receivedBytes, fragment.length)]]) {
        [self fail:[NSString stringWithFormat:@"VCI notification does not match at fragment offset %lu", (unsigned long)self.receivedBytes]];
        return;
    }
    self.receivedBytes = end;
    if (end == self.expected.length) {
        self.verified = YES;
        self.trace([NSString stringWithFormat:@"Notification matched  FFF1 · %lu B", (unsigned long)end]);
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
