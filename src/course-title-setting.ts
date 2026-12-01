import { browser } from 'wxt/browser';
import { watchLocalSetting } from './local-setting';

export type CourseTitleDestination = 'home' | 'weekly';
const key = 'courseTitleDestination';

export function watchCourseTitleDestination(
  signal: AbortSignal,
  changed: (destination: CourseTitleDestination) => void,
): Promise<void> {
  return watchLocalSetting(key, signal, value => changed(value === 'weekly' ? 'weekly' : 'home'));
}

export function setCourseTitleDestination(destination: CourseTitleDestination): Promise<void> {
  return browser.storage.local.set({ [key]: destination });
}
