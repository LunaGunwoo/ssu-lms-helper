import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { getCourses, reportCourses } from '../src/lms/courses';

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

it('queries every selected term and keeps normalized, deduplicated courses including ended courses', async () => {
  const course = { id: 101, term_id: '10', name: ' Course A ', ended: false, professors: 'Private fixture' };
  fetchMock.mockResolvedValue(response([course, { ...course, id: '101' }, { id: '102', term_id: 20, name: 'Course B', ended: true }]));
  await expect(getCourses(['10', '20', '10'], controller.signal)).resolves.toEqual([
    { id: '101', termId: '10', name: 'Course A', ended: false },
    { id: '102', termId: '20', name: 'Course B', ended: true },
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

it.each([
  { data: { courses: [] } },
  { data: [{ id: 101, term_id: 10, name: 'Course A', ended: false }, { id: 102, term_id: 10, name: 'Course B' }] },
  { data: [{ id: 101, term_id: 10, name: 'Course A', ended: false }, { id: 102, term_id: 99, name: 'Course B', ended: false }] },
])('rejects malformed or out-of-scope course data without returning a partial list', async ({ data }) => {
  fetchMock.mockResolvedValue(response(data));
  await expect(getCourses(['10'], controller.signal)).rejects.toMatchObject({ code: 'INVALID_RESPONSE' });
  expect(fetchMock).toHaveBeenCalledOnce();
});

it('reports a successful empty response as zero courses', async () => {
  fetchMock.mockResolvedValue(response([]));
  await reportCourses(['10'], controller.signal);
  expect(console.info).toHaveBeenCalledExactlyOnceWith('[ssu-lms-helper]', 'COURSES', 'CONFIRMED', { count: 0 });
  expect(console.warn).not.toHaveBeenCalled();
});

it('reports only the count of valid courses', async () => {
  fetchMock.mockResolvedValue(response([{ id: 101, term_id: 10, name: 'Private course', ended: true }]));
  await reportCourses(['10'], controller.signal);
  expect(console.info).toHaveBeenCalledExactlyOnceWith('[ssu-lms-helper]', 'COURSES', 'CONFIRMED', { count: 1 });
  expect(console.warn).not.toHaveBeenCalled();
});

it.each([
  { data: {}, status: 403, code: 'AUTH_REQUIRED' },
  { data: { privateDetail: 'Private response' }, status: 200, code: 'INVALID_RESPONSE' },
])('does not report failed requests as zero courses or log response details: $code', async ({ data, status, code }) => {
  fetchMock.mockResolvedValue(response(data, status));
  await reportCourses(['10'], controller.signal);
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
