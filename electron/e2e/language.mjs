// Shared UI language setup for browser and native Electron e2e suites.
export const LANGUAGE_STORAGE_KEY = 'ble2wifi.ui.language';
export const ENGLISH = 'en';
export const SIMPLIFIED_CHINESE = 'zh-CN';

// The existing suites assert the original Chinese copy. Select Simplified Chinese explicitly
// before the renderer boots so those assertions stay unchanged and independent of the default.
export async function useChinese(page) {
  await page.addInitScript(({ key, value }) => {
    try { window.localStorage.setItem(key, value); } catch {}
  }, { key: LANGUAGE_STORAGE_KEY, value: SIMPLIFIED_CHINESE });
}
