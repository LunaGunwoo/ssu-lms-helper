import { afterEach, expect, it, vi } from 'vitest';
import { executePersonal } from '../src/personal/remote';
import { sourceKey, type PersonalRecord } from '../src/personal/model';
const user = { id: '42', loginId: 'fixture' };
const record: PersonalRecord = { schemaVersion: 1, value: 'handled', mutationId: crypto.randomUUID(), updatedAt: new Date().toISOString(), snapshot: { key: 'assignment:1:2', courseId: '1', termId: '10', courseName: 'Fixture', title: 'Fixture', type: '과제', due: { kind: 'none' } } };
const response = (data: unknown, url: string) => Object.defineProperty(new Response(JSON.stringify(data)), 'url', { value: url });
afterEach(() => { vi.unstubAllGlobals(); });
it.each([
  { quizId: '88', redo: {} },
  { quizId: '88', redo: { redoSubmittedAt: '2026-11-02T01:00:00.000Z' } },
  { quizId: null, redo: { redoSubmittedAt: null } },
])('round trips metadata beside a legacy assignment and ignores stale metadata %j', async ({ quizId, redo }) => {
  vi.stubGlobal('document', { cookie: '_csrf_token=fixture' });
  const checked: PersonalRecord = { ...record, snapshot: quizId ? { ...record.snapshot, type: '퀴즈', quizId } : record.snapshot, ...redo };
  const key = sourceKey(record.snapshot.key);
  let entry = { state: record, quiz: { mutationId: '', id: '' } };
  vi.stubGlobal('fetch', vi.fn(async (input, init) => {
    const url = String(input);
    if (url.endsWith('/profile')) return response({ id: 42, login_id: 'fixture' }, url);
    if (init.method === 'PUT') {
      expect(new URL(url).pathname).toBe('/api/v1/users/self/custom_data/ssu_lms_todo/v1/source/' + key);
      entry = JSON.parse(init.body).data;
      return response({ data: entry }, url);
    }
    return response({ data: { [key]: entry } }, url);
  }));
  const signal = new AbortController().signal;
  expect(await executePersonal(user, checked, signal)).toEqual([checked]);
  expect(fetch).toHaveBeenCalledTimes(3);
  expect(entry.state).toEqual(record);
  expect(await executePersonal(user, null, signal)).toEqual([checked]);
  expect(fetch).toHaveBeenCalledTimes(6);
  entry.state.mutationId = crypto.randomUUID();
  expect(await executePersonal(user, null, signal)).toEqual([entry.state]);
});
it('writes only the fixed personal field with CSRF and rechecks the account before and after', async () => {
  vi.stubGlobal('document', { cookie: '_csrf_token=fixture%3Dcsrf' });
  const fetch = vi.fn(async (input, init) => {
    const url = String(input);
    if (url.endsWith('/profile')) return response({ id: 42, login_id: 'fixture' }, url);
    expect(url).toBe(`https://canvas.ssu.ac.kr/api/v1/users/self/custom_data/ssu_lms_todo/v1/source/${sourceKey(record.snapshot.key)}/state?ns=app.ssu-lms-todo`);
    expect(init.headers['X-CSRF-Token']).toBe('fixture=csrf');
    expect(init.headers.Authorization).toBeUndefined();
    expect(init.method).toBe('PUT'); expect(init.redirect).toBe('error');
    expect(JSON.parse(init.body)).toEqual({ ns: 'app.ssu-lms-todo', data: record });
    return response({ data: record }, url);
  });
  vi.stubGlobal('fetch', fetch);
  expect(await executePersonal(user, record, new AbortController().signal)).toEqual([record]);
  expect(fetch).toHaveBeenCalledTimes(3);
});
it('blocks mutation on account change and rejects remote keys attached to different snapshots', async () => {
  const fetch = vi.fn(async input => response({ id: 43, login_id: 'other' }, String(input)));
  vi.stubGlobal('fetch', fetch);
  await expect(executePersonal(user, record, new AbortController().signal)).rejects.toMatchObject({ code: 'ACCOUNT_CHANGED' });
  expect(fetch).toHaveBeenCalledTimes(1);
  fetch.mockImplementation(async input => response(String(input).endsWith('/profile') ? { id: 42, login_id: 'fixture' } : { data: { wrong: { state: record } } }, String(input)));
  await expect(executePersonal(user, null, new AbortController().signal)).rejects.toMatchObject({ code: 'INVALID_RESPONSE' });
});
