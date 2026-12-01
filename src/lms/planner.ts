import { logger } from '../logging';
import { z } from 'zod';
import { canvasPageUrl, getJsonPage, lmsIdSchema, LmsRequestError, nextCanvasPage, requestPlannerNoteOverride } from './client';
import { getCurrentUser, type CurrentUser } from './current-user';
import { dateSchema } from './values';
import type { CollectionReport } from './report';

export const PLANNER_TITLE_LIMIT = 255;

export const noteSchema = z.object({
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
export const overrideSchema = z.object({
  id: lmsIdSchema, user_id: lmsIdSchema, plannable_id: lmsIdSchema,
  marked_complete: z.boolean(), dismissed: z.boolean(), workflow_state: z.literal('active'),
  deleted_at: z.null().optional(),
});
export type PlannerNote = z.infer<typeof noteSchema> & { markedComplete: boolean | null; override: { id: string; dismissed: boolean } | null };
export type PlannerNotesResult = {
  items: PlannerNote[];
  invalidItems: number;
  invalidOverrides: number;
  overrideError?: LmsRequestError['code'];
};

export async function readPages(pathname: string, signal: AbortSignal): Promise<unknown[]> {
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
  const metadata = new Map<string, PlannerNote['override']>();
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
      metadata.set(item.plannable_id, { id: item.id, dismissed: item.dismissed });
    }
  }
  const seen = new Set<string>();
  for (const input of notes.value) {
    const parsed = noteSchema.safeParse(input);
    if (!parsed.success) { result.invalidItems++; continue; }
    const item = parsed.data;
    if (seen.has(item.id) || item.workflowState === 'deleted') continue;
    seen.add(item.id);
    result.items.push({ ...item, markedComplete: result.overrideError || result.invalidOverrides ? null : completed.get(item.id) ?? false, override: metadata.get(item.id) ?? null });
  }
  return result;
}

export async function setPlannerNoteCompletion(user: CurrentUser, note: PlannerNote, checked: boolean, signal: AbortSignal): Promise<PlannerNote> {
  const verifyUser = async () => {
    const current = await getCurrentUser(signal);
    if (current.id !== user.id || current.loginId !== user.loginId || note.userId !== user.id) throw new LmsRequestError('ACCOUNT_CHANGED');
  };
  const parseOverride = (input: unknown) => {
    checkOwner(input, user);
    const type = typeSchema.safeParse(input);
    const parsed = overrideSchema.safeParse(input);
    if (!type.success || type.data.plannable_type.replaceAll('_', '').toLowerCase() !== 'plannernote' || !parsed.success || parsed.data.plannable_id !== note.id) throw new LmsRequestError('INVALID_RESPONSE');
    return parsed.data;
  };
  await verifyUser();
  if (note.markedComplete === null) throw new LmsRequestError('INVALID_RESPONSE');
  const existing = note.override ? parseOverride((await getJsonPage(`/api/v1/planner/overrides/${note.override.id}`, signal)).data) : null;
  let response: unknown;
  let failure: unknown;
  try { response = await requestPlannerNoteOverride(existing?.id ?? null, note.id, checked, existing?.dismissed ?? false, signal); }
  catch (error) { failure = error; }
  await verifyUser();
  if (failure) throw failure;
  const saved = parseOverride(response);
  if (saved.marked_complete !== checked || (existing && saved.id !== existing.id)) throw new LmsRequestError('INVALID_RESPONSE');
  return { ...note, markedComplete: saved.marked_complete, override: { id: saved.id, dismissed: saved.dismissed } };
}

