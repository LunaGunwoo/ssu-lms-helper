import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getAssignments, reportAssignments } from '../src/lms/assignments';
import { getRestrictedCourseIds } from '../src/lms/courses';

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

function response(data: unknown, url = firstUrl, status = 200, link?: string): Response {
  return Object.defineProperty(new Response(JSON.stringify(data), { status, headers: link ? { Link: link } : {} }), 'url', { value: url });
}

const course = (id: number) => ({ id: String(id), termId: '100', name: 'Private course', ended: false });
const emptySummary = { succeededCourses: 0, failedCourses: 0, restrictedCourses: 0, count: 0, invalidItems: 0, unsupportedItems: 0, hiddenItems: 0, unknownItems: 0, accessCheck: 'AVAILABLE' };

beforeEach(() => {
  vi.useFakeTimers();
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
      { ...assignment(1), due_at: null, submission: { workflow_state: 'graded', submitted_at: null, excused: null } },
      { ...assignment(2), due_at: undefined, published: 'false', submission_types: ['future_type'], submission: { workflow_state: 'future_state' } },
      { ...assignment(3), due_at: '2026-10-20T23:59:37', submission: null },
      { ...assignment(4), due_at: '2026-02-30T00:00:00Z' },
    ]));
    const result = await getAssignments('10', controller.signal);
    expect(result.items.map(item => item.due)).toEqual([
      { kind: 'none' }, { kind: 'unknown', reason: 'missing' }, { kind: 'unknown', reason: 'invalid' }, { kind: 'unknown', reason: 'invalid' },
    ]);
    expect(result.items[0]?.submission).toEqual({ workflowState: 'graded', submittedAt: { kind: 'none' }, excused: null, redoRequest: null, assignmentVisible: null });
    expect(result.items[1]).toMatchObject({ published: null, submissionTypes: ['unknown'], submission: { workflowState: 'unknown', submittedAt: { kind: 'unknown', reason: 'missing' } } });
    expect(result.items[2]?.submission).toBeNull();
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
    expect(result.items.map(item => item.id)).toEqual(['1', '9']);
    expect(result).toMatchObject({ invalidItems: 3, unsupportedItems: 2, hiddenItems: 2, unknownItems: 1 });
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

