import { z } from 'zod';
import { accountKey, personalMessageSchema, personalRecordSchema, type PersonalRecord } from './model';
import { PersonalRepository, openPersonalDb } from './repository';
type User = { id: string; loginId: string };
type Remote = (user: User, record: PersonalRecord | null) => Promise<PersonalRecord[]>;
export class PersonalWorker {
  private queues = new Map<string, Promise<unknown>>();
  private repo: Promise<PersonalRepository> | undefined;
  constructor(private open = () => openPersonalDb().then(db => new PersonalRepository(db))) {}
  async handle(input: unknown, remote: Remote) {
    const message = personalMessageSchema.parse(input);
    const account = await accountKey(message.user.id);
    const previous = this.queues.get(account) ?? Promise.resolve();
    const task = previous.catch(() => {}).then(async () => {
      const repo = await (this.repo ??= this.open().catch(error => { this.repo = undefined; throw error; }));
      if (message.type === 'PERSONAL_SET') await repo.set(account, message.record);
      if (message.type === 'PERSONAL_SYNC') {
        try {
          let records = z.array(personalRecordSchema).parse(await remote(message.user, null));
          for (const job of await repo.jobs(account)) {
            const saved = records.find(x => x.snapshot.key === job.key);
            if (saved?.mutationId === job.record.mutationId) { await repo.acknowledge(job); continue; }
            if (job.stage !== 'pending' && saved) { await repo.stage(job, 'uncertain'); await repo.status(account, 'uncertain'); return repo.view(account); }
            await repo.stage(job, 'sending');
            try { await remote(message.user, job.record); }
            catch (error) { await repo.stage(job, 'uncertain'); throw error; }
            await repo.acknowledge(job);
            records = records.filter(x => x.snapshot.key !== job.key).concat(job.record);
          }
          await repo.merge(account, records);
        } catch (error) {
          const code = error instanceof Error ? error.message : '';
          await repo.status(account, code === 'AUTH_REQUIRED' || code === 'ACCOUNT_CHANGED' ? 'auth' : 'failed');
        }
      }
      return repo.view(account);
    });
    this.queues.set(account, task);
    void task.finally(() => { if (this.queues.get(account) === task) this.queues.delete(account); }).catch(() => {});
    return task;
  }
}
