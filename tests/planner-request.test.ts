import { afterEach, expect, it, vi } from 'vitest';
import { requestPlannerNote, patchPlannerNote } from '../src/lms/client';
const input = { title: 'Fixture', details: 'Plain memo', todoDate: '2026-11-15T14:59:00.000Z', courseId: null };
afterEach(() => vi.unstubAllGlobals());
it('PUTs only the changed fields and uses explicit null for course unlinking', async () => {
  vi.stubGlobal('document', { cookie: '_csrf_token=fixture%3Dcsrf' });
  const fetcher = vi.fn(async (url: string) => Object.defineProperty(new Response('{}'), 'url', { value: url })); vi.stubGlobal('fetch', fetcher);
  await patchPlannerNote('101', { title: 'New', courseId: null }, new AbortController().signal);
  const [url, options] = fetcher.mock.calls[0]! as unknown as [string, RequestInit];
  expect(url).toBe('https://canvas.ssu.ac.kr/api/v1/planner_notes/101'); expect(options.method).toBe('PUT');
  expect(JSON.parse(String(options.body))).toEqual({ title: 'New', course_id: null });
});
it.each([null, '12'])('sends only personal note fields with Canvas CSRF, course=%s', async courseId => {
  vi.stubGlobal('document', { cookie: '_csrf_token=fixture%3Dcsrf; xn_api_token=must-not-be-used' });
  const fetcher = vi.fn(async (url: string) => Object.defineProperty(new Response(JSON.stringify({ id: 101 }), { status: 201 }), 'url', { value: url }));
  vi.stubGlobal('fetch', fetcher);
  await requestPlannerNote({ ...input, courseId }, new AbortController().signal);
  const [url, options] = fetcher.mock.calls[0]! as unknown as [string, RequestInit];
  expect(url).toBe('https://canvas.ssu.ac.kr/api/v1/planner_notes');
  expect(options.method).toBe('POST'); expect(options.redirect).toBe('error');
  expect(options.headers).toMatchObject({ 'X-CSRF-Token': 'fixture=csrf', 'Content-Type': 'application/json' });
  expect(options.headers).not.toHaveProperty('Authorization');
  expect(JSON.parse(String(options.body))).toEqual({ title: input.title, details: input.details, todo_date: input.todoDate, ...(courseId ? { course_id: courseId } : {}) });
});
it('does not send any request without a CSRF token', async () => {
  vi.stubGlobal('document', { cookie: '' }); const fetcher = vi.fn(); vi.stubGlobal('fetch', fetcher);
  await expect(requestPlannerNote(input, new AbortController().signal)).rejects.toMatchObject({ code: 'AUTH_REQUIRED' });
  expect(fetcher).not.toHaveBeenCalled();
});
