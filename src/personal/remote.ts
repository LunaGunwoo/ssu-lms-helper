import { z } from 'zod';
import { requestSourceJson, LmsRequestError } from '../lms/client';
import { getCurrentUser, type CurrentUser } from '../lms/current-user';
import { personalRecordSchema, sourceKey, type PersonalRecord } from './model';
export async function executePersonal(user: CurrentUser, record: PersonalRecord | null, signal: AbortSignal) {
  const check = async () => { const actual = await getCurrentUser(signal); if (actual.id !== user.id || actual.loginId !== user.loginId) throw new LmsRequestError('ACCOUNT_CHANGED'); };
  await check();
  const data = await requestSourceJson(record ? sourceKey(record.snapshot.key) : null, record ? 'PUT' : 'GET', signal, record ?? undefined);
  await check();
  if (data === null && !record) return [];
  const envelope = z.object({ data: z.unknown() }).parse(data);
  if (JSON.stringify(envelope.data).length > 5 * 1024 * 1024) throw new LmsRequestError('INVALID_RESPONSE');
  if (record) {
    const saved = personalRecordSchema.parse(envelope.data);
    if (JSON.stringify(saved) !== JSON.stringify(record)) throw new LmsRequestError('INVALID_RESPONSE');
    return [saved];
  }
  const tree = z.record(z.string(), z.object({ state: personalRecordSchema })).parse(envelope.data);
  return Object.entries(tree).map(([key, entry]) => {
    if (sourceKey(entry.state.snapshot.key) !== key) throw new LmsRequestError('INVALID_RESPONSE');
    return entry.state;
  });
}
