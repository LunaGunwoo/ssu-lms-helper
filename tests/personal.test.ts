import { IDBFactory } from 'fake-indexeddb';
import { beforeEach, expect, it, vi } from 'vitest';
import { PersonalWorker } from '../src/personal/worker';
import { openPersonalDb, PersonalRepository } from '../src/personal/repository';
import { personalRecordSchema, accountKey, type PersonalRecord } from '../src/personal/model';
import { personalRows } from '../src/ui/model';
const user = { id: '42', loginId: 'fixture' };
const snapshot = { key: 'assignment:1:2', courseId: '1', termId: '10', courseName: 'Fixture course', title: 'Fixture task', type: '과제' as const, due: { kind: 'none' as const } };
const record = (value: 'none' | 'handled' = 'handled'): PersonalRecord => ({ schemaVersion: 1, value, mutationId: crypto.randomUUID(), updatedAt: new Date().toISOString(), snapshot });
beforeEach(() => { vi.stubGlobal('indexedDB', new IDBFactory()); });
it('durably saves before remote I/O, resumes after worker restart, and isolates accounts', async () => {
  const worker = new PersonalWorker(); const remote = vi.fn(async () => [] as PersonalRecord[]);
  const r = record();
  expect(await worker.handle({ type: 'PERSONAL_SET', user, record: r }, remote)).toMatchObject({ pending: 1, records: [r] });
  expect(remote).not.toHaveBeenCalled();
  const restarted = new PersonalWorker();
  expect(await restarted.handle({ type: 'PERSONAL_READ', user: { id: '43', loginId: 'other' } }, remote)).toMatchObject({ records: [], pending: 0 });
  expect(await restarted.handle({ type: 'PERSONAL_SYNC', user }, remote)).toMatchObject({ status: 'saved', pending: 0, records: [r] });
  expect(remote).toHaveBeenCalledTimes(2);
});
it('reconciles a lost PUT response without resending and does not overwrite an external change', async () => {
  let server: PersonalRecord[] = []; let writes = 0;
  const remote = async (_user: unknown, r: PersonalRecord | null) => { if (!r) return server; writes++; server = [r]; throw new Error('REQUEST_TIMEOUT'); };
  const worker = new PersonalWorker(); const r = record();
  await worker.handle({ type: 'PERSONAL_SET', user, record: r }, remote);
  expect(await worker.handle({ type: 'PERSONAL_SYNC', user }, remote)).toMatchObject({ status: 'failed', pending: 1 });
  expect(await new PersonalWorker().handle({ type: 'PERSONAL_SYNC', user }, remote)).toMatchObject({ status: 'saved', pending: 0 });
  expect(writes).toBe(1);
  const restore = record('none');
  await worker.handle({ type: 'PERSONAL_SET', user, record: restore }, remote);
  await worker.handle({ type: 'PERSONAL_SYNC', user }, remote);
  server = [record()];
  expect(await worker.handle({ type: 'PERSONAL_SYNC', user }, remote)).toMatchObject({ status: 'uncertain', pending: 1, records: [restore] });
  expect(writes).toBe(2);
});
it('deduplicates requests and keeps the latest explicit intent for an item', async () => {
  const repo = new PersonalRepository(await openPersonalDb()); const a = await accountKey(user.id);
  const first = record(), last = record('none');
  await repo.set(a, first); await repo.set(a, last); await repo.set(a, first);
  expect((await repo.view(a)).records).toEqual([last]);
  expect((await repo.jobs(a)).map(j => j.record)).toEqual([last]);
});
it('never starts remote writes when local storage fails', async () => {
  const remote = vi.fn(); const worker = new PersonalWorker(async () => { throw new Error('LOCAL_STORAGE_FAILED'); });
  await expect(worker.handle({ type: 'PERSONAL_SET', user, record: record() }, remote)).rejects.toThrow('LOCAL_STORAGE_FAILED');
  expect(remote).not.toHaveBeenCalled();
});
it('preserves handled snapshots missing from the source and never resurrects them on restore', () => {
  const r = record();
  const state = { busy: false, message: '', assignments: { status: 'confirmed' as const, rows: [] }, videos: { status: 'confirmed' as const, rows: [] }, termIds: ['10'], personal: { records: [r], pending: 0, status: 'saved' as const } };
  expect(personalRows(state).handled[0]).toMatchObject({ title: snapshot.title, note: expect.stringContaining('마지막 확인') });
  expect(personalRows({ ...state, personal: { ...state.personal, records: [{ ...r, value: 'none' }] } })).toEqual({ todo: [], handled: [] });
  expect(personalRows({ ...state, termIds: ['20'] }).handled).toEqual([]);
  expect(personalRecordSchema.safeParse({ ...r, snapshot: { ...snapshot, key: 'assignment:9:2' } }).success).toBe(false);
});
