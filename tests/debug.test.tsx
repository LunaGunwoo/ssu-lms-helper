// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { initializeDebugLogging, setDebugSetting, watchDebugSetting } from '../src/debug-settings';
import { logger, setDebugEnabled } from '../src/logging';
import { DebugPopup } from '../src/ui/debug-popup';

type Listener = (changes: Record<string, { newValue?: unknown }>, area: string) => void;
const storage = vi.hoisted(() => ({ get: vi.fn(), set: vi.fn(), listeners: new Set<Listener>() }));
vi.mock('wxt/browser', () => ({ browser: { storage: {
  local: { get: storage.get, set: storage.set },
  onChanged: { addListener: (fn: Listener) => storage.listeners.add(fn), removeListener: (fn: Listener) => storage.listeners.delete(fn) },
} } }));
const controllers: AbortController[] = [];
const signal = () => { const controller = new AbortController(); controllers.push(controller); return controller.signal; };
function notify(value: unknown, area = 'local', key = 'debugEnabled') {
  storage.listeners.forEach(fn => fn({ [key]: { newValue: value } }, area));
}
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  setDebugEnabled(false);
  storage.get.mockReset().mockResolvedValue({});
  storage.set.mockReset().mockImplementation(async data => notify(data.debugEnabled));
  vi.spyOn(console, 'info').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'table').mockImplementation(() => {});
});
afterEach(() => {
  controllers.splice(0).forEach(controller => controller.abort());
  expect(storage.listeners.size).toBe(0);
  vi.restoreAllMocks(); vi.unstubAllGlobals();
  document.body.innerHTML = '';
});

it.each([undefined, false, 'true', null, true])('enables debug only for a stored boolean true: %s', async value => {
  storage.get.mockResolvedValue({ debugEnabled: value });
  await initializeDebugLogging(signal());
  expect(logger.debugEnabled).toBe(value === true);
  expect(storage.get).toHaveBeenCalledExactlyOnceWith('debugEnabled');
});

it('updates live, ignores unrelated settings and removes subscriptions on exit', async () => {
  await initializeDebugLogging(signal());
  notify(true, 'sync'); notify(true, 'local', 'other');
  expect(logger.debugEnabled).toBe(false);
  notify(true); expect(logger.debugEnabled).toBe(true);
  notify(undefined); expect(logger.debugEnabled).toBe(false);
  expect(storage.get).toHaveBeenCalledOnce();
  expect(storage.set).not.toHaveBeenCalled();
});

it.each([true, false])('does not overwrite a newer change with a stale initial read: %s', async latest => {
  let release!: (data: unknown) => void;
  storage.get.mockReturnValue(new Promise(resolve => { release = resolve; }));
  const pending = initializeDebugLogging(signal());
  notify(latest); release({ debugEnabled: !latest });
  await pending;
  expect(logger.debugEnabled).toBe(latest);
});

it('ignores initialization results after abort and does not subscribe if already aborted', async () => {
  let release!: (data: unknown) => void;
  storage.get.mockReturnValue(new Promise(resolve => { release = resolve; }));
  const callback = vi.fn(); const current = signal();
  const pending = watchDebugSetting(current, callback);
  controllers.at(-1)!.abort(); release({ debugEnabled: true });
  await pending;
  await watchDebugSetting(current, callback);
  expect(callback).not.toHaveBeenCalled();
  expect(storage.get).toHaveBeenCalledOnce();
});

it('continues in normal mode after a read error without exposing the error text', async () => {
  storage.get.mockRejectedValue(new Error('private storage error'));
  await expect(initializeDebugLogging(signal())).resolves.toBeUndefined();
  expect(logger.debugEnabled).toBe(false);
  expect(console.warn).toHaveBeenCalledExactlyOnceWith('[ssu-lms-helper]', 'DEBUG_SETTINGS', 'READ_FAILED');
  notify(true); expect(logger.debugEnabled).toBe(true);
});

it('suppresses details in normal mode and preserves diagnostics in debug mode', () => {
  const rows = [{ title: 'Fixture' }]; const detail = { count: 1 };
  logger.info('COURSES', 'CONFIRMED', detail); logger.table(rows); logger.warn('COURSES', 'REQUEST_FAILED', detail);
  expect(console.info).not.toHaveBeenCalled(); expect(console.table).not.toHaveBeenCalled();
  expect(console.warn).toHaveBeenCalledExactlyOnceWith('[ssu-lms-helper]', 'COURSES', 'REQUEST_FAILED');
  setDebugEnabled(true);
  logger.info('COURSES', 'CONFIRMED', detail); logger.table(rows); logger.warn('COURSES', 'REQUEST_FAILED', detail);
  expect(console.info).toHaveBeenCalledExactlyOnceWith('[ssu-lms-helper]', 'COURSES', 'CONFIRMED', detail);
  expect(console.table).toHaveBeenCalledExactlyOnceWith(rows);
  expect(console.warn).toHaveBeenLastCalledWith('[ssu-lms-helper]', 'COURSES', 'REQUEST_FAILED', detail);
});

