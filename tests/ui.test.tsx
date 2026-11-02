import { formatRemaining } from '../src/ui/remaining';
// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { TodoPanel } from '../src/ui/panel';
import { emptySection, sortedRows, type PanelState, type TaskRow } from '../src/ui/model';

vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(now); vi.spyOn(document, 'hidden', 'get').mockReturnValue(false); });
afterEach(() => { document.body.innerHTML = ''; vi.restoreAllMocks(); vi.useRealTimers(); });
const now = Date.parse('2026-11-03T00:00:00Z');
const row: TaskRow = { key: 'assignment:1:2', courseName: 'Fixture course', title: '<img src=x onerror=alert(1)>', type: '과제', due: { kind: 'known', at: new Date(now).toISOString() }, href: 'https://canvas.ssu.ac.kr/courses/1/assignments/2', note: '제출 상태 확인 필요' };
const state: PanelState = { busy: false, message: '', assignments: { status: 'confirmed', rows: [row], checkedAt: now }, videos: { status: 'confirmed', rows: [{ ...row, key: 'video:1', type: '동영상', title: 'Video', href: 'https://canvas.ssu.ac.kr/courses/1' }], checkedAt: now } };
it('renders safe text, counts, original links and a disabled refresh while collecting', async () => {
  const host = document.createElement('div'); document.body.append(host);
  const root = createRoot(host); const refresh = vi.fn();
  await act(async () => root.render(<TodoPanel state={state} refresh={refresh} />));
  expect(host.querySelector('img')).toBeNull();
  expect(host.textContent).toContain(row.title);
  expect(host.textContent).toContain('과제 1'); expect(host.textContent).toContain('동영상 1');
  const links = [...host.querySelectorAll('a')];
  expect(links.map(a => a.href)).toEqual([row.href, 'https://canvas.ssu.ac.kr/courses/1']);
  expect(host.querySelectorAll('th')).toHaveLength(2);
  expect(host.querySelector('i.assignment')?.getAttribute('aria-label')).toBe('과제');
  expect(host.querySelector('i.video')?.getAttribute('aria-label')).toBe('동영상');
  expect(host.querySelector('.task-list')?.getAttribute('tabindex')).toBe('0');
  expect(links[0]?.textContent).toContain(row.title);
  expect(host.querySelector('button')?.textContent).toBe('');
  expect(links.every(a => a.target === '_blank' && a.rel === 'noopener noreferrer')).toBe(true);
  await act(async () => host.querySelector('button')!.click()); expect(refresh).toHaveBeenCalledOnce();
  await act(async () => root.render(<TodoPanel state={{ ...state, busy: true }} refresh={refresh} />));
  expect(host.querySelector('svg')?.classList.contains('spinning')).toBe(true);
  host.querySelector('button')!.click(); expect(refresh).toHaveBeenCalledOnce();
  await act(async () => root.unmount());
});
it('shows each fade only while content remains in that direction and cleans up size observation', async () => {
  let resize = () => {};
  const disconnect = vi.fn();
  vi.spyOn(globalThis, 'ResizeObserver').mockImplementation(class {
    constructor(callback: ResizeObserverCallback) { resize = () => callback([], this); }
    observe = vi.fn(); unobserve = vi.fn(); disconnect = disconnect;
  });
  const host = document.createElement('div'); const root = createRoot(host);
  await act(async () => root.render(<TodoPanel state={state} refresh={() => {}} />));
  const list = host.querySelector('.task-list')!;
  const frame = host.querySelector('.task-list-frame')!;
  let headerBottom = 158.890625;
  vi.spyOn(frame, 'getBoundingClientRect').mockImplementation(() => ({ top: 131 } as DOMRect));
  for (const th of list.querySelectorAll('th')) {
    vi.spyOn(th, 'getBoundingClientRect').mockImplementation(() => ({ bottom: headerBottom } as DOMRect));
  }
  let height = 800; let top = 0;
  Object.defineProperties(list, {
    scrollHeight: { get: () => height }, clientHeight: { value: 360 }, scrollTop: { get: () => top },
  });
  await act(async () => resize());
  expect(frame.getAttribute('data-fade-top')).toBe('false');
  expect(frame.getAttribute('data-fade-bottom')).toBe('true');
  expect((frame as HTMLElement).style.getPropertyValue('--task-header-height')).toBe('27.890625px');
  for (const scrollTop of [0.5, 1, 2]) {
    top = scrollTop;
    await act(async () => { list.dispatchEvent(new Event('scroll')); });
    expect(frame.getAttribute('data-fade-top')).toBe('true');
  }
  headerBottom = 165.25;
  await act(async () => resize());
  expect((frame as HTMLElement).style.getPropertyValue('--task-header-height')).toBe('34.25px');
  top = 439.5;
  await act(async () => { list.dispatchEvent(new Event('scroll')); });
  expect(frame.getAttribute('data-fade-top')).toBe('true');
  expect(frame.getAttribute('data-fade-bottom')).toBe('false');
  top = 100;
  await act(async () => { list.dispatchEvent(new Event('scroll')); });
  expect(frame.getAttribute('data-fade-top')).toBe('true');
  expect(frame.getAttribute('data-fade-bottom')).toBe('true');
  top = 0;
  await act(async () => { list.dispatchEvent(new Event('scroll')); });
  expect(frame.getAttribute('data-fade-top')).toBe('false');
  expect(frame.getAttribute('data-fade-bottom')).toBe('true');
  height = 200; top = 0;
  await act(async () => resize());
  expect(frame.getAttribute('data-fade-top')).toBe('false');
  expect(frame.getAttribute('data-fade-bottom')).toBe('false');
  await act(async () => root.unmount());
  expect(disconnect).toHaveBeenCalledOnce();
});
it('keeps partial data and distinguishes failed lists from confirmed emptiness', async () => {
  const host = document.createElement('div'); const root = createRoot(host);
  await act(async () => root.render(<TodoPanel state={{ ...state, videos: emptySection('failed') }} refresh={() => {}} />));
  expect(host.textContent).toContain('일부 항목을 불러오지 못했습니다');
  expect(host.querySelectorAll('tbody tr')).toHaveLength(1);
  expect(host.textContent).not.toContain('표시할 과제·동영상이 없습니다');
  await act(async () => root.render(<TodoPanel state={{ ...state, assignments: emptySection('confirmed'), videos: emptySection('confirmed') }} refresh={() => {}} />));
  expect(host.textContent).toContain('표시할 과제·동영상이 없습니다');
  await act(async () => root.unmount());
});
it('checks into the handled tab and restores using the keyboard-accessible checkbox without changing source rows', async () => {
  const host = document.createElement('div'); const root = createRoot(host);
  const original = { ...row, courseId: '1', termId: '10' };
  let latest: PanelState = { ...state, assignments: { ...state.assignments, rows: [original] }, videos: emptySection('confirmed'), personal: { records: [], pending: 0, status: 'saved' }, termIds: ['10'] };
  const change = vi.fn(async record => { latest = { ...latest, personal: { records: [record], pending: 1, status: 'pending' } }; root.render(<TodoPanel state={latest} refresh={() => {}} change={change} />); });
  await act(async () => root.render(<TodoPanel state={latest} refresh={() => {}} change={change} />));
  await act(async () => (host.querySelector('input') as HTMLInputElement).click());
  expect(host.querySelectorAll('tbody tr')).toHaveLength(0);
  await act(async () => (host.querySelectorAll('[role="tab"]')[1] as HTMLButtonElement).click());
  expect((host.querySelector('input') as HTMLInputElement).checked).toBe(true);
  await act(async () => (host.querySelector('input') as HTMLInputElement).click());
  expect(change.mock.calls.map(call => call[0].value)).toEqual(['handled', 'none']);
  expect(latest.assignments.rows).toEqual([original]);
  await act(async () => root.unmount());
});
it('sorts both kinds with none and unknown last, and uses exact time at the deadline boundary', () => {
  const none = { ...row, key: 'none', due: { kind: 'none' as const } };
  const unknown = { ...row, key: 'unknown', due: { kind: 'unknown' as const, reason: 'missing' as const } };
  const earlier = { ...row, key: 'earlier', due: { kind: 'known' as const, at: new Date(now - 1).toISOString() } };
  expect(sortedRows({ ...state, assignments: { status: 'confirmed', rows: [unknown, none, row] }, videos: { status: 'confirmed', rows: [earlier] } }).map(x => x.key)).toEqual(['earlier', row.key, 'none', 'unknown']);
  expect(formatRemaining(row.due, now)).toBe('마감');
  expect(formatRemaining(row.due, now - 1)).toBe('1분 미만 남음');
  expect(formatRemaining(none.due, now)).toBe('마감 없음'); expect(formatRemaining(unknown.due, now)).toBe('확인 필요');
});

