import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { getCurrentUser, reportCurrentUser } from '../src/lms/current-user';

const profileUrl = 'https://canvas.ssu.ac.kr/api/v1/users/self/profile';
const fetchMock = vi.fn<typeof fetch>();
const profile = { id: 42, login_id: 'fixture-login', name: 'Private fixture name', email: 'fixture@example.com' };
let controller: AbortController;

function response(body: string, status = 200, url = profileUrl): Response {
  return Object.defineProperty(new Response(body, { status }), 'url', { value: url });
}

function waitForAbort(_input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  return new Promise((_resolve, reject) => {
    init?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true });
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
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

it.each([
  JSON.stringify(profile),
  `while(1);${JSON.stringify({ ...profile, id: '42' })}`,
])('reads a profile using the Canvas session and returns only normalized identifiers', async body => {
  const removeListener = vi.spyOn(controller.signal, 'removeEventListener');
  fetchMock.mockResolvedValue(response(body));
  await expect(getCurrentUser(controller.signal)).resolves.toEqual({ id: '42', loginId: 'fixture-login' });
  expect(fetchMock).toHaveBeenCalledExactlyOnceWith(profileUrl, {
    credentials: 'same-origin',
    headers: { Accept: 'application/json', 'X-Requested-With': 'XMLHttpRequest' },
    signal: expect.any(AbortSignal),
  });
  expect(removeListener).toHaveBeenCalledWith('abort', expect.any(Function));
  expect(vi.getTimerCount()).toBe(0);
});

it.each([
  { status: 401, body: '<html>Login</html>', code: 'AUTH_REQUIRED' },
  { status: 403, body: '', code: 'AUTH_REQUIRED' },
  { status: 503, body: '', code: 'REQUEST_FAILED' },
  { body: '<html>Login</html>', code: 'INVALID_RESPONSE' },
  { body: JSON.stringify(profile), url: 'https://example.com/login', code: 'INVALID_RESPONSE' },
  { body: JSON.stringify({ id: 42 }), code: 'INVALID_RESPONSE' },
  { body: JSON.stringify({ ...profile, id: -1 }), code: 'INVALID_RESPONSE' },
])('rejects an unusable profile: $code, $status, $url', async ({ body, status, url, code }) => {
  fetchMock.mockResolvedValue(response(body, status, url));
  await expect(getCurrentUser(controller.signal)).rejects.toMatchObject({ code });
  expect(fetchMock).toHaveBeenCalledOnce();
  expect(vi.getTimerCount()).toBe(0);
});

it('waits until fifteen seconds before aborting a pending request and clearing its timer', async () => {
  fetchMock.mockImplementation(waitForAbort);
  const pending = expect(getCurrentUser(controller.signal)).rejects.toMatchObject({ code: 'REQUEST_TIMEOUT' });
  const requestSignal = fetchMock.mock.calls[0]?.[1]?.signal;
  await vi.advanceTimersByTimeAsync(14_999);
  expect(requestSignal?.aborted).toBe(false);
  await vi.advanceTimersByTimeAsync(1);
  await pending;
  expect(requestSignal?.aborted).toBe(true);
  expect(vi.getTimerCount()).toBe(0);
});

it('cancels the pending request silently when the context is invalidated', async () => {
  fetchMock.mockImplementation(waitForAbort);
  const pending = reportCurrentUser(controller.signal);
  const requestSignal = fetchMock.mock.calls[0]?.[1]?.signal;
  controller.abort();
  await pending;
  expect(requestSignal?.aborted).toBe(true);
  expect(console.info).not.toHaveBeenCalled();
  expect(console.warn).not.toHaveBeenCalled();
  expect(vi.getTimerCount()).toBe(0);
});

it('does not start a request for an already invalid context', async () => {
  controller.abort();
  await expect(getCurrentUser(controller.signal)).rejects.toMatchObject({ name: 'AbortError' });
  expect(fetchMock).not.toHaveBeenCalled();
  expect(vi.getTimerCount()).toBe(0);
});

it('reports success without logging profile fields', async () => {
  fetchMock.mockResolvedValue(response(JSON.stringify(profile)));
  await expect(reportCurrentUser(controller.signal)).resolves.toEqual({ id: '42', loginId: 'fixture-login' });
  expect(console.info).toHaveBeenCalledExactlyOnceWith('[ssu-lms-helper]', 'CURRENT_USER', 'CONFIRMED');
  expect(console.warn).not.toHaveBeenCalled();
});

it('reports a network failure without logging the underlying error detail', async () => {
  fetchMock.mockRejectedValue(new Error('Private transport error detail'));
  await expect(reportCurrentUser(controller.signal)).resolves.toBeNull();
  expect(console.warn).toHaveBeenCalledExactlyOnceWith('[ssu-lms-helper]', 'CURRENT_USER', 'REQUEST_FAILED');
  expect(console.info).not.toHaveBeenCalled();
  expect(vi.getTimerCount()).toBe(0);
});
