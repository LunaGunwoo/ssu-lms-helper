import { IDBFactory, IDBKeyRange } from 'fake-indexeddb';
import { beforeEach, expect, it, vi } from 'vitest';
import { PersonalWorker } from '../src/personal/worker';
import { openPersonalDb, PersonalRepository } from '../src/personal/repository';
import { personalRecordSchema, accountKey, type PersonalRecord } from '../src/personal/model';
import { personalRows } from '../src/ui/model';
const user = { id: '42', loginId: 'fixture' };
const snapshot = { key: 'assignment:1:2', courseId: '1', termId: '10', courseName: 'Fixture course', title: 'Fixture task', type: '과제' as const, due: { kind: 'none' as const } };
const record = (value: 'none' | 'handled' = 'handled'): PersonalRecord => ({ schemaVersion: 1, value, mutationId: crypto.randomUUID(), updatedAt: new Date().toISOString(), snapshot });
beforeEach(() => { vi.stubGlobal('indexedDB', new IDBFactory()); vi.stubGlobal('IDBKeyRange',IDBKeyRange); });
function deferred<T>() { let resolve!: (value: T) => void; const promise = new Promise<T>(done => { resolve = done; }); return { promise, resolve }; }
async function promptly<T>(promise: Promise<T>) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try { return await Promise.race([promise, new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('Local operation waited for network')), 1_000); })]); }
  finally { clearTimeout(timer); }
}
it('accepts local writes and reads while GET is held and serializes only remote syncs', async () => {
  const worker = new PersonalWorker(); const gate = deferred<PersonalRecord[]>(), entered = deferred<void>();
  let active = 0, maxActive = 0, first = true;
  const remote = async (_user: unknown, r: PersonalRecord | null) => {
    active++; maxActive = Math.max(maxActive, active);
    try { if (!r && first) { first = false; entered.resolve(); return await gate.promise; } return r ? [r] : []; }
    finally { active--; }
  };
  await worker.handle({ type: 'PERSONAL_SET', user, record: record() }, remote);
  const syncing = worker.handle({ type: 'PERSONAL_SYNC', user }, remote);
  await entered.promise;
  const queuedSync = worker.handle({ type: 'PERSONAL_SYNC', user }, remote);
  const latest = record('none');
  try {
    const second = await promptly(worker.handle({ type: 'PERSONAL_SET', user, record: latest }, remote));
    const third = await promptly(worker.handle({ type: 'PERSONAL_SET', user, record: { ...record(), snapshot: { ...snapshot, key: 'assignment:1:3' } } }, remote));
    const read = await promptly(worker.handle({ type: 'PERSONAL_READ', user }, remote));
    expect(read.records).toHaveLength(2);
    expect(read.records.find(r => r.snapshot.key === snapshot.key)).toEqual(latest);
    expect(second.revision).toBeGreaterThan(0); expect(third.revision).toBeGreaterThan(second.revision!);
    expect(read.revision).toBe(third.revision);
  } finally { gate.resolve([]); }
  await syncing; await queuedSync;
  expect(maxActive).toBe(1);
});
it('does not resurrect superseded sending work when an old PUT fails', async () => {
  const worker = new PersonalWorker(); const entered = deferred<void>(), gate = deferred<void>();
  let first = true;
  const remote = async (_user: unknown, r: PersonalRecord | null) => {
    if (!r) return [];
    if (first) { first = false; entered.resolve(); await gate.promise; throw new Error('REQUEST_TIMEOUT'); }
    return [r];
  };
  const old = record(); await worker.handle({ type: 'PERSONAL_SET', user, record: old }, remote);
  const syncing = worker.handle({ type: 'PERSONAL_SYNC', user }, remote); await entered.promise;
  const latest = record('none');
  try { await promptly(worker.handle({ type: 'PERSONAL_SET', user, record: latest }, remote)); }
  finally { gate.resolve(); }
  await syncing;
  const repo = new PersonalRepository(await openPersonalDb()); const account = await accountKey(user.id);
  expect((await repo.jobs(account)).map(j => j.record)).toEqual([latest]);
  expect((await repo.view(account)).records).toEqual([latest]);
  expect(await worker.handle({ type: 'PERSONAL_SYNC', user }, remote)).toMatchObject({ status: 'saved', pending: 0, records: [latest] });
});
it('does not merge an old successful PUT over a newer local restore or acknowledge the newer job', async () => {
  const worker = new PersonalWorker(); const entered = deferred<void>(), gate = deferred<void>();
  let server: PersonalRecord[] = []; let held = false;
  const remote = async (_user: unknown, r: PersonalRecord | null) => {
    if (!r) return server;
    if (!held) { held = true; entered.resolve(); await gate.promise; }
    server = [r]; return server;
  };
  await worker.handle({ type: 'PERSONAL_SET', user, record: record() }, remote);
  const syncing = worker.handle({ type: 'PERSONAL_SYNC', user }, remote); await entered.promise;
  const latest = record('none');
  try { await promptly(worker.handle({ type: 'PERSONAL_SET', user, record: latest }, remote)); }
  finally { gate.resolve(); }
  expect(await syncing).toMatchObject({ pending: 0, records: [latest] });
  expect(await worker.handle({ type: 'PERSONAL_SYNC', user }, remote)).toMatchObject({ status: 'saved', pending: 0, records: [latest] });
  expect(server).toEqual([latest]);
});
it('durably saves before remote I/O, resumes after worker restart, and isolates accounts', async () => {
  const worker = new PersonalWorker(); const remote = vi.fn(async () => [] as PersonalRecord[]);
  const r = record();
  expect(await worker.handle({ type: 'PERSONAL_SET', user, record: r }, remote)).toMatchObject({ pending: 1, records: [r] });
  expect(remote).not.toHaveBeenCalled();
  const restarted = new PersonalWorker();
  expect(await restarted.handle({ type: 'PERSONAL_READ', user: { id: '43', loginId: 'other' } }, remote)).toMatchObject({ records: [], pending: 0, revision: 0 });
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
it('publishes a per-item acknowledgement while another source write is still waiting', async () => {
  const worker = new PersonalWorker(); const entered = deferred<void>(), gate = deferred<void>();
  const first = record(), second = { ...record(), snapshot: { ...snapshot, key: 'assignment:1:3' } };
  const changed = vi.fn();
  const remote = async (_user: unknown, row: PersonalRecord | null) => {
    if (row?.mutationId === second.mutationId) { entered.resolve(); await gate.promise; }
    return row ? [row] : [];
  };
  await worker.handle({ type: 'PERSONAL_SET', user, record: first }, remote);
  await worker.handle({ type: 'PERSONAL_SET', user, record: second }, remote);
  const syncing = worker.handle({ type: 'PERSONAL_SYNC', user }, remote, changed);
  await entered.promise;
  const progress = await worker.handle({ type: 'PERSONAL_READ', user }, remote);
  expect(progress.itemStates).toEqual([{ key: second.snapshot.key, mutationId: second.mutationId, status: 'saving' }]);
  expect(changed).toHaveBeenCalledTimes(2);
  gate.resolve(); await syncing;
  expect((await worker.handle({ type: 'PERSONAL_READ', user }, remote)).itemStates).toEqual([]);
});
it('never adds missing assignments from stored checks', () => {
  const r = record();
  const state = { busy: false, message: '', assignments: { status: 'confirmed' as const, rows: [] }, videos: { status: 'confirmed' as const, rows: [] }, termIds: ['10'], personal: { records: [r], pending: 0, status: 'saved' as const } };
  expect(personalRows(state)).toEqual({ todo: [], handled: [] });
  expect(personalRows({ ...state, personal: { ...state.personal, records: [{ ...r, value: 'none' }] } })).toEqual({ todo: [], handled: [] });
  expect(personalRows({ ...state, termIds: ['20'] }).handled).toEqual([]);
  expect(personalRecordSchema.safeParse({ ...r, snapshot: { ...snapshot, key: 'assignment:9:2' } }).success).toBe(false);
});

it('keeps checks through incomplete reads and only displays matching current rows', () => {
  const records = [
    record(),
    { ...record(), snapshot: { ...snapshot, key: 'assignment:1:3', type: '퀴즈' as const, quizId: '4' } },
    { ...record(), snapshot: { ...snapshot, key: 'video:["1","2","3","4",null]', type: '동영상' as const } },
    { ...record(), snapshot: { ...snapshot, key: 'assignment:5:6', courseId: '5' } },
  ];
  const section = { status: 'confirmed' as const, rows: [] };
  const state = { busy: false, message: '', assignments: section, videos: section, termIds: ['10'],
    personal: { records, pending: 0, status: 'saved' as const } };
  for (const status of ['loading', 'failed', 'confirmed'] as const) {
    const empty = { ...section, status };
    expect(personalRows({ ...state, assignments: empty, videos: empty })).toEqual({ todo: [], handled: [] });
  }
  const current = { ...snapshot, title: 'Updated', href: '', note: '' };
  expect(personalRows({ ...state, assignments: { status: 'partial', rows: [current] } }))
    .toEqual({ todo: [], handled: [current] });
  expect(records).toHaveLength(4);
});

it('merges three simultaneous empty sync requests into one remote read', async()=>{
  const worker=new PersonalWorker(), entered=deferred<void>(), gate=deferred<PersonalRecord[]>();
  const remote=vi.fn(async()=>{entered.resolve();return gate.promise;});
  const first=worker.handle({type:'PERSONAL_SYNC',user},remote);
  await entered.promise;
  const second=worker.handle({type:'PERSONAL_SYNC',user},remote);
  const third=worker.handle({type:'PERSONAL_SYNC',user},remote);
  await new Promise(resolve=>setTimeout(resolve,10));gate.resolve([]);
  await Promise.all([first,second,third]);expect(remote).toHaveBeenCalledOnce();
});
it('does not share a failed old login context with a new login context',async()=>{
  const worker=new PersonalWorker(), entered=deferred<void>(), gate=deferred<void>();
  const old=worker.handle({type:'PERSONAL_SYNC',user},async()=>{entered.resolve();await gate.promise;throw new Error('ACCOUNT_CHANGED');});
  await entered.promise;
  const remote=vi.fn(async()=>[]);
  const fresh=worker.handle({type:'PERSONAL_SYNC',user:{...user,loginId:'other'}},remote);
  gate.resolve();expect((await old).status).toBe('auth');expect((await fresh).status).toBe('saved');expect(remote).toHaveBeenCalledOnce();
});

it('keeps write retry waiting editable and distinguishes subsequent read failures',async()=>{
 const worker=new PersonalWorker(), item=record();
 await worker.handle({type:'PERSONAL_SET',user,record:item},async()=>[]);
 const failed=await worker.handle({type:'PERSONAL_SYNC',user},async(_u,r)=>{if(r)throw new Error('offline');return [];});
 expect(failed.failureKind).toBe('write');expect(failed.retryAt).toBeGreaterThan(Date.now());
 const readFail=await worker.handle({type:'PERSONAL_SYNC',user},async()=>{throw new Error('offline');});expect(readFail.failureKind).toBe('read');
 const remote=vi.fn(async()=>[]);const waiting=await worker.handle({type:'PERSONAL_SYNC',user},remote);
 expect(remote).toHaveBeenCalledOnce();expect(waiting.itemStates?.[0]?.status).toBe('failed');
});
