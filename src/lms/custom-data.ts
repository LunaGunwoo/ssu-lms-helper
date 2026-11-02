import { z } from 'zod';
import { LmsRequestError, requestProbeJson } from './client';
import { getCurrentUser, type CurrentUser } from './current-user';

export const probeRecordSchema = z.strictObject({
  schemaVersion: z.literal(1),
  value: z.enum(['created', 'updated']),
  mutationId: z.uuid(),
  updatedAt: z.iso.datetime({ offset: true }),
});
export type ProbeRecord = z.infer<typeof probeRecordSchema>;
const envelope = z.object({ data: probeRecordSchema });

async function checkAccount(expected: CurrentUser, signal: AbortSignal) {
  const current = await getCurrentUser(signal);
  signal.throwIfAborted();
  if (current.id !== expected.id || current.loginId !== expected.loginId) throw new LmsRequestError('ACCOUNT_CHANGED');
}

async function request(id: string, method: 'GET' | 'PUT' | 'DELETE', expected: CurrentUser, signal: AbortSignal, record?: ProbeRecord) {
  signal.throwIfAborted();
  if (!z.uuid().safeParse(id).success || (method === 'PUT' && !probeRecordSchema.safeParse(record).success)) throw new LmsRequestError('INVALID_RESPONSE');
  await checkAccount(expected, signal);
  const result = await requestProbeJson(id, method, signal, record);
  await checkAccount(expected, signal);
  if (method === 'GET' && result === null) return null;
  const parsed = envelope.safeParse(result);
  if (!parsed.success) throw new LmsRequestError('INVALID_RESPONSE');
  return parsed.data.data;
}

export function getProbe(id: string, expected: CurrentUser, signal: AbortSignal): Promise<ProbeRecord | null> {
  return request(id, 'GET', expected, signal);
}

export async function putProbe(id: string, record: ProbeRecord, expected: CurrentUser, signal: AbortSignal): Promise<ProbeRecord> {
  const result = await request(id, 'PUT', expected, signal, record);
  if (!result || JSON.stringify(result) !== JSON.stringify(probeRecordSchema.parse(record))) throw new LmsRequestError('INVALID_RESPONSE');
  return result;
}

export async function deleteProbe(id: string, expected: CurrentUser, signal: AbortSignal): Promise<void> {
  await request(id, 'DELETE', expected, signal);
}
