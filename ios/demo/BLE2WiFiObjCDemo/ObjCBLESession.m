#import "ObjCBLESession.h"
#import "BLEMode.h"

@interface ObjCBLESession () <CBCentralManagerDelegate, CBPeripheralDelegate>
@property (nonatomic, copy) NSString *statusKey;
@property (nonatomic, copy) NSDictionary<NSString *, NSString *> *statusArguments;
@property (nonatomic, copy, nullable) NSString *statusMessage;
@property (nonatomic, copy) NSArray<NSString *> *devices;
@property (nonatomic) BOOL scanning;
@property (nonatomic) BOOL linked;
@property (nonatomic) BOOL connecting;
@property (nonatomic) BOOL sending;
@property (nonatomic, strong) CBCentralManager *central;
@property (nonatomic, strong) CBPeripheral *peripheral;
@property (nonatomic, strong) NSMutableArray<CBPeripheral *> *found;
@property (nonatomic, copy) NSArray<CBCharacteristic *> *characteristics;
@property (nonatomic, strong) NSMutableSet<CBUUID *> *pendingServices;
@property (nonatomic) NSUInteger scanTicket;
@property (nonatomic) NSUInteger linkTicket;
@property (nonatomic) NSUInteger writeTicket;
@end

@implementation ObjCBLESession
@synthesize events = _events;

- (instancetype)init {
    self = [super init];
    if (self) {
        _statusKey = @"status.ready";
        _statusArguments = @{};
        _devices = @[];
        _found = [NSMutableArray array];
        _characteristics = @[];
        _pendingServices = [NSMutableSet set];
    }
    return self;
}

- (NSString *)status {
    if (self.statusMessage) return self.statusMessage;
    return [DemoLocalization textForKey:self.statusKey arguments:self.statusArguments];
}

- (NSArray<DemoCharacteristic *> *)channels {
    NSMutableArray *channels = [NSMutableArray array];
    for (CBCharacteristic *characteristic in self.characteristics) {
        [channels addObject:[[DemoCharacteristic alloc] initWithLabel:[self label:characteristic]
            properties:characteristic.properties notifying:characteristic.isNotifying]];
    }
    return channels;
}

- (void)scanAt:(NSString *)endpoint token:(NSString *)token {
    if (self.linked || self.connecting || self.scanning) return;
    [self resetSession];
#if BLE2WIFI
    NSCharacterSet *whitespace = NSCharacterSet.whitespaceAndNewlineCharacterSet;
    NSString *bearer = [token stringByTrimmingCharactersInSet:whitespace];
    NSError *error = nil;
    if (![BLE2WiFiBridge configureWithEndpoint:endpoint bearerToken:bearer.length ? bearer : nil
        allowInsecure:YES error:&error]) {
        if (error) {
            [self update:error.localizedDescription];
        } else {
            [self updateKey:@"error.invalidEndpoint"];
        }
        return;
    }
#endif
    self.scanning = YES;
    self.central = [[CBCentralManager alloc] initWithDelegate:self queue:dispatch_get_main_queue()];
    [self updateKey:@"status.startingScan"];
    NSUInteger ticket = ++self.scanTicket;
    __weak ObjCBLESession *weakSelf = self;
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 12 * NSEC_PER_SEC), dispatch_get_main_queue(), ^{
        if (weakSelf.scanTicket == ticket) [weakSelf stopScan];
    });
}

- (void)stopScan {
    if (!self.scanning) return;
    self.scanTicket++;
    self.scanning = NO;
    [self.central stopScan];
    if (self.found.count) {
        [self updateKey:@"status.scanStoppedFound" arguments:@{@"count": [NSString stringWithFormat:@"%lu", (unsigned long)self.found.count]}];
    } else {
        [self updateKey:@"status.scanStoppedNone"];
    }
}

- (void)connectAtIndex:(NSInteger)index {
    if (self.linked || self.connecting || index < 0 || (NSUInteger)index >= self.found.count || self.central.state != CBManagerStatePoweredOn) return;
    [self stopScan];
    self.peripheral = self.found[index];
    self.peripheral.delegate = self;
    self.connecting = YES;
    [self.central connectPeripheral:self.peripheral options:nil];
    [self updateKey:@"status.connecting" arguments:@{@"name": self.peripheral.name ?: self.peripheral.identifier.UUIDString}];
    [self linkTimeoutKey:@"status.connectTimeout"];
}