// False means the caller must stop this account's session; ordinary API failures stay isolated.
export async function reportPlannerNotes(user: CurrentUser, signal: AbortSignal, onResult?: (report: CollectionReport<PlannerNote>) => void): Promise<boolean> {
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
      logger.warn('PLANNER_NOTES', failure);
      onResult?.({ status: 'failed', items: [], checkedAt: Date.now(), fatal: true });
      return false;
    }
    if (!result) {
      logger.warn('PLANNER_NOTES', failure ?? 'REQUEST_FAILED');
      onResult?.({ status: 'failed', items: [], checkedAt: Date.now() });
      return true;
    }
    const unknownItems = result.items.filter(item => item.due.kind === 'unknown' || item.markedComplete === null).length;
    const summary = { count: result.items.length, invalidItems: result.invalidItems, invalidOverrides: result.invalidOverrides,
      unknownItems, ...(result.overrideError ? { overrideError: result.overrideError } : {}) };
    const partial = !!(result.invalidItems || result.invalidOverrides || result.overrideError || unknownItems);
    onResult?.({ status: partial ? 'partial' : 'confirmed', items: result.items, checkedAt: Date.now() });
    if (partial) logger.warn('PLANNER_NOTES', 'PARTIAL', summary);
    else logger.info('PLANNER_NOTES', 'CONFIRMED', summary);
    if (!logger.debugEnabled) return true;
    const order = { known: 0, none: 1, unknown: 2 };
    const formatter = new Intl.DateTimeFormat('ko-KR', {
      timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
    });
    if (result.items.length) logger.table([...result.items].sort((a, b) => order[a.due.kind] - order[b.due.kind] ||
      (a.due.kind === 'known' && b.due.kind === 'known' ? Date.parse(a.due.at) - Date.parse(b.due.at) : 0) || a.id.localeCompare(b.id)
    ).map(item => ({
      id: item.id, courseId: item.courseId, title: item.title,
      due: item.due.kind === 'known' ? formatter.format(new Date(item.due.at)) : item.due.kind === 'none' ? '마감 없음' : '마감 확인 필요',
      workflowState: item.workflowState, markedComplete: item.markedComplete,
    })));
    return true;
  } catch (error) {
    if (!signal.aborted) logger.warn('PLANNER_NOTES', error instanceof LmsRequestError ? error.code : 'REQUEST_FAILED');
    if (!signal.aborted) onResult?.({ status: 'failed', items: [], checkedAt: Date.now(), fatal: true });
    return false;
  }
}

export async function readNoteBaseline(user: CurrentUser, signal: AbortSignal) {
  const values = await readPages('/api/v1/planner_notes', signal);
  return values.map(value => {
    const note = noteSchema.parse(value);
    if (note.userId !== user.id) throw new LmsRequestError('ACCOUNT_CHANGED');
    return note;
  }).filter(note => note.workflowState === 'active');
}
export async function readNoteCompletion(user: CurrentUser, id: string, signal: AbortSignal, overrideId?: string) {
  let values: unknown[];
  if (overrideId) {
    try {
      const raw = (await getJsonPage(`/api/v1/planner/overrides/${overrideId}`, signal)).data;
      checkOwner(raw, user);
      const state = z.object({workflow_state:z.string(),deleted_at:z.unknown().optional()}).parse(raw);
      values = state.workflow_state === 'deleted' || state.deleted_at != null ? await readPages('/api/v1/planner/overrides', signal) : [raw];
    }
    catch (error) { if (!(error instanceof LmsRequestError && error.status === 404)) throw error; values = await readPages('/api/v1/planner/overrides', signal); }
  } else values = await readPages('/api/v1/planner/overrides', signal);
  const matches = [];
  for (const value of values) {
    checkOwner(value, user);
    const type = typeSchema.parse(value);
    if (type.plannable_type.replaceAll('_','').toLowerCase() !== 'plannernote') continue;
    const item = overrideSchema.parse(value);
    if (item.plannable_id === id) matches.push(item);
  }
  if (matches.length > 1 || overrideId && !matches.length) throw new LmsRequestError('INVALID_RESPONSE');
  const item = matches[0];
  return {markedComplete:item?.marked_complete ?? false, override:item ? {id:item.id,dismissed:item.dismissed} : null};
}
