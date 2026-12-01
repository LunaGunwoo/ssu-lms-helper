import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { getAssignmentDetail } from '../src/lms/assignments';
const origin = 'https://canvas.ssu.ac.kr';
const user = { id: '42', loginId: 'fixture' };
const assignment = { id: 2, course_id: 1, name: 'Fixture assignment', due_at: null, locked_for_user: false, description: '<p>Fixture body</p>', submission: { body: 'Must not be returned' } };
const fetchMock = vi.fn<typeof fetch>();
let controller: AbortController;
function response(data: unknown, url: string, status = 200) { return Object.defineProperty(new Response(JSON.stringify(data), { status }), 'url', { value: url }); }
beforeEach(() => {
  vi.useFakeTimers(); controller = new AbortController(); fetchMock.mockReset(); vi.stubGlobal('fetch', fetchMock);
  fetchMock.mockImplementation(async input => response(String(input).endsWith('/profile') ? { id: 42, login_id: 'fixture' } : assignment, String(input)));
});
afterEach(() => { controller.abort(); expect(vi.getTimerCount()).toBe(0); vi.unstubAllGlobals(); vi.useRealTimers(); });
it('reads only one assignment, verifies the account and returns no submission data', async () => {
  expect(await getAssignmentDetail(user, '1', '2', controller.signal)).toEqual({ title: assignment.name, due: { kind: 'none' }, restricted: false, body: { kind: 'html', value: assignment.description } });
  expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([`${origin}/api/v1/courses/1/assignments/2`, `${origin}/api/v1/users/self/profile`]);
  expect(fetchMock.mock.calls.every(([, init]) => init?.method === undefined)).toBe(true);
});
it.each([true, false])('distinguishes a restricted body from a genuinely empty body: restricted=%s', async restricted => {
  const normal = fetchMock.getMockImplementation()!;
  fetchMock.mockImplementation((input, init) => String(input).endsWith('/profile') ? normal(input, init) : Promise.resolve(response({ ...assignment, locked_for_user: restricted, description: restricted ? undefined : null }, String(input))));
  expect(await getAssignmentDetail(user, '1', '2', controller.signal)).toMatchObject({ restricted, body: { value: '' } });
});
it.each(['course', 'assignment', 'body', 'profile', 'profile-failed', 'forbidden', 'missing', 'redirect'] as const)('rejects mismatched or inaccessible detail: %s', async scenario => {
  fetchMock.mockImplementation(async input => {
    const url = String(input);
    if (url.endsWith('/profile')) return response({ id: scenario === 'profile' ? 43 : 42, login_id: 'fixture' }, url, scenario === 'profile-failed' ? 503 : 200);
    return response({ ...assignment, id: scenario === 'assignment' ? 3 : 2, course_id: scenario === 'course' ? 9 : 1, description: scenario === 'body' ? undefined : assignment.description }, scenario === 'redirect' ? origin + '/login' : url, scenario === 'forbidden' ? 403 : scenario === 'missing' ? 404 : 200);
  });
  await expect(getAssignmentDetail(user, '1', '2', controller.signal)).rejects.toMatchObject({ code: scenario === 'profile' ? 'ACCOUNT_CHANGED' : scenario === 'profile-failed' ? 'AUTH_REQUIRED' : ['forbidden', 'missing'].includes(scenario) ? 'REQUEST_FAILED' : 'INVALID_RESPONSE', ...(['forbidden', 'missing'].includes(scenario) ? { status: scenario === 'forbidden' ? 403 : 404 } : {}) });
});
it('aborts a late detail before starting the final profile request and rejects invalid ids before any request', async () => {
  let finish!: () => void;
  fetchMock.mockImplementation(input => new Promise(resolve => { finish = () => resolve(response(assignment, String(input))); }));
  const pending = getAssignmentDetail(user, '1', '2', controller.signal); const rejected = expect(pending).rejects.toBeDefined();
  controller.abort(); finish(); await rejected; expect(fetchMock).toHaveBeenCalledOnce();
  fetchMock.mockClear(); await expect(getAssignmentDetail(user, '../1', '2', new AbortController().signal)).rejects.toMatchObject({ code: 'INVALID_RESPONSE' });
  expect(fetchMock).not.toHaveBeenCalled();
});
