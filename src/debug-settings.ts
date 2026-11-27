import { browser } from 'wxt/browser';
import { logger, setDebugEnabled } from './logging';
import { watchLocalSetting } from './local-setting';

const key = 'debugEnabled';

export function watchDebugSetting(signal: AbortSignal, changed: (enabled: boolean) => void): Promise<void> {
  return watchLocalSetting(key, signal, value => changed(value === true));
}

export function setDebugSetting(enabled: boolean): Promise<void> {
  return browser.storage.local.set({ [key]: enabled });
}

export async function initializeDebugLogging(signal: AbortSignal): Promise<void> {
  try { await watchDebugSetting(signal, setDebugEnabled); }
  catch { if (!signal.aborted) logger.warn('DEBUG_SETTINGS', 'READ_FAILED'); }
}
