// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { LibrarySeatCard, type LibraryCommand } from '../src/ui/library-seat-card';
import type { LibraryView } from '../src/library/seat-renewal';

it('offers one auto-renewal button and keeps the status and remaining time current', async () => {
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
    }
    return view;
  });
  const byText = (label: string) => Array.from(container.querySelectorAll('button'))
    .find(button => button.textContent === label);
  const heading = () => container.querySelector('.library-seat-heading')!;
  const tick = () => act(async () => { await vi.advanceTimersByTimeAsync(3000); });
  try {
    await act(async () => root.render(<LibrarySeatCard command={command} />));
    expect(container.querySelector('[aria-label="좌석 새로고침"]')).toBeNull();
    const connect = byText('좌석 자동연장')!;
    expect(heading().contains(connect)).toBe(true);
    await act(async () => connect.click());
    expect(command).toHaveBeenLastCalledWith('connect');
    expect(container.textContent).toContain('예약현황을 확인하고 있어요.');
    view = { status: 'login' };
    await tick();
    expect(container.textContent).toContain('도서관 탭에서 로그인해 주세요.');
    view = { status: 'empty' };
    await tick();
    expect(container.textContent).toContain('새 좌석 예약을 기다리고 있어요.');
    view = { status: 'reserved', reservationName: '열람실 42' };
    await tick();
    expect(container.textContent).toContain('열람실 42 · 예약됨');
    expect(container.textContent).toContain('좌석 이용이 시작되면 자동연장합니다.');
    view = { status: 'entry', result: 'entry' };
    await tick();
    expect(container.textContent).toContain('도서관 탭에서 출입 확인을 진행해 주세요.');
    view = { status: 'seat', entryRetryNeedsRefresh: true, result: 'entry', seat: {
      key: 'seat', name: '열람실 42', used: 0, limit: 2, renewable: false, canWait: true,
      endsAt: Date.now() + 261 * 60_000,
    } };
    await tick();
    expect(container.textContent).toContain('잔여 261분');
    expect(container.textContent).toContain('좌석 새로고침을 눌러 주세요.');
    expect(container.textContent).not.toContain('출입 확인을 진행해 주세요.');
    expect(container.querySelectorAll('button')).toHaveLength(2);
    expect(byText('좌석 자동연장')).toBe(connect);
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
    expect(command).toHaveBeenCalledWith('refresh');
    expect(container.textContent).toContain('잔여 224분');
    expect(container.textContent).not.toContain('잔여 225분');
    refreshedMinutes = 284;
    await act(async () => refresh.click());
    expect(container.textContent).toContain('잔여 284분');
    view = { status: 'disconnected' };
    await tick();
    expect(container.querySelector('[role="status"]')).toBeNull();
    expect(heading().contains(byText('좌석 자동연장')!)).toBe(true);
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  }
});
