import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getAssignments, getAssignmentState, reportAssignments, type Assignment, type AssignmentState } from '../src/lms/assignments';
import { getRestrictedCourseIds } from '../src/lms/courses';
import { setDebugEnabled } from '../src/logging';
import { assignmentSection } from '../src/ui/model';

vi.mock('../src/lms/courses', () => ({ getRestrictedCourseIds: vi.fn() }));

const origin = 'https://canvas.ssu.ac.kr';
const pathname = '/api/v1/courses/10/assignments';
const firstUrl = `${origin}${pathname}?include[]=submission&per_page=100`;
const user = { id: '42', loginId: 'fixture-login' };
const profile = { id: 42, login_id: 'fixture-login' };
const fetchMock = vi.fn<typeof fetch>();
let controller: AbortController;

function assignment(id = 1, courseId = 10) {
  return {
    id, course_id: courseId, name: ' Fixture assignment ',
    due_at: '2026-10-20T23:59:37+09:00', unlock_at: null, updated_at: '2026-10-01T00:00:00Z',
    lock_at: '2027-01-01T00:00:00Z', published: true, locked_for_user: false,
    submission_types: ['online_upload'], description: 'Private description',
    submission: { workflow_state: 'submitted', submitted_at: '2026-10-10T00:00:01Z', excused: false,
      redo_request: false, assignment_visible: true, body: 'Private submission', attachments: ['Private attachment'], score: 100 },
  };
}

function pendingAssignment(id = 1, courseId = 10) {
  return { ...assignment(id, courseId), submission: { ...assignment().submission, workflow_state: 'unsubmitted', submitted_at: null } };
}

function response(data: unknown, url = firstUrl, status = 200, link?: string): Response {
  return Object.defineProperty(new Response(JSON.stringify(data), { status, headers: link ? { Link: link } : {} }), 'url', { value: url });
}

const course = (id: number) => ({ id: String(id), termId: '100', name: 'Private course', ended: false });
const emptySummary = { succeededCourses: 0, failedCourses: 0, restrictedCourses: 0, count: 0, displayedCount: 0, invalidItems: 0, unsupportedItems: 0, hiddenItems: 0, unknownItems: 0, accessCheck: 'AVAILABLE' };

it('collects the same assignments in both modes without building normal-mode tables or mutating callback order', async () => {
  fetchMock.mockImplementation(async input => String(input).includes('/profile') ?
    response(profile, String(input)) : response([
      { ...pendingAssignment(2, 10), due_at: '2026-11-01T00:00:00Z' },
      { ...pendingAssignment(1, 10), due_at: '2026-10-30T00:00:00Z' },
    ], String(input)));
  const output = vi.fn();
  const formatter = vi.spyOn(Intl, 'DateTimeFormat');
  setDebugEnabled(false);
  const first = await reportAssignments([course(10)], user, controller.signal, output);
  const firstReport = output.mock.calls[0]![0];
  const calls = fetchMock.mock.calls.map(call => call[0]);
  expect(formatter).not.toHaveBeenCalled();
  expect(console.info).not.toHaveBeenCalled(); expect(console.table).not.toHaveBeenCalled();
  fetchMock.mockClear(); setDebugEnabled(true);
  expect(await reportAssignments([course(10)], user, controller.signal, output)).toEqual(first);
  expect(output.mock.calls[1]![0]).toEqual(firstReport);
  expect(firstReport.items.map((item: Assignment) => item.id)).toEqual(['2', '1']);
  expect(fetchMock.mock.calls.map(call => call[0])).toEqual(calls);
  expect(console.table).toHaveBeenCalledOnce();
});

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(Date.parse('2026-10-20T16:00:00Z'));
  fetchMock.mockReset();
  vi.mocked(getRestrictedCourseIds).mockReset().mockResolvedValue(new Set());
  vi.stubGlobal('fetch', fetchMock);
  vi.spyOn(console, 'info').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'table').mockImplementation(() => {});
  controller = new AbortController();
});

