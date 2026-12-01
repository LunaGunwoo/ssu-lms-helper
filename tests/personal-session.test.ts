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
it('waits for each remote acknowledgement without blocking other local edits or accepting an older read', async () => {
  vi.useFakeTimers();
  const records: PersonalRecord[] = [];
  let revision = 0; let finish!: (value: unknown) => void;
  runtime.sendMessage.mockReset().mockImplementation(async message => {
    if (message.type === 'PERSONAL_SET') {
      records.push(message.record);
      return { ok: true, data: { records: [...records], pending: records.length, status: 'pending', revision: ++revision,
        itemStates: records.map(record => ({ key: record.snapshot.key, mutationId: record.mutationId, status: 'saving' })) } };
    }
    if (message.type === 'PERSONAL_READ') return { ok: true, data: { records: [], pending: 0, status: 'saved', revision: 0, itemStates: [] } };
    return new Promise(resolve => { finish = resolve; });
  });
  const publish = vi.fn(); const controller = new AbortController();
  const session = startPersonalSession({ id: '42', loginId: 'fixture' }, controller.signal, publish);
  const make = (id: string): PersonalRecord => ({ schemaVersion: 1, value: 'handled', mutationId: crypto.randomUUID(), updatedAt: new Date().toISOString(), snapshot: { key: `assignment:1:${id}`, courseId: '1', termId: '10', courseName: 'Fixture', title: 'Fixture', type: '과제', due: { kind: 'none' } } });
  const first = make('2'), second = make('3'); const settled = vi.fn();
  const a = session.setAndWait(first).then(result => settled('first', result));
  const b = session.setAndWait(second).then(result => settled('second', result));
  await vi.advanceTimersByTimeAsync(0); expect(settled).not.toHaveBeenCalled();
  runtime.sendMessage.mockImplementationOnce(async () => ({ ok: true, data: { records, pending: 1, status: 'pending', revision: 10, itemStates: [{ key: second.snapshot.key, mutationId: second.mutationId, status: 'saving' }] } }));
  const listener = runtime.onMessage.addListener.mock.calls.at(-1)![0];
  listener({ type: 'PERSONAL_CHANGED', user: { id: '42', loginId: 'fixture' } }, { id: runtime.id }, vi.fn());
  await vi.advanceTimersByTimeAsync(0); await a;
  expect(settled).toHaveBeenCalledExactlyOnceWith('first', { status: 'saved' });
  runtime.sendMessage.mockImplementationOnce(async () => ({ ok: true, data: { records, pending: 1, status: 'failed', revision: 11, itemStates: [{ key: second.snapshot.key, mutationId: second.mutationId, status: 'failed' }] } }));
  listener({ type: 'PERSONAL_CHANGED', user: { id: '42', loginId: 'fixture' } }, { id: runtime.id }, vi.fn());
  await vi.advanceTimersByTimeAsync(0); await b;
  expect(settled).toHaveBeenLastCalledWith('second', expect.objectContaining({ status: 'local' }));
  controller.abort(); finish({ ok: true, data: { records: [], pending: 0, status: 'saved', revision: 1 } });
  await vi.advanceTimersByTimeAsync(0);
});
it('settles a locally accepted mutation superseded by a newer tab update before its SET reply arrives', async () => {
  vi.useFakeTimers();
  let finishSet!: (value: unknown) => void; let finishSync!: (value: unknown) => void;
  const record: PersonalRecord = { schemaVersion: 1, value: 'handled', mutationId: crypto.randomUUID(), updatedAt: new Date().toISOString(), snapshot: { key: 'assignment:1:2', courseId: '1', termId: '10', courseName: 'Fixture', title: 'Fixture', type: '과제', due: { kind: 'none' } } };
  const newer = { ...record, mutationId: crypto.randomUUID(), value: 'none' as const };
  runtime.sendMessage.mockReset().mockImplementation(async message => {
    if (message.type === 'PERSONAL_SET') return new Promise(resolve => { finishSet = resolve; });
    if (message.type === 'PERSONAL_SYNC') return new Promise(resolve => { finishSync = resolve; });
    return { ok: true, data: { records: [], pending: 0, status: 'saved', revision: 0, itemStates: [] } };
  });
  const controller = new AbortController(); const publish = vi.fn(); const session = startPersonalSession({ id: '42', loginId: 'fixture' }, controller.signal, publish);
  await vi.advanceTimersByTimeAsync(0); const saving = session.setAndWait(record);
  runtime.sendMessage.mockImplementationOnce(async () => ({ ok: true, data: { records: [newer], pending: 0, status: 'saved', revision: 3, itemStates: [] } }));
  runtime.onMessage.addListener.mock.calls.at(-1)![0]({ type: 'PERSONAL_CHANGED', user: { id: '42', loginId: 'fixture' } }, { id: runtime.id }, vi.fn());
  await vi.advanceTimersByTimeAsync(0);
  finishSet({ ok: true, data: { records: [record], pending: 1, status: 'pending', revision: 2, itemStates: [{ key: record.snapshot.key, mutationId: record.mutationId, status: 'saving' }] } });
  expect(await saving).toEqual({ status: 'saved' });
  expect(publish).toHaveBeenLastCalledWith(expect.objectContaining({ records: [newer], revision: 3 }));
  controller.abort(); finishSync({ ok: true, data: { records: [], pending: 0, status: 'saved', revision: 1 } }); await vi.advanceTimersByTimeAsync(0);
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