it('persists only the debug flag and propagates save failures', async () => {
  await setDebugSetting(true);
  expect(storage.set).toHaveBeenCalledExactlyOnceWith({ debugEnabled: true });
  storage.set.mockRejectedValue(new Error('failed'));
  await expect(setDebugSetting(false)).rejects.toThrow('failed');
});

async function mount() {
  const host = document.createElement('div'); document.body.append(host);
  const root = createRoot(host);
  await act(async () => root.render(<DebugPopup />));
  return { host, root, checkbox: () => host.querySelector('input')! };
}

it('disables the popup until loaded, saves once and reflects the stored setting on reopen', async () => {
  let releaseRead!: (data: unknown) => void;
  const debugRead = new Promise(resolve => { releaseRead = resolve; });
  storage.get.mockImplementation(key => key === 'debugEnabled' ? debugRead : Promise.resolve({}));
  const ui = await mount();
  expect(ui.host.lastElementChild?.lastElementChild).toBe(ui.checkbox().closest('label'));
  expect(ui.checkbox().type).toBe('checkbox');
  expect(ui.checkbox().getAttribute('role')).toBeNull();
  expect(ui.checkbox().labels?.[0]?.textContent).toBe('디버그 모드');
  expect(ui.host.querySelector('p')).toBeNull();
  expect(ui.checkbox().disabled).toBe(true);
  await act(async () => releaseRead({ debugEnabled: true }));
  expect(ui.checkbox().checked).toBe(true);
  let finishSave!: () => void;
  storage.set.mockImplementationOnce(() => new Promise<void>(resolve => { finishSave = resolve; }));
  await act(async () => { ui.checkbox().click(); ui.checkbox().click(); });
  expect(ui.checkbox().disabled).toBe(true);
  expect(storage.set).toHaveBeenCalledExactlyOnceWith({ debugEnabled: false });
  await act(async () => { notify(false); finishSave(); });
  expect(ui.checkbox().disabled).toBe(false); expect(ui.checkbox().checked).toBe(false);
  await act(async () => ui.root.unmount());
  storage.get.mockResolvedValue({ debugEnabled: false });
  const reopened = await mount();
  expect(reopened.checkbox().checked).toBe(false);
  await act(async () => reopened.root.unmount());
});

it('shows a read failure and disables the checkbox when the saved value is unknown', async () => {
  storage.get.mockRejectedValue(new Error('failed'));
  const ui = await mount();
  expect(ui.checkbox().disabled).toBe(true);
  expect(ui.host.querySelector('[role=alert]')?.textContent).toContain('불러오지 못했습니다');
  await act(async () => ui.root.unmount());
});

it('keeps the original value after save failure, allows retry and follows external changes', async () => {
  storage.set.mockRejectedValueOnce(new Error('failed'));
  const ui = await mount();
  await act(async () => ui.checkbox().click());
  expect(ui.checkbox().checked).toBe(false); expect(ui.checkbox().disabled).toBe(false);
  expect(ui.host.querySelector('[role=alert]')?.textContent).toContain('저장하지 못했습니다');
  await act(async () => ui.checkbox().click());
  expect(ui.checkbox().checked).toBe(true);
  expect(ui.host.querySelector('[role=alert]')).toBeNull();
  await act(async () => notify(false)); expect(ui.checkbox().checked).toBe(false);
  await act(async () => ui.root.unmount());
});

it('keeps the saved course destination when a write fails and applies a successful retry', async () => {
  storage.set.mockRejectedValueOnce(new Error('failed')).mockImplementationOnce(async data => {
    notify(data.courseTitleDestination, 'local', 'courseTitleDestination');
  });
  const ui = await mount();
  const select = ui.host.querySelector('select')!;
  const chooseWeekly = () => {
    select.value = 'weekly';
    select.dispatchEvent(new Event('change', { bubbles: true }));
  };
  try {
    expect(select.value).toBe('home');
    await act(async () => chooseWeekly());
    expect(select.value).toBe('home');
    expect(ui.host.querySelector('[role=alert]')?.textContent).toContain('저장하지 못했습니다');
    await act(async () => chooseWeekly());
    expect(select.value).toBe('weekly');
    expect(storage.set).toHaveBeenLastCalledWith({ courseTitleDestination: 'weekly' });
    expect(ui.host.querySelector('[role=alert]')).toBeNull();
  } finally {
    await act(async () => ui.root.unmount());
  }
});
