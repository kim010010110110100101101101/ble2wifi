// Test locale bootstrap: legacy assertions in scripts/*.test.mjs expect the original Chinese
// messages. Default BLE2WIFI_LANG to zh-CN for the test process only when it is unset;
// new i18n tests spawn locale-free subprocesses to verify the English default.
if (!process.env.BLE2WIFI_LANG || !process.env.BLE2WIFI_LANG.trim()) process.env.BLE2WIFI_LANG = 'zh-CN';
