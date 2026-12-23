#import <Foundation/Foundation.h>

NS_ASSUME_NONNULL_BEGIN

/// Language identifiers used by the Demo localization helper.
FOUNDATION_EXPORT NSString * const DemoLanguageEnglish;
FOUNDATION_EXPORT NSString * const DemoLanguageSimplifiedChinese;

/// UserDefaults key storing an explicit language choice made in the Demo UI.
FOUNDATION_EXPORT NSString * const DemoLocalizationLanguageKey;

/// Lightweight in-code localization shared by the Swift and Objective-C Demos.
///
/// The catalog is embedded in DemoLocalization.m (no .lproj resources). English
/// is the default and the fallback for missing keys. When the system preferred
/// language starts with "zh", Simplified Chinese is used. An explicit choice
/// from the Demo UI is persisted in NSUserDefaults and takes precedence.
@interface DemoLocalization : NSObject

/// Effective language: the persisted choice, otherwise the system preference.
+ (NSString *)language;

/// Language derived from NSLocale.preferredLanguages (English unless zh-*).
+ (NSString *)systemLanguage;

/// Persists an explicit language choice (en or zh-Hans). Invalid input is ignored.
+ (void)setLanguage:(NSString *)language;

/// Clears the explicit choice so the system preference is followed again.
+ (void)useSystemLanguage;

/// YES when no explicit language choice is stored.
+ (BOOL)usesSystemLanguage;

/// Localized string for a key; falls back to English, then to the key itself.
+ (NSString *)textForKey:(NSString *)key;

/// Localized template with `{name}` tokens replaced by the supplied values.
+ (NSString *)textForKey:(NSString *)key arguments:(nullable NSDictionary<NSString *, NSString *> *)arguments;

/// Native display name for a language option ("English" or the Chinese name).
+ (NSString *)displayNameForLanguage:(NSString *)language;

@end

NS_ASSUME_NONNULL_END
