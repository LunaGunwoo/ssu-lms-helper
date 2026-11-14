import { browser } from 'wxt/browser';
import { logger, setDebugEnabled } from './logging';

const key = 'debugEnabled';

export async function watchDebugSetting(signal: AbortSignal, changed: (enabled: boolean) => void): Promise<void> {
  if (signal.aborted) return;
  let updated = false;
  const listener: Parameters<typeof browser.storage.onChanged.addListener>[0] = (changes, area) => {
    if (area !== 'local' || !Object.hasOwn(changes, key) || signal.aborted) return;
    updated = true;
    changed(changes[key]?.newValue === true);
  };
  browser.storage.onChanged.addListener(listener);
  signal.addEventListener('abort', () => browser.storage.onChanged.removeListener(listener), { once: true });
  try {
    const values = await browser.storage.local.get(key);
    if (!signal.aborted && !updated) changed(values[key] === true);
  } catch (error) {
    if (!signal.aborted) throw error;
  }
}

export function setDebugSetting(enabled: boolean): Promise<void> {
  return browser.storage.local.set({ [key]: enabled });
}

export async function initializeDebugLogging(signal: AbortSignal): Promise<void> {
  try { await watchDebugSetting(signal, setDebugEnabled); }
  catch { if (!signal.aborted) logger.warn('DEBUG_SETTINGS', 'READ_FAILED'); }
}
