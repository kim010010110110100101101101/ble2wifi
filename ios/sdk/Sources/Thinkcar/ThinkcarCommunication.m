#import "ThinkcarRuntime.h"
#import <objc/runtime.h>

@protocol BLE2WiFiThinkcarCommunication <NSObject>
@property (nonatomic, readonly) id<BLE2WiFiThinkcarManager> bt;
@property (nonatomic, readonly) NSData *receiveData;
- (void)checkExit;
- (void)setErrorCode:(int)error;
- (int)sendData:(NSData *)request;
- (int)sendData:(const void *)request withLength:(int)length;
- (int)send:(NSData *)request recv:(NSMutableData *)response waitTimeOuts:(int)milliseconds;
- (int)send3:(NSData *)request recv:(NSMutableData *)response waitTimeOuts:(int)milliseconds;
- (int)send:(const void *)request slength:(int)length recv:(void *)response rlength:(int)capacity timeOuts:(int)milliseconds;
- (int)receiveData:(void *)response length:(int)capacity timeOuts:(int)milliseconds;
- (int)sendWithoutWrap:(NSData *)request recv:(NSMutableData *)response waitTimeOuts:(int)milliseconds;
- (void)sendWithoutWrap:(NSData *)request tcwaitTimeOuts:(int)milliseconds;
- (void)dataRecived:(NSData *)data withCommStatus:(NSInteger)status;
- (void)resetLock;
@end

@protocol BLE2WiFiThinkcarFramer
+ (NSData *)fillCommandCommon:(NSData *)body;
@end

typedef id<BLE2WiFiThinkcarCommunication> Communication;
enum { Success = 0, CommunicationError = -4, MissingRequest = -10, TimedOut = -14, Disconnected = -19 };

@interface BLE2WiFiPendingResponse : NSObject
@property (nonatomic, strong) NSCondition *condition;
@property (nonatomic, strong) NSRecursiveLock *transaction;
@property (nonatomic, strong) NSData *response;
@property (nonatomic) NSUInteger generation;
@property (nonatomic) int error;
@property (nonatomic) BOOL awaitingResponse;
@property (nonatomic, weak) CBCentralManager *central;
@end

@implementation BLE2WiFiPendingResponse
- (instancetype)init {
    if ((self = [super init])) {
        _condition = [NSCondition new];
        _transaction = [NSRecursiveLock new];
    }
    return self;
}
@end

static char pendingKey;
static NSHashTable<BLE2WiFiPendingResponse *> *pendingResponses;

static BOOL IsMock(Communication communication) {
    return BLE2WiFiIsThinkcarMockCentral(communication.bt.centralManager);
}

static BLE2WiFiPendingResponse *Pending(Communication communication) {
    @synchronized (pendingResponses) {
        BLE2WiFiPendingResponse *pending = objc_getAssociatedObject(communication, &pendingKey);
        if (!pending) {
            pending = [BLE2WiFiPendingResponse new];
            pending.central = communication.bt.centralManager;
            objc_setAssociatedObject(communication, &pendingKey, pending, OBJC_ASSOCIATION_RETAIN_NONATOMIC);
            [pendingResponses addObject:pending];
        }
        return pending;
    }
}

static void Cancel(BLE2WiFiPendingResponse *pending, int error) {
    [pending.condition lock];
    pending.error = error;
    pending.awaitingResponse = NO;
    pending.response = nil;
    [pending.condition broadcast];
    [pending.condition unlock];
}

void BLE2WiFiAbortThinkcarRequests(CBCentralManager *central) {
    @synchronized (pendingResponses) {
        for (BLE2WiFiPendingResponse *pending in pendingResponses.allObjects) {
            if (pending.central == central) Cancel(pending, Disconnected);
        }
    }
}

static int Send(Communication communication, int (^submit)(void)) {
    BLE2WiFiPendingResponse *pending = Pending(communication);
    [pending.transaction lock];
    [pending.condition lock];
    pending.generation++;
    pending.response = nil;
    pending.error = Success;
    pending.awaitingResponse = YES;
    [pending.condition unlock];
    @try {
        int result = submit();
        if (result != Success) Cancel(pending, result);
        return result;
    } @finally {
        [pending.transaction unlock];
    }
}

