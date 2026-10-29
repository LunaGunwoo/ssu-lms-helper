import { z } from 'zod';
import { isCanvasUrl } from '../messaging/ready';

export const lmsIdSchema = z.union([z.int().positive(), z.string().regex(/^[1-9]\d*$/)]).transform(String);
type LmsErrorCode = 'AUTH_REQUIRED' | 'INVALID_RESPONSE' | 'REQUEST_FAILED' | 'REQUEST_TIMEOUT';

export class LmsRequestError extends Error {
  constructor(readonly code: LmsErrorCode, readonly status?: number) {
    super(code);
  }
}

function readToken(): string {
  const cookie = document.cookie.split(';').map(part => part.trim()).find(part => part.startsWith('xn_api_token='));
  try {
    const token = decodeURIComponent(cookie?.slice('xn_api_token='.length) ?? '');
    if (token.trim()) return token;
  } catch { /* Malformed cookie values require authentication again. */ }
  throw new LmsRequestError('AUTH_REQUIRED');
}

export async function getLearningXJson(path: string, signal: AbortSignal): Promise<unknown> {
  for (let attempt = 0; ; attempt++) {
    signal.throwIfAborted();
    const token = readToken();
    try {
      return await getJson(path, signal, { Accept: 'application/json', Authorization: `Bearer ${token}` });
    } catch (error) {
      if (attempt === 0 && error instanceof LmsRequestError && error.status === 401) continue;
      throw error;
    }
  }
}

export async function getJson(
  path: string,
  signal: AbortSignal,
  headers?: Record<string, string>,
): Promise<unknown> {
  return (await getJsonPage(path, signal, headers)).data;
}

export async function getJsonPage(
  path: string,
  signal: AbortSignal,
  headers: Record<string, string> = { Accept: 'application/json', 'X-Requested-With': 'XMLHttpRequest' },
): Promise<{ data: unknown; url: string; link: string | null }> {
  signal.throwIfAborted();
  const url = new URL(path, 'https://canvas.ssu.ac.kr');
  if (!isCanvasUrl(url.href)) throw new LmsRequestError('INVALID_RESPONSE');
  const controller = new AbortController();
  const abort = () => controller.abort();
  signal.addEventListener('abort', abort, { once: true });
  let timedOut = false;
  const timeout = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, 15_000);

  try {
    const response = await fetch(url.href, { credentials: 'same-origin', headers, signal: controller.signal });
    controller.signal.throwIfAborted();
    if (response.status === 401 || response.status === 403) throw new LmsRequestError('AUTH_REQUIRED', response.status);
    if (!response.ok) throw new LmsRequestError('REQUEST_FAILED', response.status);
    if (!isCanvasUrl(response.url)) throw new LmsRequestError('INVALID_RESPONSE');
    const text = await response.text();
    controller.signal.throwIfAborted();
    try {
      const data: unknown = JSON.parse(text.startsWith('while(1);') ? text.slice('while(1);'.length) : text);
      return { data, url: response.url, link: response.headers.get('Link') };
    } catch {
      throw new LmsRequestError('INVALID_RESPONSE');
    }
  } catch (error) {
    signal.throwIfAborted();
    if (timedOut) throw new LmsRequestError('REQUEST_TIMEOUT');
    if (error instanceof LmsRequestError) throw error;
    throw new LmsRequestError('REQUEST_FAILED');
  } finally {
    clearTimeout(timeout);
    signal.removeEventListener('abort', abort);
  }
}

export function canvasPageUrl(value: string, base: string, pathname: string): string {
  try {
    const url = new URL(value, base);
    if (url.origin === 'https://canvas.ssu.ac.kr' && url.pathname === pathname &&
      !url.username && !url.password && !url.hash) return url.href;
  } catch { /* Invalid pagination URLs are response errors. */ }
  throw new LmsRequestError('INVALID_RESPONSE');
}

export function nextCanvasPage(link: string | null, base: string, pathname: string): string | null {
  if (!link) return null;
  let next: string | null = null;
  for (const part of link.split(/,\s*(?=<)/)) {
    const entry = /^\s*<([^<>]+)>\s*((?:;\s*[\w-]+\s*=\s*(?:"[^"]*"|[^;\s,"]+)\s*)*)$/.exec(part);
    if (!entry) throw new LmsRequestError('INVALID_RESPONSE');
    const relations = [...entry[2]!.matchAll(/;\s*([\w-]+)\s*=\s*(?:"([^"]*)"|([^;\s,"]+))/g)]
      .filter(parameter => parameter[1]!.toLowerCase() === 'rel');
    if (relations.length !== 1) throw new LmsRequestError('INVALID_RESPONSE');
    const relation = relations[0]!;
    if ((relation[2] ?? relation[3]!).toLowerCase().split(/\s+/).includes('next')) {
      if (next) throw new LmsRequestError('INVALID_RESPONSE');
      next = canvasPageUrl(entry[1]!, base, pathname);
    }
  }
  return next;
}
