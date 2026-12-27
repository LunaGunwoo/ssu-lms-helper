import { z } from 'zod';
import '../messaging/ready';

const id = z.string().regex(/^[1-9]\d*$/);
export const snapshotSchema = z.strictObject({
  key: z.string().min(1).max(1000), courseId: id, termId: id,
  courseName: z.string().min(1).max(1024), title: z.string().min(1).max(8192),
  type: z.enum(['과제', '동영상', '퀴즈']),
  quizId: id.optional(),
  due: z.discriminatedUnion('kind', [z.object({ kind: z.literal('known'), at: z.iso.datetime({ offset: true }) }), z.object({ kind: z.literal('none') }), z.object({ kind: z.literal('unknown'), reason: z.enum(['missing', 'invalid']) })]),
}).refine(s => {
  if (s.type !== '퀴즈' && s.quizId !== undefined) return false;
  if (s.type !== '동영상') return new RegExp(`^assignment:${s.courseId}:[1-9]\\d*$`).test(s.key);
  try {
    if (!s.key.startsWith('video:')) return false;
    const a = JSON.parse(s.key.slice(6));
    return Array.isArray(a) && a.length === 5 && a[0] === s.courseId &&
      [a[1], a[2]].every(x => x === null || typeof x === 'string' && /^(0|[1-9]\d*)$/.test(x)) &&
      typeof a[3] === 'string' && /^[1-9]\d*$/.test(a[3]) && (a[4] === null || typeof a[4] === 'boolean');
  } catch { return false; }
});
export const personalRecordSchema = z.strictObject({
  schemaVersion: z.literal(1), value: z.enum(['none', 'handled']), mutationId: z.uuid(),
  updatedAt: z.iso.datetime({ offset: true }), snapshot: snapshotSchema,
  // Absent for ordinary checks, null for a redo without a known submission time.
  redoSubmittedAt: z.iso.datetime({ offset: true }).nullable().optional(),
});
export type PersonalRecord = z.infer<typeof personalRecordSchema>;
export type PersonalSnapshot = z.infer<typeof snapshotSchema>;
export type PersonalView = { retryAt?: number; failureKind?: 'read' | 'write'; records: PersonalRecord[]; pending: number; status: 'local' | 'saved' | 'pending' | 'uncertain' | 'failed' | 'auth'; checkedAt?: number; revision?: number;
  itemStates?: { key: string; mutationId: string; status: 'saving' | 'failed' | 'uncertain' }[] };
export const userSchema = z.strictObject({ id, loginId: z.string().min(1).max(1024) });
export const personalMessageSchema = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('PERSONAL_SYNC'), user: userSchema }),
  z.strictObject({ type: z.literal('PERSONAL_READ'), user: userSchema }),
  z.strictObject({ type: z.literal('PERSONAL_SET'), user: userSchema, record: personalRecordSchema }),
]);
export function sourceKey(key: string) {
  return btoa(String.fromCharCode(...new TextEncoder().encode(key))).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}
export async function accountKey(userId: string) {
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode('https://canvas.ssu.ac.kr\0' + userId));
  return Array.from(new Uint8Array(hash), b => b.toString(16).padStart(2, '0')).join('');
}
