import type { TaskRow } from './model';

export function formatRemaining(due: TaskRow['due'], now: number): string {
  if (due.kind !== 'known') return due.kind === 'none' ? '마감 없음' : '확인 필요';
  const diff = Date.parse(due.at) - now;
  if (diff <= 0) return '마감';
  if (diff >= 86_400_000) return `${Math.floor(diff / 86_400_000)}일 남음`;
  if (diff >= 3_600_000) return `${Math.floor(diff / 3_600_000)}시간 남음`;
  if (diff >= 60_000) return `${Math.floor(diff / 60_000)}분 남음`;
  return '1분 미만 남음';
}

// One display-only timer per mounted panel. No network or storage dependencies.
export function createCountdownClock() {
  let now = Date.now();
  let deadlines: number[] = [];
  let timer: ReturnType<typeof setTimeout> | undefined;
  let disposed = false;
  const listeners = new Set<() => void>();
  const stop = () => { clearTimeout(timer); timer = undefined; };
  const schedule = () => {
    stop();
    if (disposed || document.hidden || !listeners.size) return;
    const delay = Math.min(1_000, ...deadlines.filter(at => at > now).map(at => at - now));
    timer = setTimeout(tick, Math.max(16, delay));
  };
  const tick = () => {
    if (disposed) return;
    now = Date.now();
    if (!document.hidden) for (const listener of listeners) listener();
    schedule();
  };
  const events = (add: boolean) => {
    if (add) {
      document.addEventListener('visibilitychange', tick);
      window.addEventListener('focus', tick);
      window.addEventListener('pageshow', tick);
    } else {
      document.removeEventListener('visibilitychange', tick);
      window.removeEventListener('focus', tick);
      window.removeEventListener('pageshow', tick);
    }
  };
  return {
    now: () => now,
    setDeadlines(values: number[]) { deadlines = values; tick(); },
    subscribe(listener: () => void) {
      if (disposed) return () => {};
      listeners.add(listener);
      if (listeners.size === 1) { events(true); tick(); }
      return () => { listeners.delete(listener); if (!listeners.size) { stop(); events(false); } };
    },
    dispose() { disposed = true; stop(); events(false); listeners.clear(); },
  };
}
export type CountdownClock = ReturnType<typeof createCountdownClock>;