- (void)disconnect {
    if (!self.peripheral || (!self.linked && !self.connecting)) return;
    [self.central cancelPeripheralConnection:self.peripheral];
    self.linked = NO;
    self.connecting = YES;
    [self clearChannels];
    [self updateKey:@"status.disconnecting"];
    [self linkTimeoutKey:@"status.disconnectTimeout"];
}

- (void)linkTimeoutKey:(NSString *)key {
    NSUInteger ticket = ++self.linkTicket;
    __weak ObjCBLESession *weakSelf = self;
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 12 * NSEC_PER_SEC), dispatch_get_main_queue(), ^{
        ObjCBLESession *session = weakSelf;
        if (session.linkTicket != ticket || !session.connecting) return;
        [session resetSession];
        [session updateKey:key];
    });
}

- (void)discover {
    if (!self.linked || self.sending) return;
    self.characteristics = @[];
    [self.pendingServices removeAllObjects];
    [self.peripheral discoverServices:nil];
    [self.events consoleLog:[DemoLocalization textForKey:@"status.discoveringServices"]];
    [self.events consoleUpdated];
}

- (CBCharacteristic *)channelAt:(NSInteger)index {
    if (!self.linked || index < 0 || (NSUInteger)index >= self.characteristics.count) return nil;
    return self.characteristics[index];
}

- (void)subscribeAtIndex:(NSInteger)index enabled:(BOOL)enabled {
    CBCharacteristic *channel = [self channelAt:index];
    if (channel.properties & (CBCharacteristicPropertyNotify | CBCharacteristicPropertyIndicate)) {
        [self.peripheral setNotifyValue:enabled forCharacteristic:channel];
    }
}

- (void)readAtIndex:(NSInteger)index {
    CBCharacteristic *channel = [self channelAt:index];
    if (channel.properties & CBCharacteristicPropertyRead) {
        [self.events consoleLog:[@"READ " stringByAppendingString:[self label:channel]]];
        [self.peripheral readValueForCharacteristic:channel];
    }
}

- (void)writeData:(NSData *)data atIndex:(NSInteger)index acknowledged:(BOOL)acknowledged fragment:(BOOL)fragment {
    CBCharacteristic *channel = [self channelAt:index];
    CBCharacteristicWriteType type = acknowledged ? CBCharacteristicWriteWithResponse : CBCharacteristicWriteWithoutResponse;
    NSUInteger property = acknowledged ? CBCharacteristicPropertyWrite : CBCharacteristicPropertyWriteWithoutResponse;
    if (!data.length || self.sending || !(channel.properties & property)) return;
    NSUInteger limit = [self.peripheral maximumWriteValueLengthForType:type];
    if (fragment ? (acknowledged || limit < 20) : data.length > limit) {
        NSString *messageKey = fragment ? @"error.fragmentRequiresNoResponse" : @"error.writeExceedsLimit";
        [self.events consoleLog:[DemoLocalization textForKey:messageKey arguments:@{
            @"limit": [NSString stringWithFormat:@"%lu", (unsigned long)limit]
        }]];
        return;
    }
    self.sending = YES;
    [self.events consoleLog:[NSString stringWithFormat:@"TX %@ · %lu B\ntcblesend: %@",
                             [self label:channel], (unsigned long)data.length, DemoBLEHex(data)]];
    NSUInteger ticket = ++self.writeTicket;
    [self.events consoleUpdated];
    if (acknowledged) {
        [self transmit:data channel:channel type:type];
        __weak ObjCBLESession *weakSelf = self;
        dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 10 * NSEC_PER_SEC), dispatch_get_main_queue(), ^{
            if (weakSelf.writeTicket == ticket) [weakSelf finishWrite:[DemoLocalization textForKey:@"error.writeAckTimeout"]];
        });
    } else {
        [self writeNext:data offset:0 step:fragment ? 20 : data.length channel:channel ticket:ticket deadline:[NSDate dateWithTimeIntervalSinceNow:20]];
    }
}

