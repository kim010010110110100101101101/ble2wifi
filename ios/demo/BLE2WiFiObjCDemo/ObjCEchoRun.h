#import <Foundation/Foundation.h>

NS_ASSUME_NONNULL_BEGIN

@interface ObjCEchoRun : NSObject
- (instancetype)initWithPayload:(NSData *)payload
                       expected:(NSData *)expected
                          trace:(void (^)(NSString *))trace
                       finished:(void (^)(NSError * _Nullable))finished;
- (void)startWithEndpoint:(NSString *)endpoint bearerToken:(nullable NSString *)bearerToken;
@end

NS_ASSUME_NONNULL_END
