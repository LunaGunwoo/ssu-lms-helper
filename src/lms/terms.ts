import { z } from 'zod';
import { getJson, lmsIdSchema, LmsRequestError } from './client';
import type { CurrentUser } from './current-user';
import { observeTermSelection } from '../term-selection';

const termsSchema = z.object({
  enrollment_terms: z.array(z.object({ id: lmsIdSchema, name: z.string().trim().min(1) })),
}).transform(data => data.enrollment_terms);
export type Term = z.infer<typeof termsSchema>[number];

function readToken(): string {
  const cookie = document.cookie.split(';').map(part => part.trim()).find(part => part.startsWith('xn_api_token='));
  try {
    const token = decodeURIComponent(cookie?.slice('xn_api_token='.length) ?? '');
    if (token.trim()) return token;
  } catch { /* Malformed cookie values require authentication again. */ }
  throw new LmsRequestError('AUTH_REQUIRED');
}

export async function getTerms(loginId: string, signal: AbortSignal): Promise<Term[]> {
  for (let attempt = 0; ; attempt++) {
    signal.throwIfAborted();
    const token = readToken();
    try {
      const data = await getJson(
        `/learningx/api/v1/users/${encodeURIComponent(loginId)}/terms?include_invited_course_contained=true`,
        signal,
        { Accept: 'application/json', Authorization: `Bearer ${token}` },
      );
      const terms = termsSchema.safeParse(data);
      if (!terms.success) throw new LmsRequestError('INVALID_RESPONSE');
      return terms.data;
    } catch (error) {
      if (attempt === 0 && error instanceof LmsRequestError && error.status === 401) continue;
      throw error;
    }
  }
}

export async function reportTermScope(user: CurrentUser, doc: Document, signal: AbortSignal): Promise<void> {
  try {
    const terms = await getTerms(user.loginId, signal);
    if (signal.aborted) return;
    const ids = new Set(terms.map(term => term.id));
    observeTermSelection(doc, selection => {
      const status = selection.status === 'SELECTED'
        ? selection.ids.every(id => ids.has(id)) ? 'CONFIRMED' : 'INVALID'
        : selection.status;
      if (status === 'CONFIRMED') console.info('[ssu-lms-helper]', 'TERM_SCOPE', status, { count: selection.ids.length });
      else if (status === 'INVALID' || status === 'UNAVAILABLE') console.warn('[ssu-lms-helper]', 'TERM_SCOPE', status);
      else console.info('[ssu-lms-helper]', 'TERM_SCOPE', status);
    }, signal);
  } catch (error) {
    if (!signal.aborted) console.warn('[ssu-lms-helper]', 'TERM_SCOPE',
      error instanceof LmsRequestError ? error.code : 'REQUEST_FAILED');
  }
}
