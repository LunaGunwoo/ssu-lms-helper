import { logger } from '../logging';
import type { CollectionReport } from './report';
import { z } from 'zod';
import { getLearningXJson, lmsIdSchema, LmsRequestError } from './client';
import { getCurrentUser, type CurrentUser } from './current-user';
import type { Course } from './courses';
import { booleanSchema, dateSchema } from './values';
import { readAcademic, readModuleBatch, consumeVideoValidation, videoCheckedAt } from './shared-read';
import { getVideos, type VideoResult } from './modules';
import type { ReadOutcome } from './read-broker';

const todosSchema = z.object({
  to_dos: z.array(z.object({ course_id: lmsIdSchema, todo_list: z.array(z.unknown()) })),
});
const itemTypeSchema = z.object({ component_type: z.string() });
const mediaSchema = z.object({ commons_type: z.string() });
const mediaTypeSchema = z.enum(['movie', 'mp4', 'everlec', 'readystream']);
// Canvas-backed items can have zero section/unit placeholders while component_id stays positive.
const optionalIdSchema = z.union([lmsIdSchema, z.literal(0), z.literal('0')]).nullish().transform(value => value == null ? null : String(value));
const pendingVideoSchema = z.object({
  component_id: lmsIdSchema,
  section_id: optionalIdSchema,
  unit_id: optionalIdSchema,
  generated_from_lecture_content: booleanSchema,
  title: z.string().trim().min(1),
  due_date: dateSchema,
  commons_type: mediaTypeSchema,
}).transform(item => ({
  componentId: item.component_id, sectionId: item.section_id, unitId: item.unit_id,
  generatedFromLectureContent: item.generated_from_lecture_content,
  title: item.title, due: item.due_date, mediaType: item.commons_type,
}));

export type PendingVideo = z.infer<typeof pendingVideoSchema> & { courseId: string; courseName: string; accessUnknown?: boolean };
export type PendingVideoResult = { items: PendingVideo[]; invalidItems: number; unsupportedItems: number };

export async function getPendingVideos(termIds: readonly string[], courses: readonly Course[], signal: AbortSignal): Promise<PendingVideoResult> {
  signal.throwIfAborted();
  const terms = z.array(lmsIdSchema).safeParse(termIds);
  if (!terms.success) throw new LmsRequestError('INVALID_RESPONSE');
  const ids = new Set(terms.data);
  const selected = new Map(courses.filter(course => !course.ended && ids.has(course.termId)).map(course => [course.id, course]));
  const result: PendingVideoResult = { items: [], invalidItems: 0, unsupportedItems: 0 };
  if (!selected.size) return result;
  const query = new URLSearchParams();
  for (const id of ids) query.append('term_ids[]', id);
  const data = await getLearningXJson(`/learningx/api/v1/learn_activities/to_dos?${query}`, signal);
  signal.throwIfAborted();
  const todos = todosSchema.safeParse(data);
  if (!todos.success) throw new LmsRequestError('INVALID_RESPONSE');
  const seen = new Set<string>();
  for (const row of todos.data.to_dos) {
    const course = selected.get(row.course_id);
    if (!course) continue;
    for (const input of row.todo_list) {
      const type = itemTypeSchema.safeParse(input);
      if (!type.success) { result.invalidItems++; continue; }
      if (type.data.component_type !== 'commons') continue;
      const media = mediaSchema.safeParse(input);
      if (media.success && media.data.commons_type === 'pdf') continue;
      if (!media.success || !mediaTypeSchema.safeParse(media.data.commons_type).success) { result.unsupportedItems++; continue; }
      const parsed = pendingVideoSchema.safeParse(input);
      if (!parsed.success) { result.invalidItems++; continue; }
      const item = parsed.data;
      const key = JSON.stringify([row.course_id, item.sectionId, item.unitId, item.componentId, item.generatedFromLectureContent]);
      if (seen.has(key)) continue;
      seen.add(key);
      result.items.push({ courseId: row.course_id, courseName: course.name, ...item });
    }
  }
  return result;
}

export type VideoScope = {
  modules: Map<string, Promise<VideoResult>>;
  unlocks: Map<string, number>;
};

async function loadModules(ids: string[], signal: AbortSignal): Promise<ReadOutcome[]> {
  const batch = readModuleBatch(ids, signal);
  if (batch) return batch.catch(() => {
    signal.throwIfAborted();
    return ids.map(() => ({ error: 'REQUEST_FAILED' }));
  });
  const results: ReadOutcome[] = [];
  for (const id of ids) {
    signal.throwIfAborted();
    try { results.push({ value: await getVideos(id, signal) }); }
    catch { results.push({ error: 'REQUEST_FAILED' }); }
  }
  return results;
}

