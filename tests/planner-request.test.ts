import { afterEach, expect, it, vi } from 'vitest';
import { requestPlannerNote, patchPlannerNote, requestPlannerDeletion, requestPlannerArchive } from '../src/lms/client';
const input = { title: 'Fixture', details: 'Plain memo', todoDate: '2026-11-15T14:59:00.000Z', courseId: null };
afterEach(() => vi.unstubAllGlobals());
it('restricts deletion and archive writes to their personal paths with CSRF', async () => {
  vi.stubGlobal('document', { cookie: '_csrf_token=fixture%3Dcsrf' });
  const fetcher = vi.fn(async (url: string) => Object.defineProperty(new Response('{}'), 'url', { value: url })); vi.stubGlobal('fetch', fetcher);
  const signal = new AbortController().signal;
  await requestPlannerDeletion('101', signal);
  await requestPlannerArchive('cGxhbm5lcjoxMDE', 'archives', 'PUT', signal, { schemaVersion: 1 });
  const first = fetcher.mock.calls[0] as unknown as [string, RequestInit];
  expect(first[0]).toBe('https://canvas.ssu.ac.kr/api/v1/planner_notes/101'); expect(first[1]).toMatchObject({ method: 'DELETE', headers: { 'X-CSRF-Token': 'fixture=csrf' } });
  const second = fetcher.mock.calls[1] as unknown as [string, RequestInit];
  expect(second[0]).toContain('/archives/cGxhbm5lcjoxMDE?ns=app.ssu-lms-todo'); expect(JSON.parse(String(second[1].body))).toEqual({ ns: 'app.ssu-lms-todo', data: { schemaVersion: 1 } });
  await expect(requestPlannerDeletion('../assignments', signal)).rejects.toMatchObject({ code: 'INVALID_RESPONSE' });
  await expect(requestPlannerArchive('../source', 'archives', 'PUT', signal)).rejects.toMatchObject({ code: 'INVALID_RESPONSE' });
  expect(fetcher).toHaveBeenCalledTimes(2);
});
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
