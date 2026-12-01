// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createCountdownClock, formatRemaining } from '../src/ui/remaining';
const now = Date.parse('2026-11-03T00:00:00Z');
beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(now); });
afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); });
it.each([
  [172_800_001, '2일 남음'], [86_400_000, '1일 남음'], [86_399_999, '23시간 남음'],
  [3_600_000, '1시간 남음'], [3_599_999, '59분 남음'], [60_000, '1분 남음'],
  [59_999, '1분 미만 남음'], [1, '1분 미만 남음'], [0, '마감'], [-1, '마감'],
])('formats the precise remaining boundary %s as %s', (diff, text) => {
  expect(formatRemaining({ kind: 'known', at: new Date(now + diff).toISOString() }, now)).toBe(text);
});
it('shares one timer, stops while hidden, recalculates on return and removes all listeners', async () => {
  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
  const clock = createCountdownClock(); clock.setDeadlines([now + 100]);
  const a = vi.fn(), b = vi.fn(); const unsub = clock.subscribe(a); clock.subscribe(b);
  expect(vi.getTimerCount()).toBe(1);
  await vi.advanceTimersByTimeAsync(100); expect(clock.now()).toBe(now + 100);
  hidden.mockReturnValue(true); document.dispatchEvent(new Event('visibilitychange'));
  expect(vi.getTimerCount()).toBe(0);
  vi.setSystemTime(now + 120_000); hidden.mockReturnValue(false);
  document.dispatchEvent(new Event('visibilitychange')); window.dispatchEvent(new Event('focus')); window.dispatchEvent(new Event('pageshow'));
  expect(clock.now()).toBe(now + 120_000); expect(vi.getTimerCount()).toBe(1);
  unsub(); clock.dispose(); expect(vi.getTimerCount()).toBe(0);
  a.mockClear(); b.mockClear(); window.dispatchEvent(new Event('focus'));
  expect(a).not.toHaveBeenCalled(); expect(b).not.toHaveBeenCalled();
});
