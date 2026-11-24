import { z } from 'zod';
import { accountKey, personalMessageSchema, personalRecordSchema, type PersonalRecord, type PersonalView } from './model';
import { PersonalRepository, openPersonalDb } from './repository';
type User = { id: string; loginId: string };
type Remote = (user: User, record: PersonalRecord | null) => Promise<PersonalRecord[]>;
export class PersonalWorker {
  private localQueues = new Map<string, Promise<unknown>>();
  private networkQueues = new Map<string, Promise<unknown>>();
  private inFlight = new Map<string, Promise<PersonalView>>();
  private intents = new Map<string, number>();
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
    if (message.type === 'PERSONAL_SET') return local(async () => { await repo.set(account, message.record); this.intents.set(account,(this.intents.get(account) ?? 0)+1); return repo.view(account); });
    if (message.type === 'PERSONAL_READ') return local(() => repo.view(account));
    // Only remote synchronization holds the network queue. Local edits never wait for HTTP.
    const context = JSON.stringify([account,message.user.loginId]);
    const existing = this.inFlight.get(context);
    if (existing) return existing;
    const work = async (): Promise<PersonalView> => {
    const intent = this.intents.get(account) ?? 0;
    const result = await this.serial(this.networkQueues, account, async () => {
      let failureKind: 'read' | 'write' = 'read';
      try {
        if ((await local(() => repo.jobs(account))).length) { await local(() => repo.status(account, 'pending')); changed(); }
        let records = z.array(personalRecordSchema).parse(await remote(message.user, null));
        failureKind = 'write';
        for (const job of await local(() => repo.jobs(account))) {
          const saved = records.find(x => x.snapshot.key === job.key);
          const action = await local(async () => {
            if (!(await repo.jobs(account)).some(x => x.record.mutationId === job.record.mutationId)) return 'skip';
            if (saved?.mutationId === job.record.mutationId) { await repo.acknowledge(job); return 'skip'; }
            if (job.stage !== 'pending' && saved) { await repo.stage(job, 'uncertain'); await repo.status(account, 'uncertain'); return 'stop'; }
            if (job.retryAt && job.retryAt > Date.now()) return 'skip';
            await repo.stage(job, 'sending'); return 'send';
          });
          if (action === 'stop') { changed(); return local(() => repo.view(account)); }
          if (action === 'skip') { changed(); continue; }
          try { await remote(message.user, job.record); }
          catch (error) { await local(() => repo.stage(job, 'uncertain', Date.now()+[5000,30000,120000,600000][Math.min(job.attempt ?? 0,3)]!)); throw error; }
          await local(() => repo.acknowledge(job));
          changed();
          records = records.filter(x => x.snapshot.key !== job.key).concat(job.record);
        }
        await local(() => repo.merge(account, records));
        changed();
      } catch (error) {
        const code = error instanceof Error ? error.message : '';
        await local(() => repo.status(account, code === 'AUTH_REQUIRED' || code === 'ACCOUNT_CHANGED' ? 'auth' : 'failed', failureKind));
        changed();
      }
      return local(() => repo.view(account));
    });
    if ((this.intents.get(account) ?? 0) !== intent && !['failed','auth','uncertain'].includes(result.status) && (await local(()=>repo.jobs(account))).length) return work();
    return result;
    };
    const task = work(); this.inFlight.set(context,task);
    try { return await task; } finally {if(this.inFlight.get(context) === task) this.inFlight.delete(context);}
  }
}
