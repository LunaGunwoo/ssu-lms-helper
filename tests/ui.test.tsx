import { formatRemaining } from '../src/ui/remaining';
// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { TodoPanel } from '../src/ui/panel';
import { emptySection, sortedRows, plannerSection, personalRows, type PanelState, type TaskRow } from '../src/ui/model';
import type { PlannerNote } from '../src/lms/planner';
import { createTaskChecks } from '../src/ui/task-checks';
import { personalRecordSchema } from '../src/personal/model';

vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(now); vi.spyOn(document, 'hidden', 'get').mockReturnValue(false); });
afterEach(() => { document.body.innerHTML = ''; vi.restoreAllMocks(); vi.useRealTimers(); });
const now = Date.parse('2026-11-03T00:00:00Z');
it('keeps handled quiz links until the quiz leaves the feed', async () => {
  const host = document.createElement('div'), root = createRoot(host);
  const quiz: TaskRow = { ...row, key: 'assignment:1:3', type: '퀴즈', title: 'Quiz', quizId: '99',
    courseId: '1', termId: '10', href: 'https://canvas.ssu.ac.kr/courses/1/quizzes/99',
    due: { kind: 'known', at: new Date(now - 1000).toISOString() } };
  let latest: PanelState = { ...state, assignments: { status: 'confirmed', rows: [row, quiz] },
    personal: { status: 'saved', pending: 0, records: [] } };
  const checks = createTaskChecks(() => latest, async ({ record }) => {
    latest = { ...latest, personal: { status: 'saved', pending: 0, records: [record!] } };
    return { status: 'saved' };
  }, () => {});
  const paint = async () => act(async () => root.render(<TodoPanel state={latest} refresh={() => {}} />));
  await paint();
  expect(host.textContent).toContain('과제 1');
  expect(host.textContent).toContain('퀴즈 1');
  expect(host.querySelector('i.xnhti-icon.quiz')?.getAttribute('aria-label')).toBe('퀴즈');
  expect(host.querySelector('tbody tr a')?.getAttribute('href')).toBe(quiz.href);
  expect(host.querySelector('tbody tr a')?.getAttribute('target')).toBe('_blank');
  await checks.toggle(quiz, true);
  expect(personalRows(latest).handled).toHaveLength(1);
  await paint();
  await act(async () => (host.querySelectorAll('[role="tab"]')[1] as HTMLButtonElement).click());
  expect(host.querySelector('tbody tr a')?.getAttribute('href')).toBe(quiz.href);
  expect(host.textContent).toContain('퀴즈 1');
  latest = { ...latest, assignments: emptySection('confirmed') };
  await paint();
  expect(host.querySelector('tbody tr a')).toBeNull();
  expect(host.textContent).toContain('퀴즈 0');
  expect(personalRows(latest).handled).toHaveLength(0);
  await act(async () => root.unmount());
});
const row: TaskRow = { key: 'assignment:1:2', courseName: 'Fixture course', title: '<img src=x onerror=alert(1)>', type: '과제', due: { kind: 'known', at: new Date(now).toISOString() }, href: 'https://canvas.ssu.ac.kr/courses/1/assignments/2', note: '제출 상태 확인 필요' };
const state: PanelState = { busy: false, message: '', assignments: { status: 'confirmed', rows: [row], checkedAt: now }, videos: { status: 'confirmed', rows: [{ ...row, key: 'video:1', type: '동영상', title: 'Video', href: 'https://canvas.ssu.ac.kr/courses/1' }], checkedAt: now } };
it('uses the same video action in both tabs, locks only the loading video and displays explicit fallback links', async () => {
  const host = document.createElement('div'); const root = createRoot(host);
  const openVideo = vi.fn(), change = vi.fn();
  const video: TaskRow = { ...row, key: 'video:["1","0","0","101",true]', courseId: '1', termId: '10', type: '동영상', title: 'Fixture video', href: '', note: '' };
  const record = personalRecordSchema.parse({ schemaVersion: 1, value: 'handled', mutationId: '550e8400-e29b-41d4-a716-446655440000', updatedAt: '2026-11-03T00:00:00Z', snapshot: { key: video.key, courseId: '1', termId: '10', courseName: video.courseName, title: video.title, type: '동영상', due: video.due } });
  let latest: PanelState = { ...state, videos: { status: 'confirmed', rows: [video] }, personal: { status: 'saved', pending: 0, records: [] } };
  const paint = async () => { await act(async () => root.render(<TodoPanel state={latest} refresh={() => {}} change={change} openVideo={openVideo} />)); };
  await paint();
  await act(async () => (host.querySelector('.video-trigger') as HTMLButtonElement).click());
  expect(openVideo).toHaveBeenLastCalledWith(expect.objectContaining({ key: video.key }));
  expect(host.querySelector('[role="dialog"]')).toBeNull();
  latest = { ...latest, videoNavigation: { [video.key]: { status: 'loading' } } }; await paint();
  expect((host.querySelector('.video-trigger') as HTMLButtonElement).disabled).toBe(true);
  expect((host.querySelector('.refresh') as HTMLButtonElement).disabled).toBe(false);
  expect([...host.querySelectorAll<HTMLInputElement>('input')].every(input => !input.disabled)).toBe(true);
  expect(host.textContent).toContain('영상 링크 확인 중');
  latest = { ...latest, personal: { status: 'saved', pending: 0, records: [record] } }; await paint();
  await act(async () => (host.querySelectorAll('[role="tab"]')[1] as HTMLButtonElement).click());
  expect((host.querySelector('.video-trigger') as HTMLButtonElement).disabled).toBe(true);
  latest = { ...latest, videoNavigation: { [video.key]: { status: 'failed', message: '영상 링크를 확인하지 못했습니다.', href: 'https://canvas.ssu.ac.kr/courses/1/external_tools/90', linkLabel: '주차 학습 목록 열기' } } }; await paint();
  expect(host.querySelector('[role="alert"] a')?.getAttribute('href')).toBe('https://canvas.ssu.ac.kr/courses/1/external_tools/90');
  expect(host.querySelector('[role="alert"] a')?.getAttribute('target')).toBe('_blank');
  await act(async () => (host.querySelector('.video-trigger') as HTMLButtonElement).click());
  expect(openVideo).toHaveBeenCalledTimes(2); expect(openVideo).toHaveBeenLastCalledWith(expect.objectContaining({ key: video.key }));
  latest = { ...latest, videos: emptySection('confirmed') }; await paint();
  expect(host.querySelector('.video-trigger')).toBeNull();
  expect(host.textContent).toContain('동영상 0');
  expect(host.textContent).toContain('처리함이 비어 있습니다.');
  expect(change).not.toHaveBeenCalled();
  await act(async () => root.unmount());
});
it('renders safe text, counts, detail triggers, the video link and a disabled refresh while collecting', async () => {
  const host = document.createElement('div'); document.body.append(host);
  const root = createRoot(host); const refresh = vi.fn();
  await act(async () => root.render(<TodoPanel state={state} refresh={refresh} />));
  expect(host.querySelector('img')).toBeNull();
  expect(host.textContent).toContain(row.title);
  expect(host.textContent).toContain('과제 1'); expect(host.textContent).toContain('동영상 1');
  const links = [...host.querySelectorAll('a')];
  expect(links.map(a => a.href)).toEqual(['https://canvas.ssu.ac.kr/courses/1']);
  expect(host.querySelectorAll('th')).toHaveLength(2);
  expect(host.querySelector('i.assignment')?.getAttribute('aria-label')).toBe('과제');
  expect(host.querySelector('i.video')?.getAttribute('aria-label')).toBe('동영상');
  expect(host.querySelector('.task-list')?.getAttribute('tabindex')).toBe('0');
  expect(host.querySelector('.task-trigger')?.textContent).toContain(row.title);
  expect(host.querySelector('.task-trigger')?.getAttribute('aria-haspopup')).toBe('dialog');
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
  expect(host.textContent).not.toContain('표시할 할 일이 없습니다');
  await act(async () => root.render(<TodoPanel state={{ ...state, assignments: emptySection('confirmed'), videos: emptySection('confirmed') }} refresh={() => {}} />));
  expect(host.textContent).toContain('표시할 할 일이 없습니다');
  await act(async () => root.unmount());
});
it('checks into the handled tab and restores using the keyboard-accessible checkbox without changing source rows', async () => {
  const host = document.createElement('div'); const root = createRoot(host);
  const original = { ...row, courseId: '1', termId: '10' };
  let latest: PanelState = { ...state, assignments: { ...state.assignments, rows: [original] }, videos: emptySection('confirmed'), personal: { records: [], pending: 0, status: 'saved' }, termIds: ['10'] };
  const paint = () => root.render(<TodoPanel state={latest} refresh={() => {}} change={change} />);
  const save = vi.fn(async command => { latest = { ...latest, personal: { records: [command.record], pending: 0, status: 'saved' } }; return { status: 'saved' as const }; });
  const checks = createTaskChecks(() => latest, save, value => { latest = { ...latest, checks: value }; paint(); });
  const change = (row: TaskRow, checked: boolean) => { void checks.toggle(row, checked); };
  await act(async () => root.render(<TodoPanel state={latest} refresh={() => {}} change={change} />));
  await act(async () => (host.querySelector('input') as HTMLInputElement).click());
  expect(host.querySelectorAll('tbody tr')).toHaveLength(0);
  await act(async () => (host.querySelectorAll('[role="tab"]')[1] as HTMLButtonElement).click());
  expect((host.querySelector('input') as HTMLInputElement).checked).toBe(true);
  await act(async () => (host.querySelector('input') as HTMLInputElement).click());
  expect(save.mock.calls.map(call => call[0].record.value)).toEqual(['handled', 'none']);
  expect(latest.assignments.rows).toEqual([original]);
  await act(async () => root.unmount());
});
it.each(['todo', 'handled'] as const)('locks only the saving item and refresh, keeping other checkboxes enabled in %s', async tab => {
  const host = document.createElement('div'); const root = createRoot(host);
  const rows = [row, { ...row, key: 'assignment:1:3', title: 'Second fixture' }].map(r => ({ ...r, courseId: '1', termId: '10' }));
  const latest: PanelState = { ...state, assignments: { ...state.assignments, rows }, videos: emptySection('confirmed'), personal: { records: tab === 'handled' ? rows.map(r => ({ schemaVersion: 1, value: 'handled', mutationId: crypto.randomUUID(), updatedAt: new Date().toISOString(), snapshot: { key: r.key, courseId: r.courseId, termId: r.termId, courseName: r.courseName, title: r.title, type: r.type, due: r.due } })) : [], pending: 0, status: 'saved' } };
  const change = vi.fn();
  const saving = { ...latest, checks: { [rows[0]!.key]: { row: rows[0]!, checked: tab === 'todo', status: 'saving' as const } } };
  await act(async () => root.render(<TodoPanel state={saving} refresh={() => {}} change={change} />));
  if (tab === 'handled') await act(async () => (host.querySelectorAll('[role="tab"]')[1] as HTMLButtonElement).click());
  const inputs = () => [...host.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')];
  expect(inputs()).toHaveLength(1); expect(inputs()[0]!.disabled).toBe(false);
  expect((host.querySelector('.refresh') as HTMLButtonElement).disabled).toBe(true);
  expect(host.querySelector('.spinning')).toBeNull();
  await act(async () => inputs()[0]!.click()); expect(change).toHaveBeenCalledOnce();
  await act(async () => (host.querySelectorAll('[role="tab"]')[tab === 'todo' ? 1 : 0] as HTMLButtonElement).click());
  expect(inputs()).toHaveLength(1); expect(inputs()[0]!.disabled).toBe(true);
  expect(host.textContent).toContain('LMS에 저장 중');
  await act(async () => root.render(<TodoPanel state={{ ...latest, checks: { [rows[0]!.key]: { row: rows[0]!, status: 'failed', message: '저장하지 못했습니다' } } }} refresh={() => {}} change={change} />));
  expect((host.querySelector('.refresh') as HTMLButtonElement).disabled).toBe(false);
  expect(host.textContent).toContain('저장하지 못했습니다');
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

const plannerNote = (id: string, markedComplete: boolean | null, courseId: string | null = null): PlannerNote => ({
  id, userId: '42', title: `Personal ${id}`, details: 'Hidden fixture details', courseId, workflowState: 'active', markedComplete, override: null,
  due: { kind: 'known', at: new Date(now - 60_000).toISOString() },
});
it('keeps all personal notes across terms, resolves course names and sorts completed notes separately', () => {
  const notes = [plannerNote('1', false), plannerNote('2', true, '1'), plannerNote('3', null, '99')];
  const planner = plannerSection({ status: 'partial', items: notes, checkedAt: now }, new Map([['1', 'Known course']]));
  const latest = { ...state, planner, termIds: [] };
  const lists = personalRows(latest);
  expect(lists.todo.filter(r => r.type === '개인').map(r => r.courseName).sort()).toEqual(['공통', '과목 99 (과목명 확인 필요)'].sort());
  expect(lists.todo.find(r => r.key === 'planner:3')?.note).toBe('완료 여부 확인 필요');
  expect(lists.handled.map(r => r.key)).toEqual(['planner:2']);
  expect(lists.handled[0]?.courseName).toBe('Known course');
  expect(lists.todo.at(-1)?.key).toBe('video:1');
  expect(notes.map(n => n.id)).toEqual(['1', '2', '3']);
  expect(state.assignments.rows).toEqual([row]);
});
it('renders the Canvas note icon and personal checkboxes without title links or details', async () => {
  const host = document.createElement('div'); const root = createRoot(host); const change = vi.fn();
  const notes = [plannerNote('1', false), plannerNote('2', true), { ...plannerNote('3', null), title: '<img src=x onerror=alert(1)>' }];
  const planner = plannerSection({ status: 'partial', items: notes, checkedAt: now }, new Map());
  const latest = { ...state, planner, personal: { records: [], pending: 0, status: 'saved' as const } };
  await act(async () => root.render(<TodoPanel state={latest} refresh={() => {}} change={change} />));
  expect(host.querySelectorAll('tbody tr')).toHaveLength(4);
  expect(host.querySelectorAll('a')).toHaveLength(1); expect(host.querySelectorAll('input')).toHaveLength(4);
  expect(host.querySelectorAll('i.icon-note-light')).toHaveLength(2);
  expect(host.querySelector('input[aria-checked="mixed"]')?.hasAttribute('disabled')).toBe(true);
  expect(host.querySelectorAll('.planner-task')).toHaveLength(2);
  expect(host.querySelector('img')).toBeNull(); expect(host.textContent).toContain(notes[2]!.title);
  expect(host.textContent).not.toContain('Hidden fixture details');
  expect(host.textContent).toContain('완료 여부 확인 필요'); expect(host.textContent).toContain('개인 2');
  await act(async () => (host.querySelector('.planner-task') as HTMLElement).click());
  expect(change).not.toHaveBeenCalled();
  await act(async () => (host.querySelectorAll('[role="tab"]')[1] as HTMLButtonElement).click());
  expect(host.querySelectorAll('tbody tr')).toHaveLength(1); expect(host.textContent).toContain('Personal 2');
  expect(host.textContent).toContain('개인 1'); expect(host.querySelector('a')).toBeNull();
  await act(async () => (host.querySelector('input') as HTMLInputElement).click());
  expect(change).toHaveBeenLastCalledWith(expect.objectContaining({ key: 'planner:2' }), false);
  await act(async () => root.render(<TodoPanel state={{ ...latest, assignments: emptySection(), videos: emptySection(), termIds: [] }} refresh={() => {}} change={change} />));
  expect(host.textContent).toContain('Personal 2');
  await act(async () => root.unmount());
});
it.each(['loading', 'failed', 'confirmed'] as const)('distinguishes personal %s from successful emptiness', async status => {
  const host = document.createElement('div'); const root = createRoot(host);
  await act(async () => root.render(<TodoPanel state={{ ...state, assignments: emptySection('confirmed'), videos: emptySection('confirmed'), planner: emptySection(status) }} refresh={() => {}} />));
  expect(host.textContent?.includes('표시할 할 일이 없습니다')).toBe(status === 'confirmed');
  expect(host.textContent?.includes('개인 할 일의 일부 정보를 확인하지 못했습니다')).toBe(status === 'failed');
  expect((host.querySelector('.refresh') as HTMLButtonElement).disabled).toBe(false);
  await act(async () => root.unmount());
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
