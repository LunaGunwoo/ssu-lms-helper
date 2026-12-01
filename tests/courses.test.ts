import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { getCourses, getRestrictedCourseIds, reportCourses } from '../src/lms/courses';

const fetchMock = vi.fn<typeof fetch>();
let controller: AbortController;

function response(data: unknown, status = 200): Response {
  return Object.defineProperty(new Response(JSON.stringify(data), { status }), 'url', {
    value: 'https://canvas.ssu.ac.kr/learningx/api/v1/learn_activities/courses',
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
  vi.stubGlobal('document', { cookie: 'xn_api_token=fixture%3Dtoken' });
  vi.spyOn(console, 'info').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  controller = new AbortController();
});

afterEach(() => {
  controller.abort();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it('queries every selected term and keeps normalized, deduplicated ongoing courses', async () => {
  const course = { id: 101, term_id: '10', name: ' Course A ', ended: false, professors: 'Private fixture' };
  fetchMock.mockResolvedValue(response([
    course, { ...course, id: '101' },
    { id: '102', term_id: 20, name: 'Ended course', ended: true },
    { id: '103', term_id: 20, name: 'Course B', ended: false },
  ]));
  await expect(getCourses(['10', '20', '10'], controller.signal)).resolves.toEqual([
    { id: '101', termId: '10', name: 'Course A', ended: false },
    { id: '103', termId: '20', name: 'Course B', ended: false },
  ]);
  expect(fetchMock).toHaveBeenCalledExactlyOnceWith(
    'https://canvas.ssu.ac.kr/learningx/api/v1/learn_activities/courses?term_ids%5B%5D=10&term_ids%5B%5D=20',
    { credentials: 'same-origin', headers: { Accept: 'application/json', Authorization: 'Bearer fixture=token' }, signal: expect.any(AbortSignal) },
  );
  expect(vi.getTimerCount()).toBe(0);
});

it('does not broaden an empty selection or send malformed term IDs', async () => {
  await expect(getCourses([], controller.signal)).resolves.toEqual([]);
  await expect(getCourses(['10', 'bad'], controller.signal)).rejects.toMatchObject({ code: 'INVALID_RESPONSE' });
  expect(fetchMock).not.toHaveBeenCalled();
});

it('preserves explicit course modes without treating missing or malformed flags as false', async () => {
  const base = { term_id: 10, name: 'Fixture course', ended: false };
  fetchMock.mockResolvedValue(response([
    { ...base, id: 1, use_purecanvas: true }, { ...base, id: 2, use_purecanvas: false },
    { ...base, id: 3 }, { ...base, id: 4, use_purecanvas: 'false' },
  ]));
  const courses = await getCourses(['10'], controller.signal);
  expect(courses.map(course => course.usePureCanvas)).toEqual([true, false, undefined, undefined]);
});

it.each([
  { data: { courses: [] } },
  { data: [{ id: 101, term_id: 10, name: 'Course A', ended: false }, { id: 102, term_id: 10, name: 'Course B' }] },
  { data: [{ id: 101, term_id: 10, name: 'Course A', ended: false }, { id: 102, term_id: 99, name: 'Course B', ended: false }] },
])('rejects malformed or out-of-scope course data without returning a partial list', async ({ data }) => {
  fetchMock.mockResolvedValue(response(data));
  await expect(getCourses(['10'], controller.signal)).rejects.toMatchObject({ code: 'INVALID_RESPONSE' });
  expect(fetchMock).toHaveBeenCalledOnce();
});

it.each([
  { data: [] },
  { data: [{ id: 101, term_id: 10, name: 'Ended course', ended: true }] },
])('reports zero courses when the response is empty or all courses have ended: %j', async ({ data }) => {
  fetchMock.mockResolvedValue(response(data));
  await expect(reportCourses(['10'], controller.signal)).resolves.toEqual([]);
  expect(console.info).toHaveBeenCalledExactlyOnceWith('[ssu-lms-helper]', 'COURSES', 'CONFIRMED', { count: 0 });
  expect(console.warn).not.toHaveBeenCalled();
});

it('reports only the count of ongoing courses', async () => {
  fetchMock.mockResolvedValue(response([
    { id: 101, term_id: 10, name: 'Private course', ended: false },
    { id: 102, term_id: 10, name: 'Ended course', ended: true },
  ]));
  await expect(reportCourses(['10'], controller.signal)).resolves.toEqual([{ id: '101', termId: '10', name: 'Private course', ended: false }]);
  expect(console.info).toHaveBeenCalledExactlyOnceWith('[ssu-lms-helper]', 'COURSES', 'CONFIRMED', { count: 1 });
  expect(console.warn).not.toHaveBeenCalled();
});

it.each([
  { data: {}, status: 403, code: 'AUTH_REQUIRED' },
  { data: { privateDetail: 'Private response' }, status: 200, code: 'INVALID_RESPONSE' },
])('does not report failed requests as zero courses or log response details: $code', async ({ data, status, code }) => {
  fetchMock.mockResolvedValue(response(data, status));
  await expect(reportCourses(['10'], controller.signal)).resolves.toBeNull();
  expect(console.warn).toHaveBeenCalledExactlyOnceWith('[ssu-lms-helper]', 'COURSES', code);
  expect(console.info).not.toHaveBeenCalled();
});

it('does not log transport errors or start requests in an invalid context', async () => {
  fetchMock.mockRejectedValueOnce(new Error('Private transport detail'));
  await reportCourses(['10'], controller.signal);
  expect(console.warn).toHaveBeenCalledExactlyOnceWith('[ssu-lms-helper]', 'COURSES', 'REQUEST_FAILED');
  controller.abort();
  await reportCourses(['10'], controller.signal);
  expect(fetchMock).toHaveBeenCalledOnce();
  expect(console.warn).toHaveBeenCalledOnce();
  expect(console.info).not.toHaveBeenCalled();
  expect(vi.getTimerCount()).toBe(0);
});
const accessUrl = 'https://canvas.ssu.ac.kr/api/v1/courses?per_page=100&state[]=available&state[]=completed&state[]=unpublished';

function accessPage(data: unknown, url = accessUrl, status = 200, link?: string): Response {
  return Object.defineProperty(new Response(JSON.stringify(data), { status, headers: link ? { Link: link } : {} }), 'url', { value: url });
}

it('reads every access page but restricts only explicitly true flags, independent of ended state', async () => {
  const second = 'https://canvas.ssu.ac.kr/api/v1/courses?opaque=second';
  const last = 'https://canvas.ssu.ac.kr/api/v1/courses?opaque=last';
  fetchMock.mockResolvedValueOnce(accessPage([
    { id: 10, access_restricted_by_date: true }, { id: 11, access_restricted_by_date: false, ended: true },
    { id: 12 }, { id: 13, access_restricted_by_date: 'true' },
  ], accessUrl, 200, '<' + second + '>; rel="next"'))
    .mockResolvedValueOnce(accessPage([], second, 200, '<' + last + '>; rel="next"'))
    .mockResolvedValueOnce(accessPage([{ id: '10', access_restricted_by_date: true }, { id: 14, access_restricted_by_date: true }], last));
  await expect(getRestrictedCourseIds(controller.signal)).resolves.toEqual(new Set(['10', '14']));
  expect(fetchMock.mock.calls.map(call => call[0])).toEqual([accessUrl, second, last]);
  expect(fetchMock.mock.calls[0]?.[1]).toEqual({
    credentials: 'same-origin', headers: { Accept: 'application/json', 'X-Requested-With': 'XMLHttpRequest' }, signal: expect.any(AbortSignal),
  });
  expect(vi.getTimerCount()).toBe(0);
});

it.each([
  { data: { courses: [] } },
  { data: [{ id: 0, access_restricted_by_date: true }] },
  { data: [{ id: 10, access_restricted_by_date: true }, { id: '10', access_restricted_by_date: false }] },
])('rejects ambiguous restriction metadata instead of excluding courses from it: %j', async ({ data }) => {
  fetchMock.mockResolvedValue(accessPage(data));
  await expect(getRestrictedCourseIds(controller.signal)).rejects.toMatchObject({ code: 'INVALID_RESPONSE' });
  expect(fetchMock).toHaveBeenCalledOnce();
});

it.each([503, 200])('does not return partial restrictions when the last page fails: %s', async status => {
  const second = 'https://canvas.ssu.ac.kr/api/v1/courses?page=2';
  fetchMock.mockResolvedValueOnce(accessPage([{ id: 10, access_restricted_by_date: true }], accessUrl, 200, '<' + second + '>; rel="next"'))
    .mockResolvedValueOnce(accessPage({}, second, status));
  await expect(getRestrictedCourseIds(controller.signal)).rejects.toMatchObject({ code: status === 503 ? 'REQUEST_FAILED' : 'INVALID_RESPONSE' });
  expect(fetchMock).toHaveBeenCalledTimes(2);
});

it('requires restriction pagination and final URLs to stay on the course inventory endpoint', async () => {
  fetchMock.mockResolvedValueOnce(accessPage([], accessUrl, 200, '<https://canvas.ssu.ac.kr/api/v1/courses/10/assignments>; rel="next"'));
  await expect(getRestrictedCourseIds(controller.signal)).rejects.toMatchObject({ code: 'INVALID_RESPONSE' });
  fetchMock.mockResolvedValueOnce(accessPage([], 'https://canvas.ssu.ac.kr/api/v1/courses/10/assignments'));
  await expect(getRestrictedCourseIds(controller.signal)).rejects.toMatchObject({ code: 'INVALID_RESPONSE' });
  expect(fetchMock).toHaveBeenCalledTimes(2);
});

it.each([false, true])('caps restriction lookup at 100 pages: overflow=%s', async overflow => {
  let pages = 0;
  fetchMock.mockImplementation(async input => {
    pages++;
    return accessPage([], String(input), 200, pages < 100 || overflow ? '<https://canvas.ssu.ac.kr/api/v1/courses?page=' + (pages + 1) + '>; rel="next"' : undefined);
  });
  const pending = getRestrictedCourseIds(controller.signal);
  if (overflow) await expect(pending).rejects.toMatchObject({ code: 'INVALID_RESPONSE' });
  else await expect(pending).resolves.toEqual(new Set());
  expect(fetchMock).toHaveBeenCalledTimes(100);
});

it('cancels a pending inventory page and never follows its late next link', async () => {
  let complete!: () => void;
  let requestSignal!: AbortSignal;
  fetchMock.mockImplementation(async (_input, init) => {
    requestSignal = init!.signal!;
    return new Promise(resolve => { complete = () => resolve(accessPage([], accessUrl, 200, '<https://canvas.ssu.ac.kr/api/v1/courses?page=2>; rel="next"')); });
  });
  const pending = getRestrictedCourseIds(controller.signal);
  const rejected = expect(pending).rejects.toThrow();
  controller.abort();
  expect(requestSignal.aborted).toBe(true);
  complete();
  await rejected;
  await expect(getRestrictedCourseIds(controller.signal)).rejects.toThrow();
  expect(fetchMock).toHaveBeenCalledOnce();
  expect(vi.getTimerCount()).toBe(0);
});
