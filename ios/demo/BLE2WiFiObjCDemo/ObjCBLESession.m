#import "ObjCBLESession.h"
#import "BLEMode.h"

@interface ObjCBLESession () <CBCentralManagerDelegate, CBPeripheralDelegate>
@property (nonatomic, copy) NSString *status;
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
        _status = @"就绪";
        _devices = @[];
        _found = [NSMutableArray array];
        _characteristics = @[];
        _pendingServices = [NSMutableSet set];
    }
    return self;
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
    NSURL *url = [NSURL URLWithString:[endpoint stringByTrimmingCharactersInSet:whitespace]];
    NSString *bearer = [token stringByTrimmingCharactersInSet:whitespace];
    NSError *error = nil;
    if (!url || ![BLE2WiFiBridge configureWithURL:url bearerToken:bearer.length ? bearer : nil allowInsecure:YES error:&error]) {
        [self update:error.localizedDescription ?: @"WebSocket 地址无效"];
        return;
    }
#endif
    self.scanning = YES;
    self.central = [[CBCentralManager alloc] initWithDelegate:self queue:dispatch_get_main_queue()];
    [self update:@"正在启动搜索…"];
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
    [self update:self.found.count ? [NSString stringWithFormat:@"搜索已停止，发现 %lu 台设备", (unsigned long)self.found.count] : @"搜索已停止，未发现设备"];
}

- (void)connectAtIndex:(NSInteger)index {
    if (self.linked || self.connecting || index < 0 || (NSUInteger)index >= self.found.count || self.central.state != CBManagerStatePoweredOn) return;
    [self stopScan];
    self.peripheral = self.found[index];
    self.peripheral.delegate = self;
    self.connecting = YES;
    [self.central connectPeripheral:self.peripheral options:nil];
    [self update:[NSString stringWithFormat:@"正在连接 %@…", self.peripheral.name ?: self.peripheral.identifier.UUIDString]];
    [self linkTimeout:@"连接超时，请重新搜索"];
}

- (void)disconnect {
    if (!self.peripheral || (!self.linked && !self.connecting)) return;
    [self.central cancelPeripheralConnection:self.peripheral];
    self.linked = NO;
    self.connecting = YES;
    [self clearChannels];
    [self update:@"正在断开…"];
    [self linkTimeout:@"断开超时，会话已重置"];
}

- (void)linkTimeout:(NSString *)message {
    NSUInteger ticket = ++self.linkTicket;
    __weak ObjCBLESession *weakSelf = self;
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 12 * NSEC_PER_SEC), dispatch_get_main_queue(), ^{
        ObjCBLESession *session = weakSelf;
        if (session.linkTicket != ticket || !session.connecting) return;
        [session resetSession];
        [session update:message];
    });
}

- (void)discover {
    if (!self.linked || self.sending) return;
    self.characteristics = @[];
    [self.pendingServices removeAllObjects];
    [self.peripheral discoverServices:nil];
    [self.events consoleLog:@"正在发现服务"];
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
        [self.events consoleLog:fragment ? @"20 字节分片需要无响应写入" : [NSString stringWithFormat:@"写入超出 %lu 字节上限", (unsigned long)limit]];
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
            if (weakSelf.writeTicket == ticket) [weakSelf finishWrite:@"写入确认超时"];
        });
    } else {
        [self writeNext:data offset:0 step:fragment ? 20 : data.length channel:channel ticket:ticket deadline:[NSDate dateWithTimeIntervalSinceNow:20]];
    }
}

- (void)writeNext:(NSData *)data offset:(NSUInteger)offset step:(NSUInteger)step channel:(CBCharacteristic *)channel ticket:(NSUInteger)ticket deadline:(NSDate *)deadline {
    if (!self.linked || !self.sending || self.writeTicket != ticket) return;
    if (deadline.timeIntervalSinceNow <= 0) { [self finishWrite:@"发送超时"]; return; }
    NSUInteger next = offset;
    if (self.peripheral.canSendWriteWithoutResponse) {
        next = MIN(offset + step, data.length);
        [self transmit:[data subdataWithRange:NSMakeRange(offset, next - offset)] channel:channel type:CBCharacteristicWriteWithoutResponse];
    }
    if (next == data.length) { [self finishWrite:@"发送完成（无响应写入）"]; return; }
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
    [self update:@"会话已重置"];
}

