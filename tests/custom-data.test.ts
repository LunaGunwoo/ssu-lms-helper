import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { deleteProbe, getProbe, putProbe, type ProbeRecord } from '../src/lms/custom-data';
import { requestPlannerArchiveRecord } from '../src/lms/client';

const id = '11111111-1111-4111-8111-111111111111';
const user = { id: '42', loginId: 'fixture-login' };
const record: ProbeRecord = { schemaVersion: 1, value: 'created', mutationId: id, updatedAt: '2026-11-03T00:00:00Z' };
const fetchMock = vi.fn<typeof fetch>();
let controller: AbortController;
function response(data: unknown, url: string, status = 200) {
  return Object.defineProperty(new Response(JSON.stringify(data), { status }), 'url', { value: url });
}
beforeEach(() => {
  vi.useFakeTimers();
  controller = new AbortController();
  vi.stubGlobal('document', { cookie: '_csrf_token=fixture%3Dtoken; xn_api_token=unused' });
  vi.stubGlobal('fetch', fetchMock);
  fetchMock.mockReset().mockImplementation(async input => response(String(input).endsWith('/profile') ? { id: 42, login_id: user.loginId } : { data: record }, String(input)));
});
afterEach(() => { controller.abort(); vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.useRealTimers(); });

it('round-trips a record, updates it and deletes only the fixed probe using the session and decoded CSRF', async () => {
  let stored: ProbeRecord | null = null;
  fetchMock.mockImplementation(async (input, init) => {
    const url = String(input);
    if (url.endsWith('/profile')) return response({ id: 42, login_id: user.loginId }, url);
    expect(url).toBe(`https://canvas.ssu.ac.kr/api/v1/users/self/custom_data/ssu_lms_todo/v1/probes/${id}?ns=app.ssu-lms-todo`);
    expect(init?.credentials).toBe('same-origin');
    expect(init?.redirect).toBe('error');
    const headers = init!.headers as Record<string, string>;
    expect(headers.Authorization).toBeUndefined();
    if (init?.method !== 'GET') expect(headers['X-CSRF-Token']).toBe('fixture=token');
    if (init?.method === 'PUT') {
      const body = JSON.parse(init.body as string);
      expect(body.ns).toBe('app.ssu-lms-todo');
      stored = body.data;
      return response({ data: stored }, url, 201);
    }
    if (init?.method === 'DELETE') { const old = stored; stored = null; return response({ data: old }, url); }
    return stored ? response({ data: stored }, url) : response({ message: 'no data for scope' }, url, 400);
  });
  expect(await getProbe(id, user, controller.signal)).toBeNull();
  expect(await putProbe(id, record, user, controller.signal)).toEqual(record);
  expect(await getProbe(id, user, controller.signal)).toEqual(record);
  const updated = { ...record, value: 'updated' as const };
  expect(await putProbe(id, updated, user, controller.signal)).toEqual(updated);
  expect(await getProbe(id, user, controller.signal)).toEqual(updated);
  await deleteProbe(id, user, controller.signal);
  expect(await getProbe(id, user, controller.signal)).toBeNull();
  expect(vi.getTimerCount()).toBe(0);
});

it.each(['../source', '', 'https://example.com', `${id}/..`])('blocks invalid paths before any request: %s', async invalid => {
  await expect(putProbe(invalid, record, user, controller.signal)).rejects.toMatchObject({ code: 'INVALID_RESPONSE' });
  expect(fetchMock).not.toHaveBeenCalled();
});

it.each(['', '_csrf_token=%ZZ', 'other_csrf_token=value'])('blocks writes without a usable exact CSRF cookie: %s', async cookie => {
  vi.stubGlobal('document', { cookie });
  await expect(putProbe(id, record, user, controller.signal)).rejects.toMatchObject({ code: 'AUTH_REQUIRED' });
  expect(fetchMock).toHaveBeenCalledTimes(1);
});

it.each(['id', 'login_id'])('stops before mutation on account mismatch: %s', async field => {
  fetchMock.mockImplementation(async input => response({ id: 42, login_id: user.loginId, [field]: field === 'id' ? 43 : 'other' }, String(input)));
  await expect(deleteProbe(id, user, controller.signal)).rejects.toMatchObject({ code: 'ACCOUNT_CHANGED' });
  expect(fetchMock).toHaveBeenCalledTimes(1);
});

