// Shared Electron IPC boundary helpers. Kept independent of Electron so unit tests can exercise
// the same sender check, localized errors and localized diagnostics the main process uses.
import { localizeActionValue, localizeErrorMessage } from './i18n.mjs';

export function isTrustedIpcSource(event, window, pageHref) {
  if (!window || !event) return false;
  const webContents = window.webContents;
  return Boolean(webContents && event.sender === webContents &&
    event.senderFrame === webContents.mainFrame && event.senderFrame?.url === pageHref);
}

export function createIpcHandlers({ actions, snapshot, getWindow, pageHref }) {
  return Object.fromEntries(Object.entries(actions).map(([name, handler]) => [name, async (event, ...parameters) => {
    if (!isTrustedIpcSource(event, getWindow(), pageHref)) throw new Error('Invalid IPC source');
    try {
      const value = await handler(...parameters);
      return { state: snapshot(), value: localizeActionValue(name, value) };
    } catch (error) {
      return { state: snapshot(), error: localizeErrorMessage(error) };
    }
  }]));
}