- (void)writeNext:(NSData *)data offset:(NSUInteger)offset step:(NSUInteger)step channel:(CBCharacteristic *)channel ticket:(NSUInteger)ticket deadline:(NSDate *)deadline {
    if (!self.linked || !self.sending || self.writeTicket != ticket) return;
    if (deadline.timeIntervalSinceNow <= 0) { [self finishWrite:[DemoLocalization textForKey:@"error.sendTimeout"]]; return; }
    NSUInteger next = offset;
    if (self.peripheral.canSendWriteWithoutResponse) {
        next = MIN(offset + step, data.length);
        [self transmit:[data subdataWithRange:NSMakeRange(offset, next - offset)] channel:channel type:CBCharacteristicWriteWithoutResponse];
    }
    if (next == data.length) { [self finishWrite:[DemoLocalization textForKey:@"log.sendCompleteWithoutResponse"]]; return; }
    __weak ObjCBLESession *weakSelf = self;
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 10 * NSEC_PER_MSEC), dispatch_get_main_queue(), ^{
        [weakSelf writeNext:data offset:next step:step channel:channel ticket:ticket deadline:deadline];
    });
}

- (void)transmit:(NSData *)data channel:(CBCharacteristic *)channel type:(CBCharacteristicWriteType)type {
    [self.peripheral writeValue:data forCharacteristic:channel type:type];
}

- (void)finishWrite:(NSString *)message {
    self.writeTicket++;
    self.sending = NO;
    [self.events consoleLog:message];
    [self.events consoleUpdated];
}

- (void)clearChannels {
    self.writeTicket++;
    self.sending = NO;
    self.characteristics = @[];
    [self.pendingServices removeAllObjects];
}

- (void)resetSession {
    self.scanTicket++;
    self.linkTicket++;
    self.central.delegate = nil;
    [self.central stopScan];
    if (self.peripheral) [self.central cancelPeripheralConnection:self.peripheral];
    self.central = nil;
    self.peripheral = nil;
    self.scanning = NO;
    self.linked = NO;
    self.connecting = NO;
    [self.found removeAllObjects];
    self.devices = @[];
    [self clearChannels];
}

- (void)reset {
    [self resetSession];
    [self updateKey:@"status.sessionReset"];
}

- (NSString *)label:(CBCharacteristic *)channel {
    return [NSString stringWithFormat:@"%@ / %@", channel.service.UUID.UUIDString ?: @"?", channel.UUID.UUIDString];
}

- (void)updateKey:(NSString *)key {
    [self updateKey:key arguments:nil];
}

- (void)updateKey:(NSString *)key arguments:(NSDictionary<NSString *, NSString *> *)arguments {
    self.statusKey = key;
    self.statusArguments = arguments ?: @{};
    self.statusMessage = nil;
    [self.events consoleLog:[DemoLocalization textForKey:key arguments:arguments]];
    [self.events consoleUpdated];
}

- (void)update:(NSString *)message {
    self.statusMessage = message;
    [self.events consoleLog:message];
    [self.events consoleUpdated];
}

- (void)centralManagerDidUpdateState:(CBCentralManager *)central {
    if (central != self.central) return;
    if (central.state == CBManagerStatePoweredOn && self.scanning) {
        [central scanForPeripheralsWithServices:nil options:nil];
        [self updateKey:@"status.scanning"];
    } else if (central.state != CBManagerStatePoweredOn && central.state != CBManagerStateUnknown && central.state != CBManagerStateResetting) {
        CBManagerState state = central.state;
        [self resetSession];
        [self updateKey:@"status.notReady" arguments:@{@"state": [NSString stringWithFormat:@"%ld", (long)state]}];
    }
}

- (void)centralManager:(CBCentralManager *)central didDiscoverPeripheral:(CBPeripheral *)peripheral
     advertisementData:(NSDictionary<NSString *, id> *)advertisementData RSSI:(NSNumber *)RSSI {
    if (central != self.central || !self.scanning) return;
    for (CBPeripheral *known in self.found) if ([known.identifier isEqual:peripheral.identifier]) return;
    [self.found addObject:peripheral];
    NSString *label = [DemoLocalization textForKey:@"device.cell" arguments:@{
        @"name": peripheral.name ?: [DemoLocalization textForKey:@"device.unnamed"],
        @"rssi": [RSSI stringValue]
    }];
#if BLE2WIFI
    if (peripheral.bridgeAddress) label = [label stringByAppendingFormat:@"\n%@", peripheral.bridgeAddress];
#endif
    self.devices = [self.devices arrayByAddingObject:label];
    [self.events consoleLog:[DemoLocalization textForKey:@"log.foundDevice" arguments:@{@"label": label, @"id": peripheral.identifier.UUIDString}]];
    [self.events consoleUpdated];
}