it('updates only the relative display from cached deadlines and stops the timer on unmount', async () => {
  const fetch = vi.spyOn(globalThis, 'fetch');
  const host = document.createElement('div'); const root = createRoot(host);
  const upcoming = { ...row, due: { kind: 'known' as const, at: new Date(now + 61_000).toISOString() } };
  const latest = { ...state, assignments: { status: 'confirmed' as const, rows: [upcoming] }, videos: emptySection('confirmed') };
  await act(async () => root.render(<TodoPanel state={latest} refresh={() => {}} />));
  expect(host.textContent).toContain('1분 남음');
  await act(async () => { await vi.advanceTimersByTimeAsync(2_000); });
  expect(host.textContent).toContain('1분 미만 남음');
  expect(host.querySelector('.spinning')).toBeNull();
  await act(async () => { await vi.advanceTimersByTimeAsync(59_000); });
  expect(host.querySelector('td[data-label="남은 시간"]')?.textContent).toBe('마감');
  expect(host.querySelectorAll('tbody tr')).toHaveLength(1);
  expect(fetch).not.toHaveBeenCalled();
  const extended = { ...upcoming, due: { kind: 'known' as const, at: new Date(now + 86_400_000 * 3).toISOString() } };
  await act(async () => root.render(<TodoPanel state={{ ...latest, assignments: { status: 'confirmed', rows: [extended] } }} refresh={() => {}} />));
  expect(host.textContent).toContain('2일 남음');
  await act(async () => root.unmount());
  expect(vi.getTimerCount()).toBe(0);
});
