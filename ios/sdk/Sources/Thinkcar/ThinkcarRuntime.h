#import <CoreBluetooth/CoreBluetooth.h>

@protocol BLE2WiFiThinkcarService <NSObject>
@property (nonatomic, readonly) NSString *service;
@property (nonatomic, readonly) NSString *writeCharacteristicStr;
@property (nonatomic, readonly) NSString *readAndWriteCharacteristicStr;
@property (nonatomic, readonly) NSString *notifyCharacteristicStr;
@end

@protocol BLE2WiFiThinkcarStateDelegate <NSObject>
- (void)bluetoothManager:(id)manager didUpdateState:(NSUInteger)state;
@end

@protocol BLE2WiFiThinkcarManager <CBCentralManagerDelegate, CBPeripheralDelegate>
@property (nonatomic, readonly) CBCentralManager *centralManager;
@property (nonatomic, readonly) NSInteger workMode;
@property (nonatomic, readonly) NSUInteger supplier;
@property (nonatomic) NSUInteger state;
@property (nonatomic, readonly) id<BLE2WiFiThinkcarService> currentPeripheralService;
@property (nonatomic, weak) id tdelegate;
@property (nonatomic, weak, readonly) id stateDelegate;
@end

BOOL BLE2WiFiIsThinkcarMockCentral(CBCentralManager *central);
BOOL BLE2WiFiInstallThinkcarCommunication(void);
void BLE2WiFiAbortThinkcarRequests(CBCentralManager *central);