- (void)centralManager:(CBCentralManager *)central didConnectPeripheral:(CBPeripheral *)peripheral {
    if (central != self.central || peripheral != self.peripheral || peripheral.state != CBPeripheralStateConnected) return;
    self.linkTicket++;
    self.connecting = NO;
    self.linked = YES;
    [self updateKey:@"status.connected" arguments:@{@"name": peripheral.name ?: peripheral.identifier.UUIDString}];
}

- (void)centralManager:(CBCentralManager *)central didFailToConnectPeripheral:(CBPeripheral *)peripheral error:(NSError *)error {
    [self linkEnded:central peripheral:peripheral message:error.localizedDescription ?: [DemoLocalization textForKey:@"error.connectionFailed"]];
}

- (void)centralManager:(CBCentralManager *)central didDisconnectPeripheral:(CBPeripheral *)peripheral error:(NSError *)error {
    [self linkEnded:central peripheral:peripheral message:error.localizedDescription ?: [DemoLocalization textForKey:@"status.disconnected"]];
}

- (void)linkEnded:(CBCentralManager *)central peripheral:(CBPeripheral *)peripheral message:(NSString *)message {
    if (central != self.central || peripheral != self.peripheral) return;
    self.linkTicket++;
    self.peripheral = nil;
    self.linked = NO;
    self.connecting = NO;
    [self clearChannels];
    [self update:message];
}

- (void)peripheral:(CBPeripheral *)peripheral didDiscoverServices:(NSError *)error {
    if (!self.linked || peripheral != self.peripheral) return;
    if (error || !peripheral.services.count) { [self.events consoleLog:error.localizedDescription ?: [DemoLocalization textForKey:@"error.noServices"]]; return; }
    for (CBService *service in peripheral.services) [self.pendingServices addObject:service.UUID];
    for (CBService *service in peripheral.services) [peripheral discoverCharacteristics:nil forService:service];
}

- (void)peripheral:(CBPeripheral *)peripheral didDiscoverCharacteristicsForService:(CBService *)service error:(NSError *)error {
    if (!self.linked || peripheral != self.peripheral) return;
    if (error) [self.events consoleLog:error.localizedDescription];
    [self.pendingServices removeObject:service.UUID];
    if (self.pendingServices.count) return;
    NSMutableArray *channels = [NSMutableArray array];
    for (CBService *item in peripheral.services) if (item.characteristics) [channels addObjectsFromArray:item.characteristics];
    self.characteristics = channels;
    [self.events consoleLog:[DemoLocalization textForKey:@"status.discoveredCharacteristics" arguments:@{@"count": [NSString stringWithFormat:@"%lu", (unsigned long)channels.count]}]];
    [self.events consoleUpdated];
}

- (void)peripheral:(CBPeripheral *)peripheral didUpdateNotificationStateForCharacteristic:(CBCharacteristic *)characteristic error:(NSError *)error {
    if (!self.linked || peripheral != self.peripheral) return;
    NSString *stateKey = characteristic.isNotifying ? @"log.subscribed" : @"log.unsubscribed";
    [self.events consoleLog:error.localizedDescription ?: [DemoLocalization textForKey:stateKey arguments:@{@"characteristic": [self label:characteristic]}]];
    [self.events consoleUpdated];
}

- (void)peripheral:(CBPeripheral *)peripheral didUpdateValueForCharacteristic:(CBCharacteristic *)characteristic error:(NSError *)error {
    if (!self.linked || peripheral != self.peripheral) return;
    if (error) { [self.events consoleLog:error.localizedDescription]; return; }
    NSData *value = characteristic.value;
    if (!value) return;
    [self.events consoleLog:[NSString stringWithFormat:@"RX %@ · %lu B\ntcble rcomm: %@",
                             [self label:characteristic], (unsigned long)value.length, DemoBLEHex(value)]];
}

- (void)peripheral:(CBPeripheral *)peripheral didWriteValueForCharacteristic:(CBCharacteristic *)characteristic error:(NSError *)error {
    if (!self.linked || peripheral != self.peripheral || !self.sending) return;
    [self finishWrite:error.localizedDescription ?: [DemoLocalization textForKey:@"log.writeAcknowledged" arguments:@{@"characteristic": [self label:characteristic]}]];
}
@end