// Only the pending feed determines completion. Modules supply access and navigation.
function visibleVideos(items: PendingVideo[], modules: Map<string, VideoResult>, scope?: VideoScope) {
  const now = Date.now();
  const visible: PendingVideo[] = [];
  scope?.unlocks.clear();
  for (const [id, result] of modules) scope?.modules.set(id, Promise.resolve(result));
  for (const item of items) {
    const video = modules.get(item.courseId)?.items.find(v => v.courseId === item.courseId && v.id === item.componentId);
    if (!video || video.moduleItemIds.length !== 1) {
      visible.push({ ...item, accessUnknown: true });
      continue;
    }
    const at = video.unlock.kind === 'known' ? Date.parse(video.unlock.at) : null;
    if (at !== null && at > now) {
      scope?.unlocks.set(item.courseId, Math.min(at, scope.unlocks.get(item.courseId) ?? Infinity));
      continue;
    }
    if (video.published === false || video.accessAllowed === false) continue;
    const unknown = video.published === null || video.accessAllowed === null || video.unlock.kind === 'unknown';
    visible.push(unknown ? { ...item, accessUnknown: true } : item);
  }
  return visible;
}

export async function reportPendingVideos(termIds: readonly string[], courses: readonly Course[], user: CurrentUser, signal: AbortSignal, onResult?: (report: CollectionReport<PendingVideo>) => void, scope?: VideoScope): Promise<boolean> {
  if (signal.aborted) return false;
  let result: PendingVideoResult | undefined;
  let failure: LmsRequestError['code'] = 'REQUEST_FAILED';
  try {
    result = await readAcademic<PendingVideoResult>({kind:'videos',terms:[...termIds].sort(),courses:[...courses].sort((a,b)=>a.id.localeCompare(b.id))}, signal, () => getPendingVideos(termIds, courses, signal));
  } catch (error) {
    if (signal.aborted) return false;
    if (error instanceof LmsRequestError) failure = error.code;
  }
  try {
    signal.throwIfAborted();
    const ids = [...new Set(result?.items.map(item => item.courseId))];
    const outcomes = ids.length ? await loadModules(ids, signal) : [];
    signal.throwIfAborted();
    const modules = new Map<string, VideoResult>();
    let checkedAt = videoCheckedAt(signal);
    for (const [index, outcome] of outcomes.entries()) {
      if (outcome.error === 'ACCOUNT_CHANGED' || outcome.error === 'AUTH_REQUIRED') throw new LmsRequestError(outcome.error);
      if (!outcome.error && outcome.value) modules.set(ids[index]!, outcome.value as VideoResult);
      if (outcome.checkedAt !== undefined) checkedAt = Math.min(checkedAt, outcome.checkedAt);
    }
    const validated = consumeVideoValidation(signal) && outcomes.every(outcome => outcome.validated);
    const current = validated ? user : await getCurrentUser(signal);
    if (signal.aborted) return false;
    if (current.id !== user.id || current.loginId !== user.loginId) {
      logger.warn('PENDING_VIDEOS', 'ACCOUNT_CHANGED');
      onResult?.({ status: 'failed', items: [], checkedAt: Date.now(), fatal: true });
      return false;
    }
    if (result) result = { ...result, items: visibleVideos(result.items, modules, scope) };
    const partial = result?.invalidItems || modules.size !== ids.length;
    onResult?.({ items: result?.items ?? [], status: !result ? 'failed' : partial ? 'partial' : 'confirmed', checkedAt });
    if (!result) {
      logger.warn('PENDING_VIDEOS', failure);
    } else {
      const summary = { count: result.items.length, invalidItems: result.invalidItems, unsupportedItems: result.unsupportedItems };
      if (partial) logger.warn('PENDING_VIDEOS', 'PARTIAL', summary);
      else logger.info('PENDING_VIDEOS', 'CONFIRMED', summary);
      if (logger.debugEnabled && result.items.length) {
        const formatter = new Intl.DateTimeFormat('ko-KR', {
          timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit',
          hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
        });
        const order = { known: 0, none: 1, unknown: 2 };
        logger.table([...result.items].sort((a, b) => {
          return order[a.due.kind] - order[b.due.kind] ||
            (a.due.kind === 'known' && b.due.kind === 'known' ? Date.parse(a.due.at) - Date.parse(b.due.at) : 0);
        }).map(item => ({
          courseName: item.courseName,
          title: item.title,
          due: item.due.kind === 'known' ? formatter.format(new Date(item.due.at)) :
            item.due.kind === 'none' ? '마감 없음' : '마감 확인 필요',
        })));
      }
    }
    return true;
  } catch (error) {
    if (!signal.aborted) logger.warn('PENDING_VIDEOS', error instanceof LmsRequestError ? error.code : 'REQUEST_FAILED');
    if (!signal.aborted) onResult?.({ status: 'failed', items: [], checkedAt: Date.now(), fatal: true });
    return false;
  }
}
