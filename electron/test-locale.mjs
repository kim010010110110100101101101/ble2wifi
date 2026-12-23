// Existing Electron tests assert the original Chinese diagnostics. Run them in zh-CN unless the
// caller explicitly chose a language; the i18n tests spawn explicit default-English subprocesses.
if (process.env.BLE2WIFI_LANG === undefined || process.env.BLE2WIFI_LANG === '') {
  process.env.BLE2WIFI_LANG = 'zh-CN';
}
