#import <UIKit/UIKit.h>
#import "DemoLocalization.h"

NS_ASSUME_NONNULL_BEGIN

@protocol BLEConsoleEvents <NSObject>
- (void)consoleUpdated;
- (void)consoleLog:(NSString *)message;
@end

@interface DemoCharacteristic : NSObject
@property (nonatomic, readonly) NSString *label;
@property (nonatomic, readonly) NSUInteger properties;
@property (nonatomic, readonly, getter=isNotifying) BOOL notifying;
- (instancetype)initWithLabel:(NSString *)label properties:(NSUInteger)properties notifying:(BOOL)notifying;
@end

@protocol DemoBLESession <NSObject>
@property (nonatomic, weak, nullable) id<BLEConsoleEvents> events;
@property (nonatomic, readonly) NSString *status;
@property (nonatomic, readonly) NSArray<NSString *> *devices;
@property (nonatomic, readonly) NSArray<DemoCharacteristic *> *channels;
@property (nonatomic, readonly) BOOL scanning;
@property (nonatomic, readonly) BOOL linked;
@property (nonatomic, readonly) BOOL connecting;
@property (nonatomic, readonly) BOOL sending;
- (void)scanAt:(NSString *)endpoint token:(nullable NSString *)token NS_SWIFT_NAME(scan(endpoint:token:));
- (void)stopScan;
- (void)connectAtIndex:(NSInteger)index NS_SWIFT_NAME(connect(index:));
- (void)disconnect;
- (void)discover;
- (void)subscribeAtIndex:(NSInteger)index enabled:(BOOL)enabled NS_SWIFT_NAME(subscribe(index:enabled:));
- (void)readAtIndex:(NSInteger)index NS_SWIFT_NAME(read(index:));
- (void)writeData:(NSData *)data atIndex:(NSInteger)index acknowledged:(BOOL)acknowledged fragment:(BOOL)fragment NS_SWIFT_NAME(write(data:index:acknowledged:fragment:));
- (void)reset;
@end

@interface BLEConsole : UIViewController
- (instancetype)initWithSession:(id<DemoBLESession>)session titleKey:(NSString *)titleKey usesBridge:(BOOL)usesBridge
    NS_SWIFT_NAME(init(session:titleKey:usesBridge:));
@end

NSData * _Nullable DemoHexData(NSString * _Nullable text);
NSString *DemoBLEHex(NSData *data);

NS_ASSUME_NONNULL_END
