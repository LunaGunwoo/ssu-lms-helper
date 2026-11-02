// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest';
const runtime = vi.hoisted(() => ({ id: 'fixture-extension', sendMessage: vi.fn(), onMessage: { addListener: vi.fn(), removeListener: vi.fn() } }));
vi.mock('wxt/browser', () => ({ browser: { runtime } }));
import { startPersonalSession } from '../src/personal/session';
import type { PersonalRecord } from '../src/personal/model';
afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); });
it('ignores late lower revisions and schedules follow-up sync after local changes during a slow sync', async () => {
  vi.useFakeTimers();
  let finish!: (value: unknown) => void; let syncs = 0;
  const latest: PersonalRecord = { schemaVersion: 1, value: 'handled', mutationId: crypto.randomUUID(), updatedAt: new Date().toISOString(), snapshot: { key: 'assignment:1:2', courseId: '1', termId: '10', courseName: 'Fixture', title: 'Fixture', type: '과제', due: { kind: 'none' } } };
  runtime.sendMessage.mockReset().mockImplementation(async message => {
    if (message.type === 'PERSONAL_READ') return { ok: true, data: { status: 'saved', pending: 0, records: [], revision: 0 } };
    if (message.type === 'PERSONAL_SET') return { ok: true, data: { status: 'pending', pending: 1, records: [latest], revision: 2 } };
    if (++syncs === 1) return new Promise(resolve => { finish = resolve; });
    return { ok: true, data: { status: 'saved', pending: 0, records: [latest], revision: 3 } };
  });
  const publish = vi.fn(); const controller = new AbortController();
  const session = startPersonalSession({ id: '42', loginId: 'fixture' }, controller.signal, publish);
  await vi.advanceTimersByTimeAsync(0);
  await session.set(latest);
  expect(publish.mock.calls.at(-1)![0]).toMatchObject({ records: [latest], revision: 2 });
  const calls = publish.mock.calls.length;
  finish({ ok: true, data: { status: 'saved', pending: 0, records: [], revision: 1 } });
  await vi.advanceTimersByTimeAsync(0);
  expect(syncs).toBe(2);
  expect(publish.mock.calls.slice(calls).map(c => c[0].revision)).toEqual([3]);
  controller.abort();
});
it('syncs on entry, pauses periodic requests while hidden and removes timers/listeners on abort', async () => {
  vi.useFakeTimers();
  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
  runtime.sendMessage.mockReset().mockResolvedValue({ ok: true, data: { status: 'saved', pending: 0, records: [] } });
  const controller = new AbortController();
  startPersonalSession({ id: '42', loginId: 'fixture' }, controller.signal, vi.fn());
  await vi.advanceTimersByTimeAsync(0);
  expect(runtime.sendMessage.mock.calls.map(c => c[0].type)).toEqual(['PERSONAL_READ', 'PERSONAL_SYNC']);
  hidden.mockReturnValue(true);
  await vi.advanceTimersByTimeAsync(240_000);
  expect(runtime.sendMessage).toHaveBeenCalledTimes(2);
  hidden.mockReturnValue(false); document.dispatchEvent(new Event('visibilitychange'));
  await vi.advanceTimersByTimeAsync(0);
  expect(runtime.sendMessage).toHaveBeenCalledTimes(3);
  controller.abort(); expect(vi.getTimerCount()).toBe(0);
  expect(runtime.onMessage.removeListener).toHaveBeenCalledWith(runtime.onMessage.addListener.mock.calls.at(-1)![0]);
});
it('retries pending failures after five seconds and cancels the retry on account session termination', async () => {
  vi.useFakeTimers(); vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
  runtime.sendMessage.mockReset().mockResolvedValue({ ok: true, data: { status: 'failed', pending: 1, records: [] } });
  const controller = new AbortController();
  startPersonalSession({ id: '42', loginId: 'fixture' }, controller.signal, vi.fn());
  await vi.advanceTimersByTimeAsync(0);
  expect(runtime.sendMessage).toHaveBeenCalledTimes(2);
  await vi.advanceTimersByTimeAsync(4_999);
  expect(runtime.sendMessage).toHaveBeenCalledTimes(2);
  await vi.advanceTimersByTimeAsync(1);
  expect(runtime.sendMessage).toHaveBeenCalledTimes(3);
  controller.abort(); expect(vi.getTimerCount()).toBe(0);
});
it('rechecks a cached authentication failure after signing in again', async () => {
  vi.useFakeTimers();
  runtime.sendMessage.mockReset().mockResolvedValueOnce({ ok: true, data: { status: 'auth', pending: 1, records: [] } }).mockResolvedValue({ ok: true, data: { status: 'saved', pending: 0, records: [] } });
  const publish = vi.fn(); const controller = new AbortController();
  startPersonalSession({ id: '42', loginId: 'fixture' }, controller.signal, publish);
  await vi.advanceTimersByTimeAsync(0);
  expect(publish.mock.calls.map(c => c[0].status)).toEqual(['local', 'saved']);
  expect(runtime.sendMessage.mock.calls.map(c => c[0].type)).toEqual(['PERSONAL_READ', 'PERSONAL_SYNC']);
  controller.abort();
});
