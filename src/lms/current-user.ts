import { z } from 'zod';
import { getJson, lmsIdSchema, LmsRequestError } from './client';

const profileSchema = z.object({
  id: lmsIdSchema,
  login_id: z.string().trim().min(1),
}).transform(profile => ({ id: profile.id, loginId: profile.login_id }));
export type CurrentUser = z.infer<typeof profileSchema>;

export async function getCurrentUser(signal: AbortSignal): Promise<CurrentUser> {
  const profile = profileSchema.safeParse(await getJson('/api/v1/users/self/profile', signal));
  if (!profile.success) throw new LmsRequestError('INVALID_RESPONSE');
  return profile.data;
}

export async function reportCurrentUser(signal: AbortSignal): Promise<CurrentUser | null> {
  try {
    const user = await getCurrentUser(signal);
    if (signal.aborted) return null;
    console.info('[ssu-lms-helper]', 'CURRENT_USER', 'CONFIRMED');
    return user;
  } catch (error) {
    if (!signal.aborted) console.warn('[ssu-lms-helper]', 'CURRENT_USER',
      error instanceof LmsRequestError ? error.code : 'REQUEST_FAILED');
    return null;
  }
}
