import { z } from 'zod';
import { requestSourceJson, LmsRequestError } from '../lms/client';
import { getCurrentUser, type CurrentUser } from '../lms/current-user';
import { personalRecordSchema, sourceKey, type PersonalRecord } from './model';

// Older clients strictly validate the entire state tree but ignore siblings of state.
const entrySchema = z.object({
  state: personalRecordSchema,
  quiz: z.object({ mutationId: z.uuid(), id: z.string().regex(/^[1-9]\d*$/).optional() }).optional(),
  redo: z.object({ mutationId: z.uuid(), submittedAt: z.iso.datetime({ offset: true }).nullable() }).optional(),
});
function pack(record: PersonalRecord) {
  const { redoSubmittedAt, ...state } = record;
  const { quizId, ...snapshot } = record.snapshot;
  const quiz = snapshot.type === '퀴즈';
  return {
    state: quiz ? { ...state, snapshot: { ...snapshot, type: '과제' } } : state,
    ...(quiz ? { quiz: { mutationId: record.mutationId, ...(quizId ? { id: quizId } : {}) } } : {}),
    ...(redoSubmittedAt !== undefined ? { redo: { mutationId: record.mutationId, submittedAt: redoSubmittedAt } } : {}),
  };
}
function unpack({ state, quiz, redo }: z.infer<typeof entrySchema>): PersonalRecord {
  if (state.snapshot.type !== '과제') return state;
  if (quiz?.mutationId === state.mutationId)
    state.snapshot = { ...state.snapshot, type: '퀴즈', ...(quiz.id ? { quizId: quiz.id } : {}) };
  if (redo?.mutationId === state.mutationId && state.value === 'handled')
    state.redoSubmittedAt = redo.submittedAt;
  return state;
}
export async function executePersonal(user: CurrentUser, record: PersonalRecord | null, signal: AbortSignal) {
  const check = async () => { const actual = await getCurrentUser(signal); if (actual.id !== user.id || actual.loginId !== user.loginId) throw new LmsRequestError('ACCOUNT_CHANGED'); };
  await check();
  const wholeEntry = record?.snapshot.type === '퀴즈' || record?.redoSubmittedAt !== undefined;
  const data = await requestSourceJson(record ? sourceKey(record.snapshot.key) : null, record ? 'PUT' : 'GET',
    signal, record && wholeEntry ? pack(record) : record ?? undefined, wholeEntry);
  await check();
  if (data === null && !record) return [];
  const envelope = z.object({ data: z.unknown() }).parse(data);
  if (JSON.stringify(envelope.data).length > 5 * 1024 * 1024) throw new LmsRequestError('INVALID_RESPONSE');
  if (record) {
    const saved = wholeEntry ? unpack(entrySchema.parse(envelope.data)) : personalRecordSchema.parse(envelope.data);
    if (JSON.stringify(saved) !== JSON.stringify(record)) throw new LmsRequestError('INVALID_RESPONSE');
    return [saved];
  }
  const tree = z.record(z.string(), entrySchema).parse(envelope.data);
  return Object.entries(tree).map(([key, entry]) => {
    if (sourceKey(entry.state.snapshot.key) !== key) throw new LmsRequestError('INVALID_RESPONSE');
    return unpack(entry);
  });
}