afterEach(() => {
  controller.abort();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('assignment adapter', () => {
  it('hides future quizzes like assignments and rechecks their locks at opening', async () => {
    const start = '2026-10-21T01:00:00.000Z';
    const quiz = { ...pendingAssignment(), submission_types: ['online_quiz'], quiz_id: 88,
      due_at: null, unlock_at: start, locked_for_user: true };
    const open = { ...quiz, unlock_at: null, locked_for_user: false };
    fetchMock.mockImplementation(async input => response(String(input).endsWith('/profile') ? profile : [
      quiz, quiz, { ...quiz, id: 2, submission_types: ['online_upload'] },
      { ...quiz, id: 9, locked_for_user: false },
      { ...open, id: 3, submission: assignment().submission },
      { ...open, id: 4, submission: { ...open.submission, excused: true } },
      { ...open, id: 5, published: false }, { ...open, id: 6, locked_for_user: true },
      { ...open, id: 7, submission_types: ['external_tool'], is_quiz_assignment: true, quiz_id: 0, submission: null },
      { ...open, id: 8, quiz_id: 99, submission: { ...assignment().submission, redo_request: true } },
    ], String(input)));
    const report = vi.fn();
    expect(await reportAssignments([course(10)], user, controller.signal, report)).toBe(Date.parse(start));
    const rows = assignmentSection(report.mock.calls[0]![0]).rows;
    expect(rows.map(r => r.key)).toEqual(['assignment:10:7','assignment:10:8']);
    expect(rows[0]).toMatchObject({ type: '퀴즈', note: '응시 상태 확인 필요', href: origin + '/courses/10/assignments/7' });
    expect(rows[1]).toMatchObject({ note: '재응시 요청', redoSubmittedAt: '2026-10-10T00:00:01.000Z' });
    vi.setSystemTime(Date.parse(start));
    expect(await reportAssignments([course(10)], user, controller.signal, report)).toBeNull();
    expect(report.mock.calls[1]![0].items.map((item: Assignment) => item.id)).toEqual(['9','7','8']);
    quiz.locked_for_user = false;
    expect(await reportAssignments([course(10)], user, controller.signal, report)).toBeNull();
    expect(assignmentSection(report.mock.calls[2]![0]).rows[0]).toMatchObject({
      type: '퀴즈', href: origin + '/courses/10/quizzes/88', due: { kind: 'none' }, note: '',
    });
    expect(fetchMock.mock.calls.every(([url]) => url === firstUrl || String(url).endsWith('/profile'))).toBe(true);
  });
  it('follows opaque next links even after an empty page and deduplicates normalized allowlisted items', async () => {
    const second = `${origin}${pathname}?opaque=a,b&include[]=submission`;
    const third = `${origin}${pathname}?opaque=last`;
    fetchMock.mockResolvedValueOnce(response([assignment()], firstUrl, 200, `<${second}>; rel="next", <${firstUrl}>; rel="current"`))
      .mockResolvedValueOnce(response([], second, 200, `<${third}>; title="next page"; rel="prev next"`))
      .mockResolvedValueOnce(response([{ ...assignment(), id: '1' }, assignment(2)], third));
    const result = await getAssignments('10', controller.signal);
    expect(result).toEqual({
      items: [1, 2].map(id => ({
        id: String(id), courseId: '10', title: 'Fixture assignment', due: { kind: 'known', at: '2026-10-20T14:59:37.000Z' },
        unlock: { kind: 'none' }, updatedAt: { kind: 'known', at: '2026-10-01T00:00:00.000Z' }, published: true, lockedForUser: false,
        submissionTypes: ['online_upload'], submission: { workflowState: 'submitted', submittedAt: { kind: 'known', at: '2026-10-10T00:00:01.000Z' },
          excused: false, redoRequest: false, assignmentVisible: true },
      })), invalidItems: 0, unsupportedItems: 0, hiddenItems: 0, unknownItems: 0,
    });
    expect(fetchMock.mock.calls.map(call => call[0])).toEqual([firstUrl, second, third]);
    for (const [, init] of fetchMock.mock.calls) expect(init).toEqual({
      credentials: 'same-origin', headers: { Accept: 'application/json', 'X-Requested-With': 'XMLHttpRequest' }, signal: expect.any(AbortSignal),
    });
    expect(vi.getTimerCount()).toBe(0);
    expect(console.table).not.toHaveBeenCalled();
  });

  it('preserves missing, invalid and explicitly absent metadata without inferring false or completion', async () => {
    fetchMock.mockResolvedValue(response([
      { ...assignment(1), due_at: null, locked_for_user: null, submission: { workflow_state: 'graded', submitted_at: null, excused: null } },
      { ...assignment(2), due_at: undefined, locked_for_user: 'false', published: 'false', submission_types: ['future_type'], submission: { workflow_state: 'future_state' } },
      { ...assignment(3), due_at: '2026-10-20T23:59:37', locked_for_user: undefined, submission: null },
      { ...assignment(4), due_at: '2026-02-30T00:00:00Z' },
    ]));
    const result = await getAssignments('10', controller.signal);
    expect(result.items.map(item => item.due)).toEqual([
      { kind: 'none' }, { kind: 'unknown', reason: 'missing' }, { kind: 'unknown', reason: 'invalid' }, { kind: 'unknown', reason: 'invalid' },
    ]);
    expect(result.items[0]?.submission).toEqual({ workflowState: 'graded', submittedAt: { kind: 'none' }, excused: null, redoRequest: null, assignmentVisible: null });
    expect(result.items[1]).toMatchObject({ published: null, submissionTypes: ['unknown'], submission: { workflowState: 'unknown', submittedAt: { kind: 'unknown', reason: 'missing' } } });
    expect(result.items[2]?.submission).toBeNull();
    expect(result.items.map(item => item.lockedForUser)).toEqual([null, null, null, false]);
    expect(result.unknownItems).toBe(4);
  });

  it('isolates damaged identities, excludes explicit unsupported and hidden items, and retains unknown publication', async () => {
    fetchMock.mockResolvedValue(response([
      assignment(), { ...assignment(2), id: 0 }, { ...assignment(3), name: '' }, assignment(4, 99),
      { ...assignment(5), submission_types: ['online_quiz'] }, { ...assignment(6), submission_types: ['discussion_topic'] },
      { ...assignment(7), published: false }, { ...assignment(8), submission: { ...assignment().submission, assignment_visible: false } },
      { ...assignment(9), published: undefined },
    ]));
    const result = await getAssignments('10', controller.signal);
    expect(result.items.map(item => item.id)).toEqual(['1', '5', '9']);
    expect(result).toMatchObject({ invalidItems: 3, unsupportedItems: 1, hiddenItems: 2, unknownItems: 1 });
  });

  it.each([
    `<https://example.com${pathname}?page=2>; rel="next"`,
    `<${origin}/api/v1/courses/11/assignments?page=2>; rel="next"`,
    '<javascript:alert(1)>; rel="next"',
    `<${origin}${pathname}?page=2#fragment>; rel="next"`,
    `<${origin}${pathname}?page=2>; rel="next`,
    `<${origin}${pathname}?page=2>; title="next page"`,
    `<${origin}${pathname}?page=2>; rel="next", <${origin}${pathname}?page=3>; rel="next"`,
  ])('rejects unsafe or malformed pagination before dispatching another request', async link => {
    fetchMock.mockResolvedValue(response([assignment()], firstUrl, 200, link));
    await expect(getAssignments('10', controller.signal)).rejects.toMatchObject({ code: 'INVALID_RESPONSE' });
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it('reads relations as header parameters rather than text inside a quoted title', async () => {
    fetchMock.mockResolvedValue(response([assignment()], firstUrl, 200, `<${firstUrl}>; title="unrelated; rel=next marker"; rel="last"`));
    await expect(getAssignments('10', controller.signal)).resolves.toMatchObject({ items: [expect.objectContaining({ id: '1' })] });
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it('rejects an unexpected final course path and repeated next URLs', async () => {
    fetchMock.mockResolvedValueOnce(response([assignment()], `${origin}/api/v1/courses/11/assignments`));
    await expect(getAssignments('10', controller.signal)).rejects.toMatchObject({ code: 'INVALID_RESPONSE' });
    const second = `${origin}${pathname}?page=2`;
    fetchMock.mockResolvedValueOnce(response([assignment()], firstUrl, 200, `<${second}>; rel="next"`))
      .mockResolvedValueOnce(response([], second, 200, `<${second}>; rel="next"`));
    await expect(getAssignments('10', controller.signal)).rejects.toMatchObject({ code: 'INVALID_RESPONSE' });
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it.each([false, true])('allows exactly 100 pages and rejects a 101st page: overflow=%s', async overflow => {
    let pages = 0;
    fetchMock.mockImplementation(async input => {
      pages++;
      return response([], String(input), 200, pages < 100 || overflow ? `<${origin}${pathname}?page=${pages + 1}>; rel="next"` : undefined);
    });
    const pending = getAssignments('10', controller.signal);
    if (overflow) await expect(pending).rejects.toMatchObject({ code: 'INVALID_RESPONSE' });
    else await expect(pending).resolves.toMatchObject({ items: [] });
    expect(fetchMock).toHaveBeenCalledTimes(100);
  });

  it.each([503, 200])('rejects the whole course if the final page fails or is not a list: status=%s', async status => {
    const second = `${origin}${pathname}?page=2`;
    fetchMock.mockResolvedValueOnce(response([assignment()], firstUrl, 200, `<${second}>; rel="next"`))
      .mockResolvedValueOnce(response({ privateDetail: 'Private response' }, second, status));
    await expect(getAssignments('10', controller.signal)).rejects.toMatchObject({ code: status === 503 ? 'REQUEST_FAILED' : 'INVALID_RESPONSE' });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});

describe('assignment state', () => {
  const base: Assignment = {
    id: '1', courseId: '10', title: 'Fixture assignment', due: { kind: 'none' }, unlock: { kind: 'none' }, updatedAt: { kind: 'none' },
    published: true, lockedForUser: false, submissionTypes: ['online_upload'],
    submission: { workflowState: 'unsubmitted', submittedAt: { kind: 'none' }, excused: false, redoRequest: false, assignmentVisible: true },
  };
  it.each<[Partial<NonNullable<Assignment['submission']>> | null, AssignmentState]>([
    [null, 'unknown'],
    [{ excused: true, redoRequest: true }, 'excused'],
    [{ workflowState: 'submitted', redoRequest: true }, 'resubmit_required'],
    [{ workflowState: 'submitted', submittedAt: { kind: 'unknown', reason: 'invalid' } }, 'submitted'],
    [{ workflowState: 'pending_review' }, 'submitted'],
    [{ workflowState: 'graded', submittedAt: { kind: 'known', at: '2026-10-20T16:00:00.000Z' } }, 'submitted'],
    [{ workflowState: 'graded' }, 'review_required'],
    [{ workflowState: 'graded', submittedAt: { kind: 'unknown', reason: 'missing' } }, 'unknown'],
    [{}, 'incomplete'],
    [{ submittedAt: { kind: 'known', at: '2026-10-20T16:00:00.000Z' } }, 'unknown'],
    [{ submittedAt: { kind: 'unknown', reason: 'invalid' } }, 'unknown'],
    [{ workflowState: 'unknown' }, 'unknown'],
    [{ excused: null, redoRequest: null }, 'incomplete'],
    [{ workflowState: 'submitted', excused: null, redoRequest: null }, 'submitted'],
  ])('classifies submission evidence %j as %s', (changes, expected) => {
    const item = { ...base, submission: changes === null ? null : { ...base.submission!, ...changes } };
    const before = structuredClone(item);
    expect(getAssignmentState(item)).toBe(expected);
    expect(item).toEqual(before);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('whole-course collection', () => {
  it('classifies raw deadlines at millisecond boundaries without changing rows, order or diagnostics', async () => {
    const now = Date.now();
    const fixtures = [
      ['Future', new Date(now + 1).toISOString()],
      ['Exact', '2026-10-21T01:00:00+09:00'],
      ['Past', new Date(now - 1).toISOString()],
      ['Same instant', '2026-10-20T16:00:00Z'],
      ['None', null], ['Missing', undefined], ['Invalid', 'invalid'],
    ].map(([name, due_at], index) => ({ ...pendingAssignment(index + 1), name, due_at }));
    fetchMock.mockImplementation(async input => String(input).endsWith('/profile') ? response(profile, String(input)) : response(fixtures, String(input)));
    await expect(reportAssignments([course(10)], user, controller.signal)).resolves.toBeNull();
    const rows = vi.mocked(console.table).mock.calls[0]![0] as Record<string, unknown>[];
    expect(rows.map(row => [row.title, row.dueState])).toEqual([
      ['Past', 'overdue'], ['Exact', 'overdue'], ['Same instant', 'overdue'], ['Future', 'upcoming'],
      ['None', 'none'], ['Missing', 'unknown'], ['Invalid', 'unknown'],
    ]);
    expect(Object.keys(rows[0]!)).toEqual([
      'courseName', 'title', 'unlock', 'due', 'dueState', 'lockedForUser', 'submission.workflowState',
      'submission.submittedAt', 'submission.excused', 'submission.redoRequest', 'officialState',
    ]);
    expect(console.info).toHaveBeenCalledExactlyOnceWith('[ssu-lms-helper]', 'ASSIGNMENTS', 'CONFIRMED', {
      ...emptySummary, succeededCourses: 1, count: 7, displayedCount: 7, unknownItems: 2,
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(vi.getTimerCount()).toBe(0);
    expect(console.warn).not.toHaveBeenCalled();
  });

  it('classifies deadlines using the time after final account confirmation', async () => {
    const now = Date.now();
    let confirm!: () => void;
    fetchMock.mockImplementation(async input => String(input).endsWith('/profile')
      ? new Promise(resolve => { confirm = () => resolve(response(profile, String(input))); })
      : response([{ ...pendingAssignment(), due_at: new Date(now + 1_000).toISOString() }], String(input)));
    const pending = reportAssignments([course(10)], user, controller.signal);
    await vi.advanceTimersByTimeAsync(0);
    expect(console.table).not.toHaveBeenCalled();
    vi.setSystemTime(now + 1_000);
    confirm();
    await pending;
    expect(console.table).toHaveBeenCalledExactlyOnceWith([expect.objectContaining({ dueState: 'overdue', officialState: 'incomplete' })]);
  });

  it('hides only explicit locks and preserves unknown lock values and collection diagnostics', async () => {
    const fixtures = [true, false, null, undefined, 'true', 'false'].map((locked, index) => ({
      ...pendingAssignment(index + 1), name: `Lock ${index}`, locked_for_user: locked,
    }));
    fetchMock.mockImplementation(async input => String(input).endsWith('/profile') ? response(profile, String(input)) : response(fixtures, String(input)));
    await expect(reportAssignments([course(10)], user, controller.signal)).resolves.toBeNull();
    expect(console.info).toHaveBeenCalledExactlyOnceWith('[ssu-lms-helper]', 'ASSIGNMENTS', 'CONFIRMED', {
      ...emptySummary, succeededCourses: 1, count: 6, displayedCount: 5, unknownItems: 4,
    });
    const rows = vi.mocked(console.table).mock.calls[0]![0] as Record<string, unknown>[];
    expect(rows.map(row => [row.title, row.lockedForUser])).toEqual([
      ['Lock 1', '아니오'], ['Lock 2', '확인 필요'], ['Lock 3', '확인 필요'], ['Lock 4', '확인 필요'], ['Lock 5', '확인 필요'],
    ]);
    expect(console.warn).not.toHaveBeenCalled();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(vi.getTimerCount()).toBe(0);
    const all = await getAssignments('10', controller.signal);
    expect(all.items.map(item => item.lockedForUser)).toEqual([true, false, null, null, null, null]);
    expect(all).toMatchObject({ invalidItems: 0, hiddenItems: 0, unknownItems: 4 });
  });

  it('reports a confirmed total without a table or a refresh when every remaining item is locked with no future start', async () => {
    fetchMock.mockImplementation(async input => String(input).endsWith('/profile') ? response(profile, String(input))
      : response([{ ...pendingAssignment(), locked_for_user: true }], String(input)));
    await expect(reportAssignments([course(10)], user, controller.signal)).resolves.toBeNull();
    expect(console.info).toHaveBeenCalledExactlyOnceWith('[ssu-lms-helper]', 'ASSIGNMENTS', 'CONFIRMED', {
      ...emptySummary, succeededCourses: 1, count: 1, displayedCount: 0,
    });
    expect(console.table).not.toHaveBeenCalled();
    expect(console.warn).not.toHaveBeenCalled();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('hides only known future unlocks, returns the nearest remaining unlock and shows exact boundaries in Korean time', async () => {
    const now = Date.parse('2026-10-20T16:00:00Z');
    vi.setSystemTime(now);
    const fixtures = [
      { ...pendingAssignment(1), name: 'Before', unlock_at: '2026-10-20T15:59:59Z' },
      { ...pendingAssignment(2), name: 'Exact', unlock_at: '2026-10-21T01:00:00+09:00' },
      { ...pendingAssignment(3), name: 'Nearest', unlock_at: '2026-10-21T01:00:01+09:00' },
      { ...pendingAssignment(4), name: 'Later', unlock_at: '2026-10-20T16:00:02Z' },
      { ...pendingAssignment(5), name: 'None', unlock_at: null },
      { ...pendingAssignment(6), name: 'Missing', unlock_at: undefined },
      { ...pendingAssignment(7), name: 'Invalid', unlock_at: 'invalid' },
      { ...assignment(8), name: 'Submitted', unlock_at: '2026-10-20T16:00:00.100Z' },
      { ...pendingAssignment(9), name: 'Excused', unlock_at: '2026-10-20T16:00:00.200Z',
        submission: { ...pendingAssignment().submission, excused: true } },
    ];
    fetchMock.mockImplementation(async input => String(input).endsWith('/profile') ? response(profile, String(input)) : response(fixtures, String(input)));
    await expect(reportAssignments([course(10)], user, controller.signal)).resolves.toBe(now + 1_000);
    expect(console.info).toHaveBeenCalledExactlyOnceWith('[ssu-lms-helper]', 'ASSIGNMENTS', 'CONFIRMED', {
      ...emptySummary, succeededCourses: 1, count: 9, displayedCount: 5, unknownItems: 2,
    });
    const rows = vi.mocked(console.table).mock.calls[0]![0] as Record<string, unknown>[];
    expect(rows.map(row => [row.title, row.unlock])).toEqual([
      ['Before', '2026. 10. 21. 00:59:59'], ['Exact', '2026. 10. 21. 01:00:00'], ['None', '시작일 없음'],
      ['Missing', '시작일 확인 필요'], ['Invalid', '시작일 확인 필요'],
    ]);
    expect(rows.every(row => row.officialState === 'incomplete')).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('schedules even when all remaining items are hidden and reads the clock after account confirmation', async () => {
    const now = Date.parse('2026-10-20T16:00:00Z');
    vi.setSystemTime(now);
    let confirm!: () => void;
    fetchMock.mockImplementation(async input => String(input).endsWith('/profile')
      ? new Promise(resolve => { confirm = () => resolve(response(profile, String(input))); })
      : response([{ ...pendingAssignment(), unlock_at: new Date(now + 1_000).toISOString() }], String(input)));
    const hidden = reportAssignments([course(10)], user, controller.signal);
    await vi.advanceTimersByTimeAsync(0);
    confirm();
    await expect(hidden).resolves.toBe(now + 1_000);
    expect(console.table).not.toHaveBeenCalled();
    expect(console.info).toHaveBeenLastCalledWith('[ssu-lms-helper]', 'ASSIGNMENTS', 'CONFIRMED', {
      ...emptySummary, succeededCourses: 1, count: 1, displayedCount: 0,
    });
    const started = reportAssignments([course(10)], user, controller.signal);
    await vi.advanceTimersByTimeAsync(0);
    vi.setSystemTime(now + 1_000);
    confirm();
    await expect(started).resolves.toBeNull();
    expect(console.table).toHaveBeenCalledTimes(1);
  });

  it.each([false, true])('reports a nonempty table only after final account confirmation: empty=%s', async empty => {
    let confirm!: () => void;
    fetchMock.mockImplementation(async input => String(input).endsWith('/profile')
      ? new Promise(resolve => { confirm = () => resolve(response(profile, String(input))); })
      : response(empty ? [] : [pendingAssignment()], String(input)));
    const pending = reportAssignments([course(10)], user, controller.signal);
    await vi.advanceTimersByTimeAsync(0);
    expect(console.info).not.toHaveBeenCalled();
    expect(console.table).not.toHaveBeenCalled();
    confirm();
    await pending;
    expect(console.info).toHaveBeenCalledExactlyOnceWith('[ssu-lms-helper]', 'ASSIGNMENTS', 'CONFIRMED', {
      ...emptySummary, succeededCourses: 1, count: empty ? 0 : 1, displayedCount: empty ? 0 : 1,
    });
    if (empty) expect(console.table).not.toHaveBeenCalled();
    else {
      expect(console.table).toHaveBeenCalledExactlyOnceWith([{
        courseName: 'Private course', title: 'Fixture assignment', unlock: '시작일 없음', due: '2026. 10. 20. 23:59:37', dueState: 'overdue', lockedForUser: '아니오',
        'submission.workflowState': 'unsubmitted', 'submission.submittedAt': '제출 시각 없음', 'submission.excused': '아니오', 'submission.redoRequest': '아니오', officialState: 'incomplete',
      }]);
      expect(vi.mocked(console.info).mock.invocationCallOrder[0]).toBeLessThan(vi.mocked(console.table).mock.invocationCallOrder[0]!);
    }
    expect(fetchMock.mock.calls.map(call => String(call[0]))).toEqual([firstUrl, `${origin}/api/v1/users/self/profile`]);
    expect(console.warn).not.toHaveBeenCalled();
  });

  it('keeps total and unknown diagnostics but prints no table when every item is submitted or excused', async () => {
    const fixtures = [
      { ...assignment(), submission: { ...assignment().submission, excused: undefined, redo_request: undefined } },
      { ...assignment(2), submission: { ...assignment().submission, excused: true, redo_request: true } },
    ];
    fetchMock.mockImplementation(async input => String(input).endsWith('/profile') ? response(profile, String(input)) : response(fixtures, String(input)));
    await reportAssignments([course(10)], user, controller.signal);
    expect(console.info).toHaveBeenCalledExactlyOnceWith('[ssu-lms-helper]', 'ASSIGNMENTS', 'CONFIRMED', {
      ...emptySummary, succeededCourses: 1, count: 2, displayedCount: 0, unknownItems: 1,
    });
    expect(console.table).not.toHaveBeenCalled();
    expect(console.warn).not.toHaveBeenCalled();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('excludes locked resubmissions and sorts remaining evidence with stable course/API ties', async () => {
    const early = '2026-10-20T16:00:00Z';
    const fixtures: Record<string, unknown[]> = {
      '10': [
        { ...assignment(1), name: 'Missing submission', due_at: undefined, locked_for_user: undefined, submission: null },
        { ...assignment(2), name: 'Graded without submission time', due_at: early,
          submission: { workflow_state: 'graded', submitted_at: null, excused: null } },
        { ...assignment(3), name: 'Resubmit', due_at: early, locked_for_user: true, submission: { ...assignment().submission, submitted_at: early, redo_request: true } },
      ],
      '11': [
        { ...assignment(1, 11), name: 'Pending review', due_at: early,
          submission: { workflow_state: 'pending_review', submitted_at: 'invalid', excused: true, redo_request: true } },
        { ...assignment(2, 11), name: 'Unsubmitted', due_at: null,
          submission: { workflow_state: 'unsubmitted', submitted_at: null, excused: false, redo_request: false } },
        { ...assignment(3, 11), name: 'Future state', due_at: 'invalid',
          submission: { workflow_state: 'future', excused: 'false', redo_request: null } },
        { ...pendingAssignment(4, 11), name: 'Tied across courses', due_at: early },
      ],
      '12': [
        { ...pendingAssignment(1, 12), name: 'Later', due_at: '2026-10-21T03:00:00Z' },
        { ...assignment(2, 12), name: 'Submitted and excluded', due_at: early },
      ],
    };
    const requests = new Map<string, () => void>();
    fetchMock.mockImplementation(async input => {
      const url = String(input);
      if (url.endsWith('/profile')) return response(profile, url);
      const id = new URL(url).pathname.split('/')[4]!;
      return new Promise(resolve => requests.set(id, () => resolve(response(fixtures[id], url))));
    });
    const pending = reportAssignments([10, 11, 12].map(id => ({ ...course(id), name: `Course ${id}` })), user, controller.signal);
    await vi.advanceTimersByTimeAsync(0);
    for (const id of ['12', '11', '10']) { requests.get(id)!(); await vi.advanceTimersByTimeAsync(0); }
    await pending;
    expect(console.table).toHaveBeenCalledExactlyOnceWith([
      { courseName: 'Course 10', title: 'Graded without submission time', unlock: '시작일 없음', due: '2026. 10. 21. 01:00:00', dueState: 'overdue', lockedForUser: '아니오',
        'submission.workflowState': 'graded', 'submission.submittedAt': '제출 시각 없음', 'submission.excused': '확인 필요', 'submission.redoRequest': '확인 필요', officialState: 'review_required' },
      { courseName: 'Course 11', title: 'Tied across courses', unlock: '시작일 없음', due: '2026. 10. 21. 01:00:00', dueState: 'overdue', lockedForUser: '아니오',
        'submission.workflowState': 'unsubmitted', 'submission.submittedAt': '제출 시각 없음', 'submission.excused': '아니오', 'submission.redoRequest': '아니오', officialState: 'incomplete' },
      { courseName: 'Course 12', title: 'Later', unlock: '시작일 없음', due: '2026. 10. 21. 12:00:00', dueState: 'upcoming', lockedForUser: '아니오',
        'submission.workflowState': 'unsubmitted', 'submission.submittedAt': '제출 시각 없음', 'submission.excused': '아니오', 'submission.redoRequest': '아니오', officialState: 'incomplete' },
      { courseName: 'Course 11', title: 'Unsubmitted', unlock: '시작일 없음', due: '마감 없음', dueState: 'none', lockedForUser: '아니오',
        'submission.workflowState': 'unsubmitted', 'submission.submittedAt': '제출 시각 없음', 'submission.excused': '아니오', 'submission.redoRequest': '아니오', officialState: 'incomplete' },
      { courseName: 'Course 10', title: 'Missing submission', unlock: '시작일 없음', due: '마감 확인 필요', dueState: 'unknown', lockedForUser: '확인 필요',
        'submission.workflowState': '확인 필요', 'submission.submittedAt': '제출 시각 확인 필요', 'submission.excused': '확인 필요', 'submission.redoRequest': '확인 필요', officialState: 'unknown' },
      { courseName: 'Course 11', title: 'Future state', unlock: '시작일 없음', due: '마감 확인 필요', dueState: 'unknown', lockedForUser: '아니오',
        'submission.workflowState': '확인 필요', 'submission.submittedAt': '제출 시각 확인 필요', 'submission.excused': '확인 필요', 'submission.redoRequest': '확인 필요', officialState: 'unknown' },
    ]);
    expect(console.info).toHaveBeenCalledExactlyOnceWith('[ssu-lms-helper]', 'ASSIGNMENTS', 'CONFIRMED', {
      ...emptySummary, succeededCourses: 3, count: 9, displayedCount: 6, unknownItems: 5,
    });
  });

  it('omits every page of a failed course from the partial table', async () => {
    fetchMock.mockImplementation(async input => {
      const url = String(input);
      if (url.endsWith('/profile')) return response(profile, url);
      if (url.includes('/11/assignments')) return response([pendingAssignment(1, 11)], url);
      if (url.includes('page=2')) return response({}, url, 503);
      return response([assignment()], url, 200, `<${firstUrl}&page=2>; rel="next"`);
    });
    await reportAssignments([10, 11].map(course), user, controller.signal);
    expect(console.warn).toHaveBeenCalledExactlyOnceWith('[ssu-lms-helper]', 'ASSIGNMENTS', 'PARTIAL', {
      ...emptySummary, succeededCourses: 1, failedCourses: 1, count: 1, displayedCount: 1,
    });
    expect(console.table).toHaveBeenCalledExactlyOnceWith([{
      courseName: 'Private course', title: 'Fixture assignment', unlock: '시작일 없음', due: '2026. 10. 20. 23:59:37', dueState: 'overdue', lockedForUser: '아니오',
      'submission.workflowState': 'unsubmitted', 'submission.submittedAt': '제출 시각 없음', 'submission.excused': '아니오', 'submission.redoRequest': '아니오', officialState: 'incomplete',
    }]);
  });

  it('limits concurrency to three, continues after failures and rechecks the account before reporting', async () => {
    const requests: { url: string; complete: (data: unknown, status?: number) => void }[] = [];
    let active = 0;
    let maxActive = 0;
    fetchMock.mockImplementation(async input => {
      const url = String(input);
      if (url.endsWith('/profile')) return response(profile, url);
      active++;
      maxActive = Math.max(maxActive, active);
      return new Promise<Response>(resolve => requests.push({ url, complete: (data, status = 200) => { active--; resolve(response(data, url, status)); } }));
    });
    const pending = reportAssignments([10, 11, 12, 13, 14].map(course), user, controller.signal);
    await vi.advanceTimersByTimeAsync(0);
    expect(requests).toHaveLength(3);
    expect(fetchMock.mock.calls.some(call => String(call[0]).endsWith('/profile'))).toBe(false);
    requests[1]!.complete({}, 403);
    await vi.advanceTimersByTimeAsync(0);
    expect(requests).toHaveLength(4);
    requests[0]!.complete([pendingAssignment()]);
    requests[2]!.complete({}, 404);
    await vi.advanceTimersByTimeAsync(0);
    expect(requests).toHaveLength(5);
    requests[3]!.complete({}, 503);
    requests[4]!.complete([]);
    await pending;
    expect(maxActive).toBe(3);
    expect(fetchMock.mock.calls.filter(call => String(call[0]).endsWith('/profile'))).toHaveLength(2);
    expect(console.warn).toHaveBeenCalledExactlyOnceWith('[ssu-lms-helper]', 'ASSIGNMENTS', 'PARTIAL', { ...emptySummary, succeededCourses: 2, failedCourses: 3, count: 1, displayedCount: 1 });
    expect(console.info).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
    expect(console.table).toHaveBeenCalledTimes(1);
    expect(vi.mocked(console.table).mock.calls[0]![0]).toHaveLength(1);
  });

  it('reports item damage separately from a failed course', async () => {
    fetchMock.mockImplementation(async input => String(input).endsWith('/profile') ? response(profile, String(input)) : response([pendingAssignment(), { id: 0 }], String(input)));
    await reportAssignments([course(10)], user, controller.signal);
    expect(console.warn).toHaveBeenCalledExactlyOnceWith('[ssu-lms-helper]', 'ASSIGNMENTS', 'PARTIAL', { ...emptySummary, succeededCourses: 1, count: 1, displayedCount: 1, invalidItems: 1 });
    expect(console.table).toHaveBeenCalledTimes(1);
    expect(vi.mocked(console.table).mock.calls[0]![0]).toHaveLength(1);
  });

  it('stops pending and queued work when a profile check confirms authentication failure after a course 401', async () => {
    const requests: { signal: AbortSignal; complete: (status: number) => void }[] = [];
    fetchMock.mockImplementation(async (input, init) => {
      if (String(input).endsWith('/profile')) return response({}, String(input), 401);
      return new Promise(resolve => requests.push({
        signal: init!.signal!, complete: status => resolve(response([], String(input), status)),
      }));
    });
    const pending = reportAssignments([10, 11, 12, 13, 14].map(course), user, controller.signal);
    await vi.advanceTimersByTimeAsync(0);
    requests[0]!.complete(401);
    await vi.advanceTimersByTimeAsync(0);
    expect(requests).toHaveLength(3);
    expect(requests.slice(1).every(request => request.signal.aborted)).toBe(true);
    requests[1]!.complete(200);
    requests[2]!.complete(200);
    await pending;
    expect(console.warn).toHaveBeenCalledExactlyOnceWith('[ssu-lms-helper]', 'ASSIGNMENTS', 'AUTH_REQUIRED');
    expect(console.info).not.toHaveBeenCalled();
    expect(fetchMock).toHaveBeenCalledTimes(4);
    expect(vi.getTimerCount()).toBe(0);
    expect(console.table).not.toHaveBeenCalled();
  });

  it('shares concurrent and subsequent permission checks within a batch and performs a fresh final check', async () => {
    const requests: { complete: (data: unknown, status?: number) => void }[] = [];
    const checks: { complete: () => void }[] = [];
    fetchMock.mockImplementation(async input => {
      const url = String(input);
      if (url.endsWith('/profile')) return new Promise(resolve => checks.push({ complete: () => resolve(response(profile, url)) }));
      return new Promise(resolve => requests.push({ complete: (data, status = 200) => resolve(response(data, url, status)) }));
    });
    const pending = reportAssignments([10, 11, 12, 13, 14].map(course), user, controller.signal);
    await vi.advanceTimersByTimeAsync(0);
    requests[0]!.complete({}, 401);
    requests[1]!.complete({}, 401);
    await vi.advanceTimersByTimeAsync(0);
    expect(checks).toHaveLength(1);
    checks[0]!.complete();
    await vi.advanceTimersByTimeAsync(0);
    expect(requests).toHaveLength(5);
    requests[3]!.complete({}, 401);
    await vi.advanceTimersByTimeAsync(0);
    expect(checks).toHaveLength(1);
    requests[2]!.complete([pendingAssignment(1, 12)]);
    requests[4]!.complete([]);
    await vi.advanceTimersByTimeAsync(0);
    expect(checks).toHaveLength(2);
    expect(console.warn).not.toHaveBeenCalled();
    expect(console.table).not.toHaveBeenCalled();
    checks[1]!.complete();
    await pending;
    expect(console.warn).toHaveBeenCalledExactlyOnceWith('[ssu-lms-helper]', 'ASSIGNMENTS', 'PARTIAL', {
      ...emptySummary, succeededCourses: 2, failedCourses: 3, count: 1, displayedCount: 1,
    });
    expect(console.info).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each([
    { data: { ...profile, id: 43 }, status: 200, code: 'ACCOUNT_CHANGED' },
    { data: { ...profile, login_id: 'other-fixture' }, status: 200, code: 'ACCOUNT_CHANGED' },
    { data: {}, status: 503, code: 'REQUEST_FAILED' },
  ])('does not treat a course 401 as a local failure when account revalidation changes or fails: $code', async ({ data, status, code }) => {
    fetchMock.mockImplementation(async input => String(input).endsWith('/profile') ? response(data, String(input), status) : response({}, String(input), 401));
    await reportAssignments([course(10)], user, controller.signal);
    expect(console.warn).toHaveBeenCalledExactlyOnceWith('[ssu-lms-helper]', 'ASSIGNMENTS', code);
    expect(console.info).not.toHaveBeenCalled();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(vi.getTimerCount()).toBe(0);
    expect(console.table).not.toHaveBeenCalled();
  });

  it.each([
    { data: { ...profile, id: 43 }, status: 200, code: 'ACCOUNT_CHANGED' },
    { data: { ...profile, login_id: 'other-fixture' }, status: 200, code: 'ACCOUNT_CHANGED' },
    { data: {}, status: 401, code: 'AUTH_REQUIRED' },
    { data: {}, status: 503, code: 'REQUEST_FAILED' },
  ])('does not report collection success if account confirmation changes or fails: $code', async ({ data, status, code }) => {
    fetchMock.mockImplementation(async input => String(input).endsWith('/profile') ? response(data, String(input), status) : response([assignment()], String(input)));
    await reportAssignments([course(10)], user, controller.signal);
    expect(console.warn).toHaveBeenCalledExactlyOnceWith('[ssu-lms-helper]', 'ASSIGNMENTS', code);
    expect(console.info).not.toHaveBeenCalled();
    expect(console.table).not.toHaveBeenCalled();
  });

  it.each([false, true])('cancels a late account response and stays silent after invalidation: course401=%s', async course401 => {
    const removeListener = vi.spyOn(controller.signal, 'removeEventListener');
    let complete!: () => void;
    let profileSignal!: AbortSignal;
    fetchMock.mockImplementation(async (input, init) => {
      if (!String(input).endsWith('/profile')) return response([], String(input), course401 ? 401 : 200);
      profileSignal = init!.signal!;
      return new Promise(resolve => { complete = () => resolve(response(profile, String(input))); });
    });
    const pending = reportAssignments([course(10)], user, controller.signal);
    await vi.advanceTimersByTimeAsync(0);
    controller.abort();
    expect(profileSignal.aborted).toBe(true);
    complete();
    await pending;
    await reportAssignments([course(10)], user, controller.signal);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(console.info).not.toHaveBeenCalled();
    expect(console.warn).not.toHaveBeenCalled();
    expect(removeListener).toHaveBeenCalledWith('abort', expect.any(Function));
    expect(console.table).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });


  it.each([{ restricted: [10] }, { restricted: [10, 11, 12] }])('reports known restrictions without warnings or assignment requests for those courses: $restricted', async ({ restricted }) => {
    vi.mocked(getRestrictedCourseIds).mockResolvedValue(new Set([...restricted.map(String), '99']));
    fetchMock.mockImplementation(async input => String(input).endsWith('/profile') ? response(profile, String(input)) : response([], String(input)));
    await reportAssignments([10, 11, 12].map(course), user, controller.signal);
    const assignmentCalls = fetchMock.mock.calls.filter(call => !String(call[0]).endsWith('/profile'));
    expect(assignmentCalls).toHaveLength(3 - restricted.length);
    for (const [url] of assignmentCalls) expect(restricted).not.toContain(Number(String(url).match(/courses\/(\d+)/)?.[1]));
    expect(console.info).toHaveBeenCalledExactlyOnceWith('[ssu-lms-helper]', 'ASSIGNMENTS', 'PARTIAL', {
      ...emptySummary, succeededCourses: 3 - restricted.length, restrictedCourses: restricted.length,
    });
    expect(console.warn).not.toHaveBeenCalled();
  });

  it.each([401, 403])('bounds profile checks and reports failure if every unexpected permission request fails: %s', async status => {
    fetchMock.mockImplementation(async input => String(input).endsWith('/profile') ? response(profile, String(input)) : response({}, String(input), status));
    await reportAssignments(Array.from({ length: 25 }, (_, index) => course(index + 1)), user, controller.signal);
    expect(fetchMock.mock.calls.filter(call => String(call[0]).endsWith('/profile'))).toHaveLength(2);
    expect(fetchMock).toHaveBeenCalledTimes(27);
    expect(console.warn).toHaveBeenCalledExactlyOnceWith('[ssu-lms-helper]', 'ASSIGNMENTS', 'FAILED', { ...emptySummary, failedCourses: 25 });
    expect(console.info).not.toHaveBeenCalled();
    expect(console.table).not.toHaveBeenCalled();
  });

  it.each([404, 503])('falls back to full collection if the restriction lookup fails: %s', async status => {
    const { LmsRequestError } = await import('../src/lms/client');
    vi.mocked(getRestrictedCourseIds).mockRejectedValue(new LmsRequestError('REQUEST_FAILED', status));
    fetchMock.mockImplementation(async input => String(input).endsWith('/profile') ? response(profile, String(input)) : response([], String(input)));
    await reportAssignments([10, 11].map(course), user, controller.signal);
    expect(fetchMock.mock.calls.filter(call => !String(call[0]).endsWith('/profile'))).toHaveLength(2);
    expect(console.info).toHaveBeenCalledExactlyOnceWith('[ssu-lms-helper]', 'ASSIGNMENTS', 'CONFIRMED', {
      ...emptySummary, succeededCourses: 2, accessCheck: 'UNAVAILABLE',
    });
    expect(console.warn).not.toHaveBeenCalled();
  });

  it.each([200, 401])('revalidates a restriction lookup auth failure before falling back or stopping: profile=%s', async status => {
    const { LmsRequestError } = await import('../src/lms/client');
    vi.mocked(getRestrictedCourseIds).mockRejectedValue(new LmsRequestError('AUTH_REQUIRED', 401));
    fetchMock.mockImplementation(async input => String(input).endsWith('/profile') ? response(profile, String(input), status) : response([], String(input)));
    await reportAssignments([10, 11].map(course), user, controller.signal);
    if (status === 200) {
      expect(fetchMock).toHaveBeenCalledTimes(4);
      expect(console.info).toHaveBeenCalledExactlyOnceWith('[ssu-lms-helper]', 'ASSIGNMENTS', 'CONFIRMED', {
        ...emptySummary, succeededCourses: 2, accessCheck: 'UNAVAILABLE',
      });
      expect(console.warn).not.toHaveBeenCalled();
    } else {
      expect(fetchMock).toHaveBeenCalledOnce();
      expect(console.warn).toHaveBeenCalledExactlyOnceWith('[ssu-lms-helper]', 'ASSIGNMENTS', 'AUTH_REQUIRED');
      expect(console.info).not.toHaveBeenCalled();
    }
  });

  it('discards a late restriction lookup after cancellation without starting assignments', async () => {
    let complete!: (ids: Set<string>) => void;
    let accessSignal!: AbortSignal;
    vi.mocked(getRestrictedCourseIds).mockImplementation(signal => {
      accessSignal = signal;
      return new Promise(resolve => { complete = resolve; });
    });
    const pending = reportAssignments([course(10)], user, controller.signal);
    controller.abort();
    expect(accessSignal.aborted).toBe(true);
    complete(new Set());
    await pending;
    expect(fetchMock).not.toHaveBeenCalled();
    expect(console.info).not.toHaveBeenCalled();
    expect(console.warn).not.toHaveBeenCalled();
    expect(console.table).not.toHaveBeenCalled();
  });

  it('reports an empty confirmed course scope without assignment requests', async () => {
    fetchMock.mockResolvedValue(response(profile, `${origin}/api/v1/users/self/profile`));
    await reportAssignments([], user, controller.signal);
    expect(getRestrictedCourseIds).not.toHaveBeenCalled();
    expect(fetchMock).toHaveBeenCalledExactlyOnceWith(`${origin}/api/v1/users/self/profile`, expect.any(Object));
    expect(console.info).toHaveBeenCalledExactlyOnceWith('[ssu-lms-helper]', 'ASSIGNMENTS', 'CONFIRMED', emptySummary);
    expect(console.warn).not.toHaveBeenCalled();
    expect(console.table).not.toHaveBeenCalled();
  });
});
