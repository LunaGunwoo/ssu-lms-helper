// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { LibrarySeatCard, type LibraryCommand } from '../src/ui/library-seat-card';
import type { LibraryView } from '../src/library/seat-renewal';

it('shows the connected controls and keeps remaining minutes stable across refresh', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.useFakeTimers();
  vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  let view: LibraryView = { status: 'disconnected' };
  let refreshedMinutes = 224;
  const command = vi.fn<LibraryCommand>(async action => {
    if (action === 'connect' && view.status === 'disconnected') {
      view = { status: 'loading' };
    } else if (action === 'refresh' && view.seat) {
      view = { ...view, seat: { ...view.seat, endsAt: Date.now() + refreshedMinutes * 60_000 } };
    } else if (action === 'auto-on' || action === 'auto-reserve' || action === 'auto-off') {
      view = { ...view, autoEnabled: action === 'auto-on', autoWaiting: action === 'auto-reserve' };
    }
    return view;
  });
  const byText = (label: string) => Array.from(container.querySelectorAll('button'))
    .find(button => button.textContent === label);
  const heading = () => container.querySelector('.library-seat-heading')!;
  const notes = () => Array.from(container.querySelectorAll('.library-seat-note'));
  const tick = () => act(async () => { await vi.advanceTimersByTimeAsync(3000); });
  try {
    await act(async () => root.render(<LibrarySeatCard command={command} />));
    expect(container.querySelector('[aria-label="좌석 새로고침"]')).toBeNull();
    const connect = byText('좌석 자동연장 연결')!;
    expect(connect.parentElement).toBe(heading());
    expect(notes()).toHaveLength(0);
    await act(async () => connect.click());
    expect(heading().nextElementSibling?.textContent).toBe('예약현황을 불러오는 중입니다.');
    view = { status: 'login' };
    await tick();
    expect(notes()).toEqual([heading().nextElementSibling]);
    expect(heading().nextElementSibling?.textContent).toBe('도서관 로그인이 필요합니다.');
    await act(async () => connect.click());
    expect(command).toHaveBeenLastCalledWith('connect', undefined);
    expect(byText('도서관 탭 열기')).toBeUndefined();
    view = { status: 'empty' };
    await tick();
    expect(notes()).toHaveLength(0);
    expect(container.textContent).toContain('이용 중인 좌석이 없습니다.');
    expect(byText('좌석 자동연장 연결')).toBeUndefined();
    expect(heading().querySelector('[aria-label="좌석 새로고침"]')).not.toBeNull();
    expect(container.textContent).not.toContain('도서관 로그인이 필요합니다.');
    view = { status: 'reserved', reservationName: '열람실 42', reservationKey: 'seat' };
    await tick();
    expect(container.textContent).toContain('열람실 42 · 예약됨');
    expect(container.textContent).toContain('자동연장을 미리 예약할 수 있어요.');
    expect(byText('자동연장 시작')).toBeUndefined();
    await act(async () => byText('자동연장 예약')!.click());
    expect(command).toHaveBeenLastCalledWith('auto-reserve', { key: 'seat' });
    expect(container.textContent).toContain('좌석 이용이 확인되면 자동으로 시작돼요.');
    await act(async () => byText('자동연장 예약 취소')!.click());
    expect(byText('자동연장 예약')).toBeDefined();
    view = { status: 'seat', seat: {
      key: 'seat', name: '열람실 42', used: 0, limit: 2, renewable: false, canWait: true,
      endsAt: Date.now() + 261 * 60_000,
    } };
    await tick();
    expect(container.textContent).toContain('잔여 261분');
    const start = byText('자동연장 시작')!;
    expect(start.previousElementSibling?.classList.contains('library-seat-info')).toBe(true);
    expect(start.hasAttribute('data-active')).toBe(false);
    expect(notes()).toHaveLength(0);
    await act(async () => start.click());
    const stop = byText('자동연장 중지')!;
    expect(stop).toBe(start);
    expect(stop.hasAttribute('data-active')).toBe(true);
    expect(notes()).toHaveLength(0);
    expect(container.textContent).not.toContain('자동연장 대기 중');
    await act(async () => stop.click());
    expect(byText('자동연장 시작')?.hasAttribute('data-active')).toBe(false);
    vi.setSystemTime(Date.now() + 10 * 60_000 - 1000);
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    expect(container.textContent).toContain('잔여 251분');
    vi.setSystemTime(Date.now() + 27 * 60_000 - 1000);
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    expect(container.textContent).toContain('잔여 224분');
    const refresh = container.querySelector<HTMLButtonElement>('.library-seat-heading [aria-label="좌석 새로고침"]')!;
    expect(refresh.textContent).toBe('');
    vi.setSystemTime(Date.now() + 200);
    await act(async () => refresh.click());
    expect(command).toHaveBeenCalledWith('refresh', undefined);
    expect(container.textContent).toContain('잔여 224분');
    expect(container.textContent).not.toContain('잔여 225분');
    refreshedMinutes = 284;
    await act(async () => refresh.click());
    expect(container.textContent).toContain('잔여 284분');
    view = { status: 'disconnected' };
    await tick();
    expect(notes()).toHaveLength(0);
    expect(byText('좌석 자동연장 연결')?.parentElement).toBe(heading());
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  }
});
