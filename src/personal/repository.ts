import type { PersonalRecord, PersonalView } from './model';

type Entity = { account: string; key: string; record: PersonalRecord };
export type Job = Entity & { stage: 'pending' | 'sending' | 'uncertain'; sequence: number; retryAt?: number; attempt?: number };
export function openPersonalDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('ssu-lms-todo', 1);
    request.onupgradeneeded = () => {
      for (const name of ['accounts', 'personalEntities', 'outbox', 'syncMeta']) request.result.createObjectStore(name);
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(new Error('LOCAL_STORAGE_FAILED'));
    request.onblocked = () => reject(new Error('LOCAL_STORAGE_BLOCKED'));
  });
}
const result = <T>(request: IDBRequest<T>) => new Promise<T>((resolve, reject) => { request.onsuccess = () => resolve(request.result); request.onerror = () => reject(new Error('LOCAL_STORAGE_FAILED')); });
export class PersonalRepository {
  constructor(private db: IDBDatabase) {}
  private async write(account: string, stores: string[], run: (tx: IDBTransaction) => void) {
    await new Promise<void>((resolve, reject) => {
      const tx = this.db.transaction([...new Set([...stores, 'accounts'])], 'readwrite');
      tx.oncomplete = () => resolve(); tx.onerror = tx.onabort = () => reject(new Error('LOCAL_STORAGE_FAILED'));
      try {
        const revision = tx.objectStore('accounts').get(account);
        revision.onsuccess = () => tx.objectStore('accounts').put({ ...revision.result, revision: (revision.result?.revision ?? 0) + 1 }, account);
        run(tx);
      } catch { tx.abort(); }
    });
  }
  async jobs(account: string) {
    return (await result(this.db.transaction('outbox').objectStore('outbox').getAll(IDBKeyRange.bound([account], [account, []], false, true))) as Job[]).filter(x => x.account === account).sort((a, b) => a.sequence - b.sequence);
  }
  async view(account: string): Promise<PersonalView> {
    const tx = this.db.transaction(['personalEntities', 'outbox', 'syncMeta', 'accounts']);
    const [entities, jobs, meta, accountInfo] = await Promise.all([
      result(tx.objectStore('personalEntities').getAll(IDBKeyRange.bound([account], [account, []], false, true))) as Promise<Entity[]>,
      result(tx.objectStore('outbox').getAll(IDBKeyRange.bound([account], [account, []], false, true))) as Promise<Job[]>,
      result(tx.objectStore('syncMeta').get(account)) as Promise<{ status: PersonalView['status']; checkedAt?: number;failureKind?: 'read'|'write' } | undefined>,
      result(tx.objectStore('accounts').get(account)) as Promise<{ revision?: number } | undefined>,
    ]);
    const pendingJobs = jobs.filter(x => x.account === account);
    const pending = pendingJobs.length;
    const status = pending ? meta?.status === 'auth' || meta?.status === 'failed' || meta?.status === 'uncertain' ? meta.status : 'pending' : meta?.status ?? 'local';
    const retryAt = Math.min(...pendingJobs.map(job=>job.retryAt ?? Infinity).filter(at=>at>Date.now()));
    return { ...(meta?.failureKind ? {failureKind:meta.failureKind} : {}), ...(Number.isFinite(retryAt) ? {retryAt} : {}), revision: accountInfo?.revision ?? 0, records: entities.filter(x => x.account === account).map(x => x.record), pending, status,
      itemStates: pendingJobs.map(job => ({ key: job.key, mutationId: job.record.mutationId, status: job.retryAt && job.retryAt > Date.now() ? 'failed' : status === 'uncertain' ? 'uncertain' : status === 'failed' || status === 'auth' ? 'failed' : 'saving' })),
      ...(meta?.checkedAt === undefined ? {} : { checkedAt: meta.checkedAt }) };
  }
  async set(account: string, record: PersonalRecord) {
    const key = record.snapshot.key;
    await this.write(account, ['personalEntities', 'outbox', 'accounts', 'syncMeta'], tx => {
      const previous = tx.objectStore('accounts').get([account, record.mutationId]);
      previous.onsuccess = () => {
        if (previous.result) return;
        const counter = tx.objectStore('accounts').get(account);
        counter.onsuccess = () => {
          const sequence = (counter.result?.sequence ?? 0) + 1;
          const jobs = tx.objectStore('outbox').getAll(IDBKeyRange.bound([account], [account, []], false, true));
          jobs.onsuccess = () => {
            for (const job of jobs.result as Job[]) if (job.account === account && job.key === key) tx.objectStore('outbox').delete([account, job.record.mutationId]);
            tx.objectStore('accounts').put(true, [account, record.mutationId]);
            tx.objectStore('accounts').put({ ...counter.result, sequence, checkedAt: Date.now() }, account);
            tx.objectStore('personalEntities').put({ account, key, record }, [account, key]);
            tx.objectStore('outbox').put({ account, key, record, stage: 'pending', sequence }, [account, record.mutationId]);
            tx.objectStore('syncMeta').put({ status: 'pending' }, account);
          };
        };
      };
    });
  }
  async stage(job: Job, stage: Job['stage'], retryAt?: number) {
    await this.write(job.account, ['outbox'], tx => {
      const request = tx.objectStore('outbox').get([job.account, job.record.mutationId]);
      request.onsuccess = () => { if (request.result) tx.objectStore('outbox').put({ ...request.result, stage, ...(retryAt === undefined ? {} : {retryAt,attempt:(request.result.attempt ?? 0)+1}) }, [job.account, job.record.mutationId]); };
    });
  }
  async acknowledge(job: Job) {
    await this.write(job.account, ['outbox'], tx => tx.objectStore('outbox').delete([job.account, job.record.mutationId]));
  }
  async merge(account: string, records: PersonalRecord[]) {
    const pending = new Set((await this.jobs(account)).map(x => x.key));
    await this.write(account, ['personalEntities', 'syncMeta'], tx => {
      for (const record of records) if (!pending.has(record.snapshot.key)) tx.objectStore('personalEntities').put({ account, key: record.snapshot.key, record }, [account, record.snapshot.key]);
      tx.objectStore('syncMeta').put({ status: 'saved', checkedAt: Date.now() }, account);
    });
  }
  async status(account: string, status: PersonalView['status'], failureKind?: 'read'|'write') {
    await this.write(account, ['syncMeta'], tx => tx.objectStore('syncMeta').put({ status, ...(failureKind ? {failureKind} : {}) }, account));
  }
}
