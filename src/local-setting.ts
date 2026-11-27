import { browser } from 'wxt/browser';

export async function watchLocalSetting(
  key: string,
  signal: AbortSignal,
  changed: (value: unknown) => void,
): Promise<void> {
  if (signal.aborted) return;
  let updated = false;
  const listener: Parameters<typeof browser.storage.onChanged.addListener>[0] = (changes, area) => {
    if (area !== 'local' || !Object.hasOwn(changes, key) || signal.aborted) return;
    updated = true;
    changed(changes[key]?.newValue);
  };
  browser.storage.onChanged.addListener(listener);
  signal.addEventListener('abort', () => browser.storage.onChanged.removeListener(listener), { once: true });
  try {
    const values = await browser.storage.local.get(key);
    if (!signal.aborted && !updated) changed(values[key]);
  } catch (error) {
    if (!signal.aborted) throw error;
  }
}
