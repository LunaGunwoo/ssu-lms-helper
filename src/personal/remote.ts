import { z } from 'zod';
import { requestSourceJson, LmsRequestError } from '../lms/client';
import { getCurrentUser, type CurrentUser } from '../lms/current-user';
import { personalRecordSchema, sourceKey, type PersonalRecord } from './model';

// Older clients strictly validate the entire state tree but ignore siblings of state.
const entrySchema = z.object({
  state: personalRecordSchema,
  quiz: z.object({ mutationId: z.uuid(), id: z.string().regex(/^[1-9]\d*$/).optional() }).optional(),
});
function quizEntry(record: PersonalRecord) {
  const { quizId, ...snapshot } = record.snapshot;
  return {
    state: { ...record, snapshot: { ...snapshot, type: '과제' } },
    quiz: { mutationId: record.mutationId, ...(quizId ? { id: quizId } : {}) },
  };
}
function unpack({ state, quiz }: z.infer<typeof entrySchema>): PersonalRecord {
  if (!quiz || quiz.mutationId !== state.mutationId || state.snapshot.type !== '과제') return state;
  return { ...state, snapshot: { ...state.snapshot, type: '퀴즈', ...(quiz.id ? { quizId: quiz.id } : {}) } };
}
export async function executePersonal(user: CurrentUser, record: PersonalRecord | null, signal: AbortSignal) {
  const check = async () => { const actual = await getCurrentUser(signal); if (actual.id !== user.id || actual.loginId !== user.loginId) throw new LmsRequestError('ACCOUNT_CHANGED'); };
  await check();
  const quiz = record?.snapshot.type === '퀴즈';
  const data = await requestSourceJson(record ? sourceKey(record.snapshot.key) : null, record ? 'PUT' : 'GET',
    signal, quiz ? quizEntry(record) : record ?? undefined, quiz);
  await check();
  if (data === null && !record) return [];
  const envelope = z.object({ data: z.unknown() }).parse(data);
  if (JSON.stringify(envelope.data).length > 5 * 1024 * 1024) throw new LmsRequestError('INVALID_RESPONSE');
  if (record) {
    const saved = quiz ? unpack(entrySchema.parse(envelope.data)) : personalRecordSchema.parse(envelope.data);
    if (JSON.stringify(saved) !== JSON.stringify(record)) throw new LmsRequestError('INVALID_RESPONSE');
    return [saved];
  }
  const tree = z.record(z.string(), entrySchema).parse(envelope.data);
  return Object.entries(tree).map(([key, entry]) => {
    if (sourceKey(entry.state.snapshot.key) !== key) throw new LmsRequestError('INVALID_RESPONSE');
    return unpack(entry);
  });
}
