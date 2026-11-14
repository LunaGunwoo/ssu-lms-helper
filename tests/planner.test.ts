import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { getPlannerNotes, reportPlannerNotes } from '../src/lms/planner';
import { setDebugEnabled } from '../src/logging';

const origin = 'https://canvas.ssu.ac.kr';
const user = { id: '42', loginId: 'fixture-login' };
const note = (id = 1) => ({ id, user_id: 42, title: `Note ${id}`, details: null, course_id: null,
  todo_date: '2026-11-11T12:34:37+09:00', workflow_state: 'active' });
const override = (id = 1, complete = true) => ({ id, user_id: 42, plannable_type: 'planner_note',
  plannable_id: id, marked_complete: complete, workflow_state: 'active', deleted_at: null, dismissed: true });
const fetchMock = vi.fn<typeof fetch>();
let controller: AbortController;

it('keeps planner collection active without tables in normal mode and retains minimum failures', async () => {
  serve(); const formatter = vi.spyOn(Intl, 'DateTimeFormat');
  setDebugEnabled(false);
  expect(await reportPlannerNotes(user, controller.signal)).toBe(true);
  const calls = fetchMock.mock.calls.map(call => call[0]);
  expect(console.info).not.toHaveBeenCalled(); expect(console.table).not.toHaveBeenCalled();
  expect(formatter).not.toHaveBeenCalled();
  fetchMock.mockClear(); setDebugEnabled(true);
  expect(await reportPlannerNotes(user, controller.signal)).toBe(true);
  expect(fetchMock.mock.calls.map(call => call[0])).toEqual(calls);
  expect(console.table).toHaveBeenCalledOnce();
  setDebugEnabled(false); serve({});
  expect(await reportPlannerNotes(user, controller.signal)).toBe(true);
  expect(console.warn).toHaveBeenLastCalledWith('[ssu-lms-helper]', 'PLANNER_NOTES', 'INVALID_RESPONSE');
});