it.each([
  [400, { message: 'invalid namespace' }, 'REQUEST_FAILED'],
  [401, {}, 'AUTH_REQUIRED'], [403, {}, 'AUTH_REQUIRED'],
  [409, {}, 'STORAGE_CONFLICT'], [503, {}, 'REQUEST_FAILED'],
  [200, { data: null }, 'INVALID_RESPONSE'], [200, null, 'INVALID_RESPONSE'],
])('preserves failure instead of treating it as missing: %s', async (status, data, code) => {
  const original = fetchMock.getMockImplementation()!;
  fetchMock.mockImplementation((input, init) => String(input).endsWith('/profile') ? original(input, init) : Promise.resolve(response(data, String(input), status as number)));
  await expect(getProbe(id, user, controller.signal)).rejects.toMatchObject({ code });
});

it.each([
  [null, true],
  [{ anotherRecord: {} }, true],
  ['malformed parent', false],
  [{ [id]: {} }, false],
] as const)('checks the parent after Canvas rejects an exact archive scope', async (parent, missing) => {
  fetchMock
    .mockImplementationOnce(async (input) => response({ message: 'invalid scope for hash' }, String(input), 400))
    .mockImplementationOnce(async (input) => response({ data: parent }, String(input)));
  const result = requestPlannerArchiveRecord('archive_records', 'fixture-key', id, 'GET', controller.signal);
  if (missing) await expect(result).resolves.toBeNull();
  else await expect(result).rejects.toMatchObject({ code: 'REQUEST_FAILED' });
  const paths = fetchMock.mock.calls.map(([input]) => new URL(String(input)).pathname);
  expect(paths[0]).toMatch(new RegExp(`/archive_records/fixture-key/${id}$`));
  expect(paths[1]).toMatch(/\/archive_records\/fixture-key$/);
});

it.each(['timeout', 'abort', 'lost response'])('does not repeat an uncertain PUT: %s', async mode => {
  const original = fetchMock.getMockImplementation()!;
  fetchMock.mockImplementation((input, init) => String(input).endsWith('/profile') ? original(input, init) : mode === 'lost response'
    ? Promise.reject(new TypeError('fixture failure')) : new Promise((_resolve, reject) => init?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')))));
  const pending = expect(putProbe(id, record, user, controller.signal)).rejects.toMatchObject(mode === 'abort' ? { name: 'AbortError' } : { code: mode === 'timeout' ? 'REQUEST_TIMEOUT' : 'REQUEST_FAILED' });
  await vi.advanceTimersByTimeAsync(0);
  if (mode === 'abort') controller.abort();
  if (mode === 'timeout') await vi.advanceTimersByTimeAsync(15_000);
  await pending;
  expect(fetchMock.mock.calls.filter(([, init]) => init?.method === 'PUT')).toHaveLength(1);
  expect(vi.getTimerCount()).toBe(0);
});

it('rejects a response after account replacement', async () => {
  let profiles = 0;
  fetchMock.mockImplementation(async input => response(String(input).endsWith('/profile') ? { id: ++profiles === 1 ? 42 : 43, login_id: user.loginId } : { data: record }, String(input)));
  await expect(getProbe(id, user, controller.signal)).rejects.toMatchObject({ code: 'ACCOUNT_CHANGED' });
});

it.each(['<html>Login</html>', 'not json'])('rejects unusable response content: %s', async body => {
  const original = fetchMock.getMockImplementation()!;
  fetchMock.mockImplementation((input, init) => String(input).endsWith('/profile') ? original(input, init)
    : Promise.resolve(Object.defineProperty(new Response(body), 'url', { value: String(input) })));
  await expect(getProbe(id, user, controller.signal)).rejects.toMatchObject({ code: body.startsWith('<') ? 'AUTH_REQUIRED' : 'INVALID_RESPONSE' });
});

it('blocks invalid data and an already cancelled context before any request', async () => {
  await expect(putProbe(id, { ...record, schemaVersion: 2 } as unknown as ProbeRecord, user, controller.signal)).rejects.toMatchObject({ code: 'INVALID_RESPONSE' });
  controller.abort();
  await expect(getProbe(id, user, controller.signal)).rejects.toMatchObject({ name: 'AbortError' });
  expect(fetchMock).not.toHaveBeenCalled();
});

it('rejects a mismatching PUT response without retrying it', async () => {
  await expect(putProbe(id, { ...record, value: 'updated' }, user, controller.signal)).rejects.toMatchObject({ code: 'INVALID_RESPONSE' });
  expect(fetchMock.mock.calls.filter(([, init]) => init?.method === 'PUT')).toHaveLength(1);
});