static NSData *Wait(BLE2WiFiPendingResponse *pending, int milliseconds, int *error) {
    NSDate *deadline = [NSDate dateWithTimeIntervalSinceNow:MAX(milliseconds, 0) / 1000.0];
    [pending.condition lock];
    while (!pending.response && pending.error == Success) {
        if (![pending.condition waitUntilDate:deadline] && !pending.response) break;
    }
    NSData *response = pending.response;
    pending.awaitingResponse = NO;
    pending.response = nil;
    *error = response ? Success : (pending.error ?: TimedOut);
    [pending.condition unlock];
    return response;
}

static int Exchange(Communication communication, int milliseconds, int (^submit)(void),
                    int (^copyResponse)(NSData *)) {
    [communication checkExit];
    BLE2WiFiPendingResponse *pending = Pending(communication);
    [pending.transaction lock];
    @try {
        int error = submit ? submit() : Success;
        NSData *response = error == Success ? Wait(pending, milliseconds, &error) : nil;
        int count = response ? copyResponse(response) : 0;
        if (count < 0) error = count;
        [communication setErrorCode:error];
        return error == Success ? count : error;
    } @finally {
        [pending.transaction unlock];
    }
}

static int StoreData(NSData *response, NSMutableData *output) {
    if (output) [output setData:response];
    return (int)response.length;
}

static int StoreBytes(NSData *response, void *output, int capacity) {
    if (!output || capacity < 0 || response.length > (NSUInteger)capacity) return CommunicationError;
    memcpy(output, response.bytes, response.length);
    return (int)response.length;
}

static int (*originalSendData)(Communication, SEL, NSData *);
static int (*originalSendBytes)(Communication, SEL, const void *, int);
static void (*originalReceive)(Communication, SEL, NSData *, NSInteger);
static void (*originalReset)(Communication, SEL);
static int (*originalSend)(Communication, SEL, NSData *, NSMutableData *, int);
static int (*originalSend3)(Communication, SEL, NSData *, NSMutableData *, int);
static int (*originalWrap)(Communication, SEL, NSData *, NSMutableData *, int);
static void (*originalAsync)(Communication, SEL, NSData *, int);
static int (*originalExchangeBytes)(Communication, SEL, const void *, int, void *, int, int);
static int (*originalWaitBytes)(Communication, SEL, void *, int, int);

static int SendData(Communication communication, SEL selector, NSData *data) {
    if (!IsMock(communication)) return originalSendData(communication, selector, data);
    return Send(communication, ^{ return originalSendData(communication, selector, data); });
}

static int SendBytes(Communication communication, SEL selector, const void *data, int length) {
    if (!IsMock(communication)) return originalSendBytes(communication, selector, data, length);
    if (length < 0 || (!data && length)) {
        [communication setErrorCode:MissingRequest];
        return MissingRequest;
    }
    return Send(communication, ^{ return originalSendBytes(communication, selector, data, length); });
}

static void Receive(Communication communication, SEL selector, NSData *data, NSInteger status) {
    if (!IsMock(communication)) {
        originalReceive(communication, selector, data, status);
        return;
    }
    BLE2WiFiPendingResponse *pending = Pending(communication);
    [pending.condition lock];
    NSUInteger generation = pending.generation;
    [pending.condition unlock];
    originalReceive(communication, selector, data, status);
    NSData *response = [communication.receiveData copy];
    [pending.condition lock];
    if (pending.generation == generation && pending.awaitingResponse && !pending.response) {
        pending.response = response;
        [pending.condition broadcast];
    }
    [pending.condition unlock];
}

static void Reset(Communication communication, SEL selector) {
    if (!IsMock(communication)) originalReset(communication, selector);
    else Cancel(Pending(communication), Disconnected);
}

static int ExchangeData(Communication communication, NSData *data, NSMutableData *output, int milliseconds) {
    return Exchange(communication, milliseconds, ^{
        return data ? [communication sendData:data] : MissingRequest;
    }, ^(NSData *response) { return StoreData(response, output); });
}

static int SendAndReceive(Communication communication, SEL selector, NSData *data, NSMutableData *output, int milliseconds) {
    if (!IsMock(communication)) return originalSend(communication, selector, data, output, milliseconds);
    return ExchangeData(communication, data, output, milliseconds);
}

