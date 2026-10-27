import { z } from 'zod';
import { getLearningXJson, lmsIdSchema, LmsRequestError } from './client';

const coursesSchema = z.array(z.object({
  id: lmsIdSchema,
  term_id: lmsIdSchema,
  name: z.string().trim().min(1),
  ended: z.boolean(),
}).transform(course => ({ id: course.id, termId: course.term_id, name: course.name, ended: course.ended })));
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
  return [...new Map(courses.data.map(course => [course.id, course])).values()];
}

export async function reportCourses(termIds: readonly string[], signal: AbortSignal): Promise<void> {
  try {
    const courses = await getCourses(termIds, signal);
    if (!signal.aborted) console.info('[ssu-lms-helper]', 'COURSES', 'CONFIRMED', { count: courses.length });
  } catch (error) {
    if (!signal.aborted) console.warn('[ssu-lms-helper]', 'COURSES',
      error instanceof LmsRequestError ? error.code : 'REQUEST_FAILED');
  }
}