function response(data: unknown, url: string, status = 200, link?: string) {
  return Object.defineProperty(new Response('while(1);' + JSON.stringify(data), {
    status, headers: link ? { Link: link } : {},
  }), 'url', { value: url });
}
function serve(notes: unknown = [note()], overrides: unknown = []) {
  fetchMock.mockImplementation(async input => {
    const url = String(input);
    return response(url.includes('/profile') ? { id: 42, login_id: user.loginId } :
      url.includes('/overrides') ? overrides : notes, url);
  });
}
beforeEach(() => {
  vi.useFakeTimers();
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
  vi.spyOn(console, 'info').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'table').mockImplementation(() => {});
  controller = new AbortController();
});
afterEach(() => {
  controller.abort();
  expect(vi.getTimerCount()).toBe(0);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it('reads all contexts and dates, normalizes notes and joins only note overrides', async () => {
  serve([note(), { ...note(2), course_id: '77', details: 'Private detail' }, note(3), note(4)], [
    override(), { ...override(2, false), plannable_type: 'PlannerNote' },
    { ...override(3), plannable_type: 'assignment' }, { ...override(4), plannable_type: 'quiz' },
  ]);
  const result = await getPlannerNotes(user, controller.signal);
  expect(result.items.map(item => item.markedComplete)).toEqual([true, false, false, false]);
  expect(result.items[0]).toMatchObject({ id: '1', courseId: null, details: '',
    due: { kind: 'known', at: '2026-11-11T03:34:37.000Z' } });
  expect(result.items[1]).toMatchObject({ courseId: '77', details: 'Private detail' });
  expect(fetchMock.mock.calls.map(call => call[0])).toEqual([
    `${origin}/api/v1/planner_notes?per_page=100`, `${origin}/api/v1/planner/overrides?per_page=100`,
  ]);
  for (const [, init] of fetchMock.mock.calls) expect(init).toEqual({ credentials: 'same-origin',
    headers: { Accept: 'application/json', 'X-Requested-With': 'XMLHttpRequest' }, signal: expect.any(AbortSignal) });
});

it('follows both lists and deduplicates IDs while retaining identical titles on distinct notes', async () => {
  fetchMock.mockImplementation(async input => {
    const url = String(input);
    const isNote = url.includes('planner_notes');
    const page2 = url.includes('page=2');
    return response(isNote ? page2 ? [note(), { ...note(2), title: note().title }] : [note()] :
      page2 ? [override(), override(2, false)] : [override()], url, 200,
    page2 ? undefined : `<${origin}${isNote ? '/api/v1/planner_notes' : '/api/v1/planner/overrides'}?page=2>; rel="next"`);
  });
  const result = await getPlannerNotes(user, controller.signal);
  expect(result.items.map(item => [item.id, item.markedComplete])).toEqual([['1', true], ['2', false]]);
  expect(fetchMock).toHaveBeenCalledTimes(4);
});

it('isolates invalid notes, excludes deleted notes and preserves unknown dates', async () => {
  serve([note(), { ...note(2), id: 0 }, { ...note(3), title: '' }, { ...note(4), workflow_state: 'deleted' },
    { ...note(5), todo_date: 'bad' }, { ...note(6), todo_date: undefined }]);
  const result = await getPlannerNotes(user, controller.signal);
  expect(result.invalidItems).toBe(2);
  expect(result.items.map(item => item.id)).toEqual(['1', '5', '6']);
  expect(result.items.slice(1).map(item => item.due.kind)).toEqual(['unknown', 'unknown']);
});

it.each(['malformed', 'duplicate', 'failed', 'bad-page'])('never infers incomplete from unreliable overrides: %s', async scenario => {
  serve([note(), note(2)], scenario === 'malformed' ? [{ ...override(), marked_complete: 'true' }] :
    scenario === 'duplicate' ? [override(), { ...override(), id: 3 }] : {});
  if (scenario === 'failed') {
    const normal = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation((input, init) => String(input).includes('/overrides') ?
      Promise.resolve(response({}, String(input), 503)) : normal(input, init));
  }
  expect(await reportPlannerNotes(user, controller.signal)).toBe(true);
  expect(console.warn).toHaveBeenCalledWith('[ssu-lms-helper]', 'PLANNER_NOTES', 'PARTIAL', expect.any(Object));
  expect(console.table).toHaveBeenCalledWith([expect.objectContaining({ markedComplete: null }), expect.objectContaining({ markedComplete: null })]);
});

it('does not turn failed notes into a successful empty list', async () => {
  serve({ error: 'private' });
  expect(await reportPlannerNotes(user, controller.signal)).toBe(true);
  expect(console.warn).toHaveBeenCalledWith('[ssu-lms-helper]', 'PLANNER_NOTES', 'INVALID_RESPONSE');
  expect(console.info).not.toHaveBeenCalled();
  expect(console.table).not.toHaveBeenCalled();
});

it('reports an empty list as confirmed and omits private fields from sorted table output', async () => {
  serve([]);
  await reportPlannerNotes(user, controller.signal);
  expect(console.info).toHaveBeenCalledWith('[ssu-lms-helper]', 'PLANNER_NOTES', 'CONFIRMED', expect.objectContaining({ count: 0 }));
  expect(console.table).not.toHaveBeenCalled();
  serve([{ ...note(2), todo_date: '2026-11-12T00:00:00Z', details: 'Private detail', extra: 'Private extra' }, note()]);
  await reportPlannerNotes(user, controller.signal);
  expect(console.table).toHaveBeenLastCalledWith([
    { id: '1', courseId: null, title: 'Note 1', due: '2026. 11. 11. 12:34:37', workflowState: 'active', markedComplete: false },
    expect.objectContaining({ id: '2' }),
  ]);
  const logs = JSON.stringify([vi.mocked(console.info).mock.calls, vi.mocked(console.warn).mock.calls, vi.mocked(console.table).mock.calls]);
  expect(logs).not.toMatch(/Private|userId|loginId|details|extra/);
});

it.each(['note-owner', 'override-owner', 'profile-id', 'profile-login', 'profile-failed', 'auth'])('stops the session without publishing account data: %s', async scenario => {
  serve(scenario === 'note-owner' ? [{ ...note(), user_id: 43 }] : [note()],
    scenario === 'override-owner' ? [{ ...override(), user_id: 43 }] : []);
  const normal = fetchMock.getMockImplementation()!;
  fetchMock.mockImplementation((input, init) => {
    const url = String(input);
    if (scenario === 'auth' && url.includes('/overrides')) return Promise.resolve(response({}, url, 401));
    if (url.includes('/profile') && scenario.startsWith('profile')) return Promise.resolve(response({
      id: scenario === 'profile-id' ? 43 : 42, login_id: scenario === 'profile-login' ? 'other' : user.loginId,
    }, url, scenario === 'profile-failed' ? 503 : 200));
    return normal(input, init);
  });
  expect(await reportPlannerNotes(user, controller.signal)).toBe(false);
  expect(console.table).not.toHaveBeenCalled();
});

it.each(['external', 'path', 'cycle', 'redirect'])('rejects unsafe or cyclic note pagination: %s', async scenario => {
  serve();
  const normal = fetchMock.getMockImplementation()!;
  fetchMock.mockImplementation((input, init) => {
    const url = String(input);
    if (!url.includes('planner_notes')) return normal(input, init);
    const next = scenario === 'external' ? 'https://example.org/api/v1/planner_notes' :
      scenario === 'path' ? `${origin}/api/v1/users/43/planner_notes` : url;
    return Promise.resolve(response([note()], scenario === 'redirect' ? `${origin}/other` : url, 200, `<${next}>; rel="next"`));
  });
  await expect(getPlannerNotes(user, controller.signal)).rejects.toMatchObject({ code: 'INVALID_RESPONSE' });
  expect(fetchMock).toHaveBeenCalledTimes(2);
});

it('suppresses delayed results after cancellation and cleans up a request timeout', async () => {
  serve();
  const normal = fetchMock.getMockImplementation()!;
  fetchMock.mockImplementation((input, init) => {
    if (!String(input).includes('planner_notes')) return normal(input, init);
    return new Promise((_, reject) => init!.signal!.addEventListener('abort', () => reject(new Error('aborted')), { once: true }));
  });
  const pending = reportPlannerNotes(user, controller.signal);
  controller.abort();
  expect(await pending).toBe(false);
  expect(console.warn).not.toHaveBeenCalled();
  expect(console.table).not.toHaveBeenCalled();
  controller = new AbortController();
  const timeout = reportPlannerNotes(user, controller.signal);
  await vi.advanceTimersByTimeAsync(15_000);
  expect(await timeout).toBe(true);
  expect(console.warn).toHaveBeenCalledWith('[ssu-lms-helper]', 'PLANNER_NOTES', 'REQUEST_TIMEOUT');
});

it('does not publish if cancelled during the final profile check', async () => {
  serve();
  const normal = fetchMock.getMockImplementation()!;
  let release!: () => void;
  fetchMock.mockImplementation((input, init) => String(input).includes('/profile') ? new Promise(resolve => {
    release = () => resolve(response({ id: 42, login_id: user.loginId }, String(input)));
  }) : normal(input, init));
  const pending = reportPlannerNotes(user, controller.signal);
  await vi.advanceTimersByTimeAsync(0);
  controller.abort();
  release();
  expect(await pending).toBe(false);
  expect(console.table).not.toHaveBeenCalled();
  expect(console.warn).not.toHaveBeenCalled();
});
