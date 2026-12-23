// Locale isolation for the legacy test suite.
// Existing simulator tests assert Chinese diagnostics; run them under zh-CN by default.
// Locale-specific tests spawn subprocesses with BLE2WIFI_LANG removed (or pass --lang en).
if (!process.env.BLE2WIFI_LANG) process.env.BLE2WIFI_LANG = 'zh-CN';
