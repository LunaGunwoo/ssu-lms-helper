import { logger } from '../logging';
import { z } from 'zod';
import { canvasPageUrl, getJsonPage, getLearningXJson, lmsIdSchema, LmsRequestError, nextCanvasPage } from './client';
import { readAcademic } from './shared-read';

const coursesSchema = z.array(z.object({
  id: lmsIdSchema,
  term_id: lmsIdSchema,
  name: z.string().trim().min(1),
  ended: z.boolean(),
  use_purecanvas: z.unknown().optional(),
}).transform(course => ({ id: course.id, termId: course.term_id, name: course.name, ended: course.ended,
  ...(typeof course.use_purecanvas === 'boolean' ? { usePureCanvas: course.use_purecanvas } : {}),
})));
export type Course = z.infer<typeof coursesSchema>[number];

export async function getCourses(termIds: readonly string[], signal: AbortSignal): Promise<Course[]> {
  signal.throwIfAborted();
  const terms = z.array(lmsIdSchema).safeParse(termIds);
  if (!terms.success) throw new LmsRequestError('INVALID_RESPONSE');
  const ids = new Set(terms.data);
  if (!ids.size) return [];
  const query = new URLSearchParams();
  for (const id of ids) query.append('term_ids[]', id);
  const data = await getLearningXJson(`/learningx/api/v1/learn_activities/courses?${query}`, signal);
  const courses = coursesSchema.safeParse(data);
  if (!courses.success || courses.data.some(course => !ids.has(course.termId))) {
    throw new LmsRequestError('INVALID_RESPONSE');
  }
  return [...new Map(courses.data.map(course => [course.id, course])).values()].filter(course => !course.ended);
}

export async function reportCourses(termIds: readonly string[], signal: AbortSignal): Promise<Course[] | null> {
  try {
    const terms = [...new Set(termIds)].sort();
    const courses = await readAcademic<Course[]>({kind:'courses',terms}, signal, () => getCourses(terms, signal));
    if (signal.aborted) return null;
    logger.info('COURSES', 'CONFIRMED', { count: courses.length });
    return courses;
  } catch (error) {
    if (!signal.aborted) logger.warn('COURSES',
      error instanceof LmsRequestError ? error.code : 'REQUEST_FAILED');
    return null;
  }
}

const courseAccessSchema = z.array(z.object({
  id: lmsIdSchema,
  access_restricted_by_date: z.unknown().optional().transform(value => typeof value === 'boolean' ? value : null),
}));

export async function getRestrictedCourseIds(signal: AbortSignal): Promise<Set<string>> {
  signal.throwIfAborted();
  const pathname = '/api/v1/courses';
  let url: string | null = 'https://canvas.ssu.ac.kr/api/v1/courses?per_page=100&state[]=available&state[]=completed&state[]=unpublished';
  const visited = new Set<string>();
  const records = new Map<string, boolean | null>();
  while (url) {
    if (visited.size === 100 || visited.has(url)) throw new LmsRequestError('INVALID_RESPONSE');
    visited.add(url);
    const page = await getJsonPage(url, signal);
    canvasPageUrl(page.url, url, pathname);
    const parsed = courseAccessSchema.safeParse(page.data);
    if (!parsed.success) throw new LmsRequestError('INVALID_RESPONSE');
    for (const row of parsed.data) {
      if (records.has(row.id) && records.get(row.id) !== row.access_restricted_by_date) throw new LmsRequestError('INVALID_RESPONSE');
      records.set(row.id, row.access_restricted_by_date);
    }
    url = nextCanvasPage(page.link, page.url, pathname);
  }
  return new Set([...records].filter(([, restricted]) => restricted === true).map(([id]) => id));
}