describe('whole-course collection', () => {
  it.each([false, true])('reports a nonempty table only after final account confirmation: empty=%s', async empty => {
    let confirm!: () => void;
    fetchMock.mockImplementation(async input => String(input).endsWith('/profile')
      ? new Promise(resolve => { confirm = () => resolve(response(profile, String(input))); })
      : response(empty ? [] : [assignment()], String(input)));
    const pending = reportAssignments([course(10)], user, controller.signal);
    await vi.advanceTimersByTimeAsync(0);
    expect(console.info).not.toHaveBeenCalled();
    expect(console.table).not.toHaveBeenCalled();
    confirm();
    await pending;
    expect(console.info).toHaveBeenCalledExactlyOnceWith('[ssu-lms-helper]', 'ASSIGNMENTS', 'CONFIRMED', {
      ...emptySummary, succeededCourses: 1, count: empty ? 0 : 1,
    });
    if (empty) expect(console.table).not.toHaveBeenCalled();
    else {
      expect(console.table).toHaveBeenCalledExactlyOnceWith([{
        courseName: 'Private course', title: 'Fixture assignment', due: '2026. 10. 20. 23:59:37',
        'submission.workflowState': 'submitted', 'submission.submittedAt': '2026. 10. 10. 09:00:01', 'submission.excused': '아니오', 'submission.redoRequest': '아니오',
      }]);
      expect(vi.mocked(console.info).mock.invocationCallOrder[0]).toBeLessThan(vi.mocked(console.table).mock.invocationCallOrder[0]!);
    }
    expect(fetchMock.mock.calls.map(call => String(call[0]))).toEqual([firstUrl, `${origin}/api/v1/users/self/profile`]);
    expect(console.warn).not.toHaveBeenCalled();
  });

  it('sorts by deadline with stable course/API ties despite out-of-order responses and preserves submission evidence', async () => {
    const early = '2026-10-20T16:00:00Z';
    const fixtures: Record<string, unknown[]> = {
      '10': [
        { ...assignment(1), name: 'Missing submission', due_at: undefined, submission: null },
        { ...assignment(2), name: 'Graded without submission time', due_at: early,
          submission: { workflow_state: 'graded', submitted_at: null, excused: null } },
        { ...assignment(3), name: 'Submitted', due_at: early, submission: { ...assignment().submission, submitted_at: early } },
      ],
      '11': [
        { ...assignment(1, 11), name: 'Pending review', due_at: early,
          submission: { workflow_state: 'pending_review', submitted_at: 'invalid', excused: true, redo_request: true } },
        { ...assignment(2, 11), name: 'Unsubmitted', due_at: null,
          submission: { workflow_state: 'unsubmitted', submitted_at: null, excused: false, redo_request: false } },
        { ...assignment(3, 11), name: 'Future state', due_at: 'invalid',
          submission: { workflow_state: 'future', excused: 'false', redo_request: null } },
      ],
      '12': [{ ...assignment(1, 12), name: 'Later', due_at: '2026-10-21T03:00:00Z' }],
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
      { courseName: 'Course 10', title: 'Graded without submission time', due: '2026. 10. 21. 01:00:00',
        'submission.workflowState': 'graded', 'submission.submittedAt': '제출 시각 없음', 'submission.excused': '확인 필요', 'submission.redoRequest': '확인 필요' },
      { courseName: 'Course 10', title: 'Submitted', due: '2026. 10. 21. 01:00:00',
        'submission.workflowState': 'submitted', 'submission.submittedAt': '2026. 10. 21. 01:00:00', 'submission.excused': '아니오', 'submission.redoRequest': '아니오' },
      { courseName: 'Course 11', title: 'Pending review', due: '2026. 10. 21. 01:00:00',
        'submission.workflowState': 'pending_review', 'submission.submittedAt': '제출 시각 확인 필요', 'submission.excused': '예', 'submission.redoRequest': '예' },
      { courseName: 'Course 12', title: 'Later', due: '2026. 10. 21. 12:00:00',
        'submission.workflowState': 'submitted', 'submission.submittedAt': '2026. 10. 10. 09:00:01', 'submission.excused': '아니오', 'submission.redoRequest': '아니오' },
      { courseName: 'Course 11', title: 'Unsubmitted', due: '마감 없음',
        'submission.workflowState': 'unsubmitted', 'submission.submittedAt': '제출 시각 없음', 'submission.excused': '아니오', 'submission.redoRequest': '아니오' },
      { courseName: 'Course 10', title: 'Missing submission', due: '마감 확인 필요',
        'submission.workflowState': '확인 필요', 'submission.submittedAt': '제출 시각 확인 필요', 'submission.excused': '확인 필요', 'submission.redoRequest': '확인 필요' },
      { courseName: 'Course 11', title: 'Future state', due: '마감 확인 필요',
        'submission.workflowState': '확인 필요', 'submission.submittedAt': '제출 시각 확인 필요', 'submission.excused': '확인 필요', 'submission.redoRequest': '확인 필요' },
    ]);
    expect(console.info).toHaveBeenCalledExactlyOnceWith('[ssu-lms-helper]', 'ASSIGNMENTS', 'CONFIRMED', {
      ...emptySummary, succeededCourses: 3, count: 7, unknownItems: 5,
    });
  });

  it('omits every page of a failed course from the partial table', async () => {
    fetchMock.mockImplementation(async input => {
      const url = String(input);
      if (url.endsWith('/profile')) return response(profile, url);
      if (url.includes('/11/assignments')) return response([assignment(1, 11)], url);
      if (url.includes('page=2')) return response({}, url, 503);
      return response([assignment()], url, 200, `<${firstUrl}&page=2>; rel="next"`);
    });
    await reportAssignments([10, 11].map(course), user, controller.signal);
    expect(console.warn).toHaveBeenCalledExactlyOnceWith('[ssu-lms-helper]', 'ASSIGNMENTS', 'PARTIAL', {
      ...emptySummary, succeededCourses: 1, failedCourses: 1, count: 1,
    });
    expect(console.table).toHaveBeenCalledExactlyOnceWith([{
      courseName: 'Private course', title: 'Fixture assignment', due: '2026. 10. 20. 23:59:37',
      'submission.workflowState': 'submitted', 'submission.submittedAt': '2026. 10. 10. 09:00:01', 'submission.excused': '아니오', 'submission.redoRequest': '아니오',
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
    requests[0]!.complete([assignment()]);
    requests[2]!.complete({}, 404);
    await vi.advanceTimersByTimeAsync(0);
    expect(requests).toHaveLength(5);
    requests[3]!.complete({}, 503);
    requests[4]!.complete([]);
    await pending;
    expect(maxActive).toBe(3);
    expect(fetchMock.mock.calls.filter(call => String(call[0]).endsWith('/profile'))).toHaveLength(2);
    expect(console.warn).toHaveBeenCalledExactlyOnceWith('[ssu-lms-helper]', 'ASSIGNMENTS', 'PARTIAL', { ...emptySummary, succeededCourses: 2, failedCourses: 3, count: 1 });
    expect(console.info).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
    expect(console.table).toHaveBeenCalledTimes(1);
    expect(vi.mocked(console.table).mock.calls[0]![0]).toHaveLength(1);
  });

  it('reports item damage separately from a failed course', async () => {
    fetchMock.mockImplementation(async input => String(input).endsWith('/profile') ? response(profile, String(input)) : response([assignment(), { id: 0 }], String(input)));
    await reportAssignments([course(10)], user, controller.signal);
    expect(console.warn).toHaveBeenCalledExactlyOnceWith('[ssu-lms-helper]', 'ASSIGNMENTS', 'PARTIAL', { ...emptySummary, succeededCourses: 1, count: 1, invalidItems: 1 });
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
    requests[2]!.complete([assignment(1, 12)]);
    requests[4]!.complete([]);
    await vi.advanceTimersByTimeAsync(0);
    expect(checks).toHaveLength(2);
    expect(console.warn).not.toHaveBeenCalled();
    expect(console.table).not.toHaveBeenCalled();
    checks[1]!.complete();
    await pending;
    expect(console.warn).toHaveBeenCalledExactlyOnceWith('[ssu-lms-helper]', 'ASSIGNMENTS', 'PARTIAL', {
      ...emptySummary, succeededCourses: 2, failedCourses: 3, count: 1,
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
