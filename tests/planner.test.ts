import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { getPlannerNotes, reportPlannerNotes, setPlannerNoteCompletion } from '../src/lms/planner';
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

it.each(['confirmed', 'partial', 'failed'] as const)('reports %s to the GUI even when debug is off', async status => {
  serve(status === 'failed' ? {} : [note()], status === 'partial' ? {} : []);
  setDebugEnabled(false);
  const publish = vi.fn();
  expect(await reportPlannerNotes(user, controller.signal, publish)).toBe(true);
  expect(publish).toHaveBeenCalledExactlyOnceWith({ status, checkedAt: expect.any(Number), items: status === 'failed' ? [] : [expect.objectContaining({ id: '1', markedComplete: status === 'partial' ? null : false })] });
  expect(console.table).not.toHaveBeenCalled();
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
  for (const [, init] of fetchMock.mock.calls) expect(init).toEqual({ credentials: 'same-origin', cache: 'no-store',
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
  const publish = vi.fn();
  expect(await reportPlannerNotes(user, controller.signal, publish)).toBe(false);
  expect(publish).toHaveBeenCalledExactlyOnceWith({ status: 'failed', items: [], checkedAt: expect.any(Number), fatal: true });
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
  const publish = vi.fn();
  const pending = reportPlannerNotes(user, controller.signal, publish);
  await vi.advanceTimersByTimeAsync(0);
  controller.abort();
  release();
  expect(await pending).toBe(false);
  expect(publish).not.toHaveBeenCalled();
  expect(console.table).not.toHaveBeenCalled();
  expect(console.warn).not.toHaveBeenCalled();
});

it.each([false, true])('creates or updates only a note override with CSRF and preserves dismissed: existing=%s', async existing => {
  serve([note()], existing ? [{ ...override(), id: 77, dismissed: false }] : []);
  const input = (await getPlannerNotes(user, controller.signal)).items[0]!;
  vi.stubGlobal('document', { cookie: '_csrf_token=fixture%2Bcsrf' }); fetchMock.mockClear();
  fetchMock.mockImplementation(async (input, init) => {
    const url = String(input);
    const data = url.endsWith('/profile') ? { id: 42, login_id: user.loginId } :
      { ...override(), id: 77, dismissed: true, marked_complete: init?.method ? !existing : true };
    return response(data, url);
  });
  const result = await setPlannerNoteCompletion(user, input, !existing, controller.signal);
  expect(result).toMatchObject({ markedComplete: !existing, override: { id: '77', dismissed: true } });
  const writes = fetchMock.mock.calls.filter(([, init]) => init?.method);
  expect(writes).toHaveLength(1);
  expect(writes[0]![0]).toBe(origin + '/api/v1/planner/overrides' + (existing ? '/77' : ''));
  expect(writes[0]![1]).toMatchObject({ method: existing ? 'PUT' : 'POST', redirect: 'error', credentials: 'same-origin', headers: expect.objectContaining({ 'X-CSRF-Token': 'fixture+csrf' }) });
  expect(JSON.parse(writes[0]![1]!.body as string)).toEqual({ marked_complete: !existing, dismissed: existing, ...(!existing ? { plannable_type: 'planner_note', plannable_id: '1' } : {}) });
  expect(fetchMock.mock.calls.filter(([url]) => String(url).endsWith('/profile'))).toHaveLength(2);
});
it.each(['csrf', 'account', 'account-after', 'owner', 'wrong-type', 'unknown', 'bad-response', 'timeout', 'conflict'] as const)('rejects unsafe or unconfirmed note writes: %s', async scenario => {
  serve([note()], scenario === 'conflict' ? [] : [{ ...override(), id: 77 }]);
  const input = (await getPlannerNotes(user, controller.signal)).items[0]!;
  if (scenario === 'unknown') input.markedComplete = null;
  vi.stubGlobal('document', { cookie: scenario === 'csrf' ? '' : '_csrf_token=fixture' }); fetchMock.mockClear();
  let profiles = 0;
  fetchMock.mockImplementation(async (input, init) => {
    const url = String(input);
    if (url.endsWith('/profile')) return response({ id: scenario === 'account' || scenario === 'account-after' && ++profiles === 2 ? 43 : 42, login_id: user.loginId }, url);
    if (init?.method && scenario === 'timeout') return new Promise((_, reject) => init.signal!.addEventListener('abort', () => reject(new Error('abort')), { once: true }));
    return response({ ...override(), id: 77, user_id: scenario === 'owner' ? 43 : 42,
      plannable_type: scenario === 'wrong-type' ? 'assignment' : 'planner_note', marked_complete: scenario === 'bad-response' ? true : false }, url, init?.method && scenario === 'conflict' ? 400 : 200);
  });
  const saving = setPlannerNoteCompletion(user, input, false, controller.signal);
  const rejected = expect(saving).rejects.toMatchObject({ code: ['csrf'].includes(scenario) ? 'AUTH_REQUIRED' : ['account', 'account-after', 'owner'].includes(scenario) ? 'ACCOUNT_CHANGED' : scenario === 'timeout' ? 'REQUEST_TIMEOUT' : scenario === 'conflict' ? 'REQUEST_FAILED' : 'INVALID_RESPONSE' });
  if (scenario === 'timeout') await vi.advanceTimersByTimeAsync(15_000);
  await rejected;
  expect(fetchMock.mock.calls.filter(([, init]) => init?.method)).toHaveLength(['bad-response', 'timeout', 'account-after', 'conflict'].includes(scenario) ? 1 : 0);
});
