#import "ObjCEchoRun.h"
#import "BLEMode.h"

@interface ObjCEchoRun () <CBCentralManagerDelegate, CBPeripheralDelegate>
@property (nonatomic, strong) CBCentralManager *central;
@property (nonatomic, strong) CBPeripheral *peripheral;
@property (nonatomic, strong) CBUUID *serviceID;
@property (nonatomic, strong) CBUUID *characteristicID;
@property (nonatomic, copy) NSData *payload;
@property (nonatomic, copy) NSData *expected;
@property (nonatomic, copy) void (^trace)(NSString *);
@property (nonatomic, copy) void (^finished)(NSError *);
@property (nonatomic) BOOL wrote;
@property (nonatomic) BOOL notified;
@property (nonatomic) BOOL reading;
@property (nonatomic) BOOL read;
@property (nonatomic) BOOL done;
@end

@implementation ObjCEchoRun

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
    __weak ObjCEchoRun *weakSelf = self;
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
    if (error || !self.read) { [self fail:error.localizedDescription ?: @"Unexpected disconnect"]; return; }
    self.trace(@"Disconnected");
    [self finish:nil];
}

- (void)peripheral:(CBPeripheral *)peripheral didDiscoverServices:(NSError *)error {
    if (self.done) return;
    if (error) { [self fail:error.localizedDescription]; return; }
    for (CBService *service in peripheral.services) {
        if (![service.UUID isEqual:self.serviceID]) continue;
        self.trace(@"Service  FFF0");
        [peripheral discoverCharacteristics:@[self.characteristicID] forService:service];
        return;
    }
    [self fail:@"Service FFF0 not found"];
}

- (void)peripheral:(CBPeripheral *)peripheral didDiscoverCharacteristicsForService:(CBService *)service error:(NSError *)error {
    if (self.done) return;
    if (error) { [self fail:error.localizedDescription]; return; }
    for (CBCharacteristic *characteristic in service.characteristics) {
        if (![characteristic.UUID isEqual:self.characteristicID]) continue;
        self.trace(@"Characteristic  FFF1");
        [peripheral setNotifyValue:YES forCharacteristic:characteristic];
        return;
    }
    [self fail:@"Characteristic FFF1 not found"];
}

- (void)peripheral:(CBPeripheral *)peripheral didUpdateNotificationStateForCharacteristic:(CBCharacteristic *)characteristic error:(NSError *)error {
    if (self.done) return;
    if (error || !characteristic.isNotifying) { [self fail:error.localizedDescription ?: @"Subscription failed"]; return; }
    self.trace(@"Subscribed");
    [peripheral writeValue:self.payload forCharacteristic:characteristic type:CBCharacteristicWriteWithResponse];
}

- (void)peripheral:(CBPeripheral *)peripheral didWriteValueForCharacteristic:(CBCharacteristic *)characteristic error:(NSError *)error {
    if (self.done) return;
    if (error) { [self fail:error.localizedDescription]; return; }
    self.wrote = YES;
    self.trace([NSString stringWithFormat:@"Write ACK  %lu B", (unsigned long)self.payload.length]);
    [self readWhenReady:peripheral characteristic:characteristic];
}

- (void)peripheral:(CBPeripheral *)peripheral didUpdateValueForCharacteristic:(CBCharacteristic *)characteristic error:(NSError *)error {
    if (self.done || self.read) return;
    if (error || ![characteristic.value isEqualToData:self.expected]) { [self fail:error.localizedDescription ?: @"Response bytes did not match"]; return; }
    if (self.reading) {
        self.read = YES;
        self.trace([NSString stringWithFormat:@"Read matched  %lu B", (unsigned long)self.expected.length]);
        [self.central cancelPeripheralConnection:peripheral];
    } else {
        self.notified = YES;
        self.trace([NSString stringWithFormat:@"Notification matched  %lu B", (unsigned long)self.expected.length]);
        [self readWhenReady:peripheral characteristic:characteristic];
    }
}

- (void)readWhenReady:(CBPeripheral *)peripheral characteristic:(CBCharacteristic *)characteristic {
    if (!self.wrote || !self.notified || self.reading) return;
    self.reading = YES;
    [peripheral readValueForCharacteristic:characteristic];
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
