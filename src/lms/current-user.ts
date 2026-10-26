import { z } from 'zod';
import { isCanvasUrl } from '../messaging/ready';

const profileSchema = z.object({
  id: z.union([z.int().positive(), z.string().regex(/^[1-9]\d*$/)]).transform(String),
  login_id: z.string().trim().min(1),
}).transform(profile => ({ id: profile.id, loginId: profile.login_id }));
export type CurrentUser = z.infer<typeof profileSchema>;

type CurrentUserErrorCode = 'AUTH_REQUIRED' | 'INVALID_RESPONSE' | 'REQUEST_FAILED' | 'REQUEST_TIMEOUT';

class CurrentUserError extends Error {
  constructor(readonly code: CurrentUserErrorCode) {
    super(code);
  }
}

export async function getCurrentUser(signal: AbortSignal): Promise<CurrentUser> {
  signal.throwIfAborted();
  const controller = new AbortController();
  const abort = () => controller.abort();
  signal.addEventListener('abort', abort, { once: true });
  let timedOut = false;
  const timeout = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, 15_000);

  try {
    const response = await fetch('https://canvas.ssu.ac.kr/api/v1/users/self/profile', {
      credentials: 'same-origin',
      headers: { Accept: 'application/json', 'X-Requested-With': 'XMLHttpRequest' },
      signal: controller.signal,
    });
    controller.signal.throwIfAborted();
    if (response.status === 401 || response.status === 403) throw new CurrentUserError('AUTH_REQUIRED');
    if (!response.ok) throw new CurrentUserError('REQUEST_FAILED');
    if (!isCanvasUrl(response.url)) throw new CurrentUserError('INVALID_RESPONSE');

    const text = await response.text();
    controller.signal.throwIfAborted();
    let input: unknown;
    try {
      input = JSON.parse(text.startsWith('while(1);') ? text.slice('while(1);'.length) : text);
    } catch {
      throw new CurrentUserError('INVALID_RESPONSE');
    }
    const profile = profileSchema.safeParse(input);
    if (!profile.success) throw new CurrentUserError('INVALID_RESPONSE');
    return profile.data;
  } catch (error) {
    signal.throwIfAborted();
    if (timedOut) throw new CurrentUserError('REQUEST_TIMEOUT');
    if (error instanceof CurrentUserError) throw error;
    throw new CurrentUserError('REQUEST_FAILED');
  } finally {
    clearTimeout(timeout);
    signal.removeEventListener('abort', abort);
  }
}

export async function reportCurrentUser(signal: AbortSignal): Promise<void> {
  try {
    await getCurrentUser(signal);
    if (!signal.aborted) console.info('[ssu-lms-helper]', 'CURRENT_USER', 'CONFIRMED');
  } catch (error) {
    if (signal.aborted) return;
    console.warn('[ssu-lms-helper]', 'CURRENT_USER',
      error instanceof CurrentUserError ? error.code : 'REQUEST_FAILED');
  }
}