- (NSString *)label:(CBCharacteristic *)channel {
    return [NSString stringWithFormat:@"%@ / %@", channel.service.UUID.UUIDString ?: @"?", channel.UUID.UUIDString];
}

- (void)update:(NSString *)message {
    self.status = message;
    [self.events consoleLog:message];
    [self.events consoleUpdated];
}

- (void)centralManagerDidUpdateState:(CBCentralManager *)central {
    if (central != self.central) return;
    if (central.state == CBManagerStatePoweredOn && self.scanning) {
        [central scanForPeripheralsWithServices:nil options:nil];
        [self update:@"正在搜索蓝牙…"];
    } else if (central.state != CBManagerStatePoweredOn && central.state != CBManagerStateUnknown && central.state != CBManagerStateResetting) {
        CBManagerState state = central.state;
        [self resetSession];
        [self update:[NSString stringWithFormat:@"蓝牙或 WebSocket 未就绪（%ld）", (long)state]];
    }
}

- (void)centralManager:(CBCentralManager *)central didDiscoverPeripheral:(CBPeripheral *)peripheral
     advertisementData:(NSDictionary<NSString *, id> *)advertisementData RSSI:(NSNumber *)RSSI {
    if (central != self.central || !self.scanning) return;
    for (CBPeripheral *known in self.found) if ([known.identifier isEqual:peripheral.identifier]) return;
    [self.found addObject:peripheral];
    NSString *label = [NSString stringWithFormat:@"%@ · %@ dBm", peripheral.name ?: @"未命名设备", RSSI];
#if BLE2WIFI
    if (peripheral.bridgeAddress) label = [label stringByAppendingFormat:@"\n%@", peripheral.bridgeAddress];
#endif
    self.devices = [self.devices arrayByAddingObject:label];
    [self.events consoleLog:[NSString stringWithFormat:@"发现 %@ · %@", label, peripheral.identifier.UUIDString]];
    [self.events consoleUpdated];
}

- (void)centralManager:(CBCentralManager *)central didConnectPeripheral:(CBPeripheral *)peripheral {
    if (central != self.central || peripheral != self.peripheral || peripheral.state != CBPeripheralStateConnected) return;
    self.linkTicket++;
    self.connecting = NO;
    self.linked = YES;
    [self update:[@"已连接 " stringByAppendingString:peripheral.name ?: peripheral.identifier.UUIDString]];
}

- (void)centralManager:(CBCentralManager *)central didFailToConnectPeripheral:(CBPeripheral *)peripheral error:(NSError *)error {
    [self linkEnded:central peripheral:peripheral message:error.localizedDescription ?: @"蓝牙连接失败"];
}

- (void)centralManager:(CBCentralManager *)central didDisconnectPeripheral:(CBPeripheral *)peripheral error:(NSError *)error {
    [self linkEnded:central peripheral:peripheral message:error.localizedDescription ?: @"蓝牙已断开"];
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
    if (error || !peripheral.services.count) { [self.events consoleLog:error.localizedDescription ?: @"未发现服务"]; return; }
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
    [self.events consoleLog:[NSString stringWithFormat:@"已发现 %lu 个特征", (unsigned long)channels.count]];
    [self.events consoleUpdated];
}

- (void)peripheral:(CBPeripheral *)peripheral didUpdateNotificationStateForCharacteristic:(CBCharacteristic *)characteristic error:(NSError *)error {
    if (!self.linked || peripheral != self.peripheral) return;
    [self.events consoleLog:error.localizedDescription ?: [NSString stringWithFormat:@"%@ %@", characteristic.isNotifying ? @"已订阅" : @"已取消订阅", [self label:characteristic]]];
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
    [self finishWrite:error.localizedDescription ?: [@"写入已确认 " stringByAppendingString:[self label:characteristic]]];
}
@end
