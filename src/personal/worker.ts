import { z } from 'zod';
import { accountKey, personalMessageSchema, personalRecordSchema, type PersonalRecord } from './model';
import { PersonalRepository, openPersonalDb } from './repository';
type User = { id: string; loginId: string };
type Remote = (user: User, record: PersonalRecord | null) => Promise<PersonalRecord[]>;
export class PersonalWorker {
  private localQueues = new Map<string, Promise<unknown>>();
  private networkQueues = new Map<string, Promise<unknown>>();
  private repo: Promise<PersonalRepository> | undefined;
  constructor(private open = () => openPersonalDb().then(db => new PersonalRepository(db))) {}
  private serial<T>(queues: Map<string, Promise<unknown>>, account: string, run: () => Promise<T>): Promise<T> {
    const task = (queues.get(account) ?? Promise.resolve()).catch(() => {}).then(run);
    queues.set(account, task);
    void task.finally(() => { if (queues.get(account) === task) queues.delete(account); }).catch(() => {});
    return task;
  }
  async handle(input: unknown, remote: Remote, changed: () => void = () => {}) {
    const message = personalMessageSchema.parse(input);
    const account = await accountKey(message.user.id);
    const repo = await (this.repo ??= this.open().catch(error => { this.repo = undefined; throw error; }));
    const local = <T>(run: () => Promise<T>) => this.serial(this.localQueues, account, run);
    if (message.type === 'PERSONAL_SET') return local(async () => { await repo.set(account, message.record); return repo.view(account); });
    if (message.type === 'PERSONAL_READ') return local(() => repo.view(account));
    // Only remote synchronization holds the network queue. Local edits never wait for HTTP.
    return this.serial(this.networkQueues, account, async () => {
      try {
        if ((await local(() => repo.jobs(account))).length) { await local(() => repo.status(account, 'pending')); changed(); }
        let records = z.array(personalRecordSchema).parse(await remote(message.user, null));
        for (const job of await local(() => repo.jobs(account))) {
          const saved = records.find(x => x.snapshot.key === job.key);
          const action = await local(async () => {
            if (!(await repo.jobs(account)).some(x => x.record.mutationId === job.record.mutationId)) return 'skip';
            if (saved?.mutationId === job.record.mutationId) { await repo.acknowledge(job); return 'skip'; }
            if (job.stage !== 'pending' && saved) { await repo.stage(job, 'uncertain'); await repo.status(account, 'uncertain'); return 'stop'; }
            await repo.stage(job, 'sending'); return 'send';
          });
          if (action === 'stop') { changed(); return local(() => repo.view(account)); }
          if (action === 'skip') { changed(); continue; }
          try { await remote(message.user, job.record); }
          catch (error) { await local(() => repo.stage(job, 'uncertain')); throw error; }
          await local(() => repo.acknowledge(job));
          changed();
          records = records.filter(x => x.snapshot.key !== job.key).concat(job.record);
        }
        await local(() => repo.merge(account, records));
      } catch (error) {
        const code = error instanceof Error ? error.message : '';
        await local(() => repo.status(account, code === 'AUTH_REQUIRED' || code === 'ACCOUNT_CHANGED' ? 'auth' : 'failed'));
      }
      return local(() => repo.view(account));
    });
  }
}
