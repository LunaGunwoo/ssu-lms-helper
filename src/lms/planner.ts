import { z } from 'zod';
import { canvasPageUrl, getJsonPage, lmsIdSchema, LmsRequestError, nextCanvasPage } from './client';
import { getCurrentUser, type CurrentUser } from './current-user';
import { dateSchema } from './values';

const noteSchema = z.object({
  id: lmsIdSchema,
  user_id: lmsIdSchema,
  title: z.string().trim().min(1),
  course_id: lmsIdSchema.nullish().transform(value => value ?? null),
  details: z.string().nullish().transform(value => value ?? ''),
  todo_date: dateSchema,
  workflow_state: z.enum(['active', 'deleted']),
}).transform(note => ({
  id: note.id, userId: note.user_id, title: note.title, courseId: note.course_id,
  details: note.details, due: note.todo_date, workflowState: note.workflow_state,
}));
const ownerSchema = z.object({ user_id: lmsIdSchema });
const typeSchema = z.object({ plannable_type: z.string() });
const overrideSchema = z.object({
  id: lmsIdSchema, user_id: lmsIdSchema, plannable_id: lmsIdSchema,
  marked_complete: z.boolean(), workflow_state: z.literal('active'),
  deleted_at: z.null().optional(),
});
export type PlannerNote = z.infer<typeof noteSchema> & { markedComplete: boolean | null };
export type PlannerNotesResult = {
  items: PlannerNote[];
  invalidItems: number;
  invalidOverrides: number;
  overrideError?: LmsRequestError['code'];
};

async function readPages(pathname: string, signal: AbortSignal): Promise<unknown[]> {
  let url: string | null = `https://canvas.ssu.ac.kr${pathname}?per_page=100`;
  const visited = new Set<string>();
  const items: unknown[] = [];
  while (url) {
    if (visited.size === 100 || visited.has(url)) throw new LmsRequestError('INVALID_RESPONSE');
    visited.add(url);
    const page = await getJsonPage(url, signal);
    canvasPageUrl(page.url, url, pathname);
    if (!Array.isArray(page.data)) throw new LmsRequestError('INVALID_RESPONSE');
    items.push(...page.data);
    url = nextCanvasPage(page.link, page.url, pathname);
  }
  return items;
}

function checkOwner(input: unknown, user: CurrentUser) {
  const owner = ownerSchema.safeParse(input);
  if (owner.success && owner.data.user_id !== user.id) throw new LmsRequestError('ACCOUNT_CHANGED');
}

export async function getPlannerNotes(user: CurrentUser, signal: AbortSignal): Promise<PlannerNotesResult> {
  const [notes, overrides] = await Promise.allSettled([
    readPages('/api/v1/planner_notes', signal),
    readPages('/api/v1/planner/overrides', signal),
  ]);
  signal.throwIfAborted();
  for (const result of [notes, overrides]) {
    if (result.status === 'rejected' && result.reason instanceof LmsRequestError && result.reason.code === 'AUTH_REQUIRED') throw result.reason;
    if (result.status === 'fulfilled') result.value.forEach(input => checkOwner(input, user));
  }
  if (notes.status === 'rejected') throw notes.reason;
  const result: PlannerNotesResult = { items: [], invalidItems: 0, invalidOverrides: 0 };
  const completed = new Map<string, boolean>();
  if (overrides.status === 'rejected') {
    result.overrideError = overrides.reason instanceof LmsRequestError ? overrides.reason.code : 'REQUEST_FAILED';
  } else {
    const seen = new Set<string>();
    for (const input of overrides.value) {
      const type = typeSchema.safeParse(input);
      if (!type.success) { result.invalidOverrides++; continue; }
      if (type.data.plannable_type.replaceAll('_', '').toLowerCase() !== 'plannernote') continue;
      const parsed = overrideSchema.safeParse(input);
      if (!parsed.success) { result.invalidOverrides++; continue; }
      const item = parsed.data;
      if (seen.has(item.id)) continue;
      seen.add(item.id);
      if (completed.has(item.plannable_id)) { result.invalidOverrides++; continue; }
      completed.set(item.plannable_id, item.marked_complete);
    }
  }
  const seen = new Set<string>();
  for (const input of notes.value) {
    const parsed = noteSchema.safeParse(input);
    if (!parsed.success) { result.invalidItems++; continue; }
    const item = parsed.data;
    if (seen.has(item.id) || item.workflowState === 'deleted') continue;
    seen.add(item.id);
    result.items.push({ ...item, markedComplete: result.overrideError || result.invalidOverrides ? null : completed.get(item.id) ?? false });
  }
  return result;
}

// False means the caller must stop this account's session; ordinary API failures stay isolated.
export async function reportPlannerNotes(user: CurrentUser, signal: AbortSignal): Promise<boolean> {
  if (signal.aborted) return false;
  let result: PlannerNotesResult | undefined;
  let failure: LmsRequestError['code'] | undefined;
  try {
    result = await getPlannerNotes(user, signal);
  } catch (error) {
    if (signal.aborted) return false;
    failure = error instanceof LmsRequestError ? error.code : 'REQUEST_FAILED';
  }
  try {
    const current = await getCurrentUser(signal);
    if (signal.aborted) return false;
    if (current.id !== user.id || current.loginId !== user.loginId) failure = 'ACCOUNT_CHANGED';
    if (failure === 'ACCOUNT_CHANGED' || failure === 'AUTH_REQUIRED') {
      console.warn('[ssu-lms-helper]', 'PLANNER_NOTES', failure);
      return false;
    }
    if (!result) {
      console.warn('[ssu-lms-helper]', 'PLANNER_NOTES', 'FAILED', { code: failure });
      return true;
    }
    const unknownItems = result.items.filter(item => item.due.kind === 'unknown' || item.markedComplete === null).length;
    const summary = { count: result.items.length, invalidItems: result.invalidItems, invalidOverrides: result.invalidOverrides,
      unknownItems, ...(result.overrideError ? { overrideError: result.overrideError } : {}) };
    if (result.invalidItems || result.invalidOverrides || result.overrideError || unknownItems) console.warn('[ssu-lms-helper]', 'PLANNER_NOTES', 'PARTIAL', summary);
    else console.info('[ssu-lms-helper]', 'PLANNER_NOTES', 'CONFIRMED', summary);
    const order = { known: 0, none: 1, unknown: 2 };
    const formatter = new Intl.DateTimeFormat('ko-KR', {
      timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
    });
    if (result.items.length) console.table([...result.items].sort((a, b) => order[a.due.kind] - order[b.due.kind] ||
      (a.due.kind === 'known' && b.due.kind === 'known' ? Date.parse(a.due.at) - Date.parse(b.due.at) : 0) || a.id.localeCompare(b.id)
    ).map(item => ({
      id: item.id, courseId: item.courseId, title: item.title,
      due: item.due.kind === 'known' ? formatter.format(new Date(item.due.at)) : item.due.kind === 'none' ? '마감 없음' : '마감 확인 필요',
      workflowState: item.workflowState, markedComplete: item.markedComplete,
    })));
    return true;
  } catch (error) {
    if (!signal.aborted) console.warn('[ssu-lms-helper]', 'PLANNER_NOTES', error instanceof LmsRequestError ? error.code : 'REQUEST_FAILED');
    return false;
  }
}
