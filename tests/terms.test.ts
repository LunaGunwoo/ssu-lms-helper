import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { getTerms } from '../src/lms/terms';

const fetchMock = vi.fn<typeof fetch>();
const cookie = vi.fn(() => 'xn_api_token=fixture%3Dtoken');
const terms = { enrollment_terms: [{ id: 10, name: 'Term A', default: true }, { id: '20', name: 'Term B' }] };
let controller: AbortController;

function response(status = 200, data: unknown = terms): Response {
  return Object.defineProperty(new Response(JSON.stringify(data), { status }), 'url', {
    value: 'https://canvas.ssu.ac.kr/learningx/api/v1/users/fixture/terms',
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  fetchMock.mockReset();
  cookie.mockReset().mockReturnValue('xn_api_token=fixture%3Dtoken');
  vi.stubGlobal('fetch', fetchMock);
  vi.stubGlobal('document', { get cookie() { return cookie(); } });
  controller = new AbortController();
});

afterEach(() => {
  controller.abort();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it('encodes loginId, decodes the exact cookie and keeps only normalized term fields', async () => {
  fetchMock.mockResolvedValue(response());
  await expect(getTerms('fixture/login value', controller.signal)).resolves.toEqual([
    { id: '10', name: 'Term A' }, { id: '20', name: 'Term B' },
  ]);
  expect(fetchMock).toHaveBeenCalledExactlyOnceWith(
    'https://canvas.ssu.ac.kr/learningx/api/v1/users/fixture%2Flogin%20value/terms?include_invited_course_contained=true',
    { credentials: 'same-origin', headers: { Accept: 'application/json', Authorization: 'Bearer fixture=token' }, signal: expect.any(AbortSignal) },
  );
  expect(vi.getTimerCount()).toBe(0);
});

it.each(['other_xn_api_token=fixture', 'xn_api_token=', 'xn_api_token=%E0%A4%A'])('requires authentication without sending an unusable cookie: %s', async value => {
  cookie.mockReturnValue(value);
  await expect(getTerms('fixture', controller.signal)).rejects.toMatchObject({ code: 'AUTH_REQUIRED' });
  expect(fetchMock).not.toHaveBeenCalled();
});

it('rereads the cookie once after a 401 and sends the updated token', async () => {
  fetchMock.mockImplementationOnce(async () => {
    cookie.mockReturnValue('xn_api_token=updated%3Dtoken');
    return response(401);
  }).mockResolvedValueOnce(response());
  await getTerms('fixture', controller.signal);
  expect(fetchMock).toHaveBeenCalledTimes(2);
  expect(cookie).toHaveBeenCalledTimes(2);
  expect(fetchMock.mock.calls.map(call => call[1]?.headers)).toEqual([
    { Accept: 'application/json', Authorization: 'Bearer fixture=token' },
    { Accept: 'application/json', Authorization: 'Bearer updated=token' },
  ]);
  expect(vi.getTimerCount()).toBe(0);
});

it('stops after a second 401', async () => {
  fetchMock.mockResolvedValue(response(401));
  await expect(getTerms('fixture', controller.signal)).rejects.toMatchObject({ code: 'AUTH_REQUIRED' });
  expect(fetchMock).toHaveBeenCalledTimes(2);
});

it.each([
  { status: 403, data: {}, code: 'AUTH_REQUIRED' },
  { status: 503, data: {}, code: 'REQUEST_FAILED' },
  { status: 200, data: { enrollment_terms: [{ id: 10 }] }, code: 'INVALID_RESPONSE' },
])('does not retry other failures: $status, $code', async ({ status, data, code }) => {
  fetchMock.mockResolvedValue(response(status, data));
  await expect(getTerms('fixture', controller.signal)).rejects.toMatchObject({ code });
  expect(fetchMock).toHaveBeenCalledOnce();
});

it('does not read a token or send a request for an already aborted context', async () => {
  controller.abort();
  await expect(getTerms('fixture', controller.signal)).rejects.toMatchObject({ name: 'AbortError' });
  expect(cookie).not.toHaveBeenCalled();
  expect(fetchMock).not.toHaveBeenCalled();
});

it('does not retry authentication when the context is aborted during a response', async () => {
  fetchMock.mockImplementationOnce(async () => {
    controller.abort();
    return response(401);
  });
  await expect(getTerms('fixture', controller.signal)).rejects.toMatchObject({ name: 'AbortError' });
  expect(fetchMock).toHaveBeenCalledOnce();
  expect(vi.getTimerCount()).toBe(0);
});