static int SendAndReceive3(Communication communication, SEL selector, NSData *data, NSMutableData *output, int milliseconds) {
    if (!IsMock(communication)) return originalSend3(communication, selector, data, output, milliseconds);
    return ExchangeData(communication, data, output, milliseconds);
}

static int WrapAndReceive(Communication communication, SEL selector, NSData *body, NSMutableData *output, int milliseconds) {
    if (!IsMock(communication)) return originalWrap(communication, selector, body, output, milliseconds);
    return Exchange(communication, milliseconds, ^{
        Class<BLE2WiFiThinkcarFramer> framer = (Class<BLE2WiFiThinkcarFramer>)NSClassFromString(@"CCommonMethods");
        NSData *request = body ? [framer fillCommandCommon:body] : nil;
        return request ? [communication sendData:request] : MissingRequest;
    }, ^(NSData *response) { return StoreData(response, output); });
}

static void WrapAsync(Communication communication, SEL selector, NSData *body, int milliseconds) {
    if (!IsMock(communication)) {
        originalAsync(communication, selector, body, milliseconds);
        return;
    }
    dispatch_async(dispatch_get_global_queue(QOS_CLASS_DEFAULT, 0), ^{
        [communication sendWithoutWrap:body recv:nil waitTimeOuts:milliseconds];
    });
}

static int SendAndReceiveBytes(Communication communication, SEL selector, const void *data, int length,
                               void *output, int capacity, int milliseconds) {
    if (!IsMock(communication)) return originalExchangeBytes(communication, selector, data, length, output, capacity, milliseconds);
    int count = Exchange(communication, milliseconds, ^{
        return [communication sendData:data withLength:length];
    }, ^(NSData *response) { return StoreBytes(response, output, capacity); });
    return MAX(count, 0);
}

static int ReceiveBytes(Communication communication, SEL selector, void *output, int capacity, int milliseconds) {
    if (!IsMock(communication)) return originalWaitBytes(communication, selector, output, capacity, milliseconds);
    int count = Exchange(communication, milliseconds, nil, ^(NSData *response) {
        return StoreBytes(response, output, capacity);
    });
    return count == TimedOut ? 0 : count;
}

BOOL BLE2WiFiInstallThinkcarCommunication(void) {
    Class communication = NSClassFromString(@"Communication");
    if (!communication) return NO;
    struct Hook { SEL selector; IMP replacement; IMP *original; };
    struct Hook hooks[] = {
        { @selector(sendData:), (IMP)SendData, (IMP *)&originalSendData },
        { @selector(sendData:withLength:), (IMP)SendBytes, (IMP *)&originalSendBytes },
        { @selector(dataRecived:withCommStatus:), (IMP)Receive, (IMP *)&originalReceive },
        { @selector(resetLock), (IMP)Reset, (IMP *)&originalReset },
        { @selector(send:recv:waitTimeOuts:), (IMP)SendAndReceive, (IMP *)&originalSend },
        { @selector(send3:recv:waitTimeOuts:), (IMP)SendAndReceive3, (IMP *)&originalSend3 },
        { @selector(sendWithoutWrap:recv:waitTimeOuts:), (IMP)WrapAndReceive, (IMP *)&originalWrap },
        { @selector(sendWithoutWrap:tcwaitTimeOuts:), (IMP)WrapAsync, (IMP *)&originalAsync },
        { @selector(send:slength:recv:rlength:timeOuts:), (IMP)SendAndReceiveBytes, (IMP *)&originalExchangeBytes },
        { @selector(receiveData:length:timeOuts:), (IMP)ReceiveBytes, (IMP *)&originalWaitBytes }
    };
    for (NSUInteger index = 0; index < sizeof(hooks) / sizeof(*hooks); index++) {
        if (!class_getInstanceMethod(communication, hooks[index].selector)) {
            NSLog(@"[BLE2WiFi] Communication selector missing: %@", NSStringFromSelector(hooks[index].selector));
            return NO;
        }
    }
    pendingResponses = [NSHashTable weakObjectsHashTable];
    for (NSUInteger index = 0; index < sizeof(hooks) / sizeof(*hooks); index++) {
        struct Hook hook = hooks[index];
        Method method = class_getInstanceMethod(communication, hook.selector);
        *hook.original = method_setImplementation(method, hook.replacement);
    }
    return YES;
}
