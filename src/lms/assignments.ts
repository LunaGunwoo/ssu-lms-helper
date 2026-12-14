import { logger } from '../logging';
import type { CollectionReport } from './report';
import { z } from 'zod';
import { canvasPageUrl, getJsonPage, lmsIdSchema, LmsRequestError, nextCanvasPage } from './client';
import { getCurrentUser, type CurrentUser } from './current-user';
import { getRestrictedCourseIds, type Course } from './courses';
import { booleanSchema, dateSchema } from './values';
import { readAcademic, readAssignmentBatch, consumeAssignmentValidation } from './shared-read';
import type {ReadOutcome} from './read-broker';

const workflowSchema = z.enum(['unsubmitted', 'submitted', 'pending_review', 'graded', 'unknown']).catch('unknown');
const submissionTypeSchema = z.enum([
  'discussion_topic', 'online_quiz', 'on_paper', 'none', 'external_tool', 'online_text_entry',
  'online_url', 'online_upload', 'media_recording', 'student_annotation', 'unknown',
]);
const submissionSchema = z.object({
  workflow_state: workflowSchema,
  submitted_at: dateSchema,
  excused: booleanSchema,
  redo_request: booleanSchema,
  assignment_visible: booleanSchema,
}).transform(submission => ({
  workflowState: submission.workflow_state,
  submittedAt: submission.submitted_at,
  excused: submission.excused,
  redoRequest: submission.redo_request,
  assignmentVisible: submission.assignment_visible,
})).nullable().catch(null);
const assignmentSchema = z.object({
  id: lmsIdSchema,
  course_id: lmsIdSchema,
  name: z.string().trim().min(1),
  due_at: dateSchema,
  unlock_at: dateSchema,
  updated_at: dateSchema,
  published: booleanSchema,
  locked_for_user: booleanSchema,
  submission_types: z.array(submissionTypeSchema.catch('unknown')).catch(['unknown']),
  is_quiz_assignment: booleanSchema,
  quiz_id: lmsIdSchema.nullable().catch(null),
  submission: submissionSchema,
}).transform(item => ({
  id: item.id, courseId: item.course_id, title: item.name,
  due: item.due_at, unlock: item.unlock_at, updatedAt: item.updated_at,
  published: item.published, lockedForUser: item.locked_for_user,
  submissionTypes: item.submission_types, submission: item.submission,
  ...(item.submission_types.includes('online_quiz') || item.is_quiz_assignment === true
    ? { quizId: item.quiz_id } : {}),
}));
export type Assignment = z.infer<typeof assignmentSchema>;
export type AssignmentDisplay = Assignment & { courseName: string; officialState: AssignmentState };
const assignmentDetailSchema = z.object({
  id: lmsIdSchema, course_id: lmsIdSchema, name: z.string().trim().min(1), due_at: dateSchema,
  description: z.string().nullable().optional(), locked_for_user: booleanSchema,
});
export async function getAssignmentDetail(user: CurrentUser, courseId: string, assignmentId: string, signal: AbortSignal) {
  const course = lmsIdSchema.safeParse(courseId), assignment = lmsIdSchema.safeParse(assignmentId);
  if (!course.success || !assignment.success) throw new LmsRequestError('INVALID_RESPONSE');
  const pathname = `/api/v1/courses/${course.data}/assignments/${assignment.data}`;
  let data: unknown, failure: unknown;
  try { const page = await getJsonPage(pathname, signal); canvasPageUrl(page.url, 'https://canvas.ssu.ac.kr', pathname); data = page.data; }
  catch (error) { failure = error; }
  signal.throwIfAborted();
  let current: CurrentUser;
  try { current = await getCurrentUser(signal); }
  catch { signal.throwIfAborted(); throw new LmsRequestError('AUTH_REQUIRED'); }
  signal.throwIfAborted();
  if (current.id !== user.id || current.loginId !== user.loginId) throw new LmsRequestError('ACCOUNT_CHANGED');
  if (failure) {
    // An authenticated user's forbidden assignment must not terminate the account session.
    if (failure instanceof LmsRequestError && failure.code === 'AUTH_REQUIRED') throw new LmsRequestError('REQUEST_FAILED', failure.status);
    throw failure;
  }
  const parsed = assignmentDetailSchema.safeParse(data);
  if (!parsed.success || parsed.data.id !== assignment.data || parsed.data.course_id !== course.data || parsed.data.description === undefined && parsed.data.locked_for_user !== true) throw new LmsRequestError('INVALID_RESPONSE');
  return { title: parsed.data.name, due: parsed.data.due_at, restricted: parsed.data.locked_for_user === true,
    body: { kind: 'html' as const, value: parsed.data.locked_for_user === true ? '' : parsed.data.description ?? '' } };
}
export type AssignmentState = 'excused' | 'resubmit_required' | 'submitted' | 'review_required' | 'incomplete' | 'unknown';
export type AssignmentResult = {
  items: Assignment[];
  invalidItems: number;
  unsupportedItems: number;
  hiddenItems: number;
  unknownItems: number;
};
const unlocks = new Map<string, Map<string,number>>();
export function dueAssignmentCourses(user: CurrentUser, now = Date.now()) {
  return new Set([...(unlocks.get(JSON.stringify(user)) ?? [])].filter(([,at])=>at<=now).map(([id])=>id));
}

export function getAssignmentState(assignment: Assignment): AssignmentState {
  const submission = assignment.submission;
  if (!submission) return 'unknown';
  if (submission.excused === true) return 'excused';
  if (submission.redoRequest === true) return 'resubmit_required';
  // Missing optional flags do not override an explicit submission state.
  if (submission.workflowState === 'submitted' || submission.workflowState === 'pending_review') return 'submitted';
  if (submission.workflowState === 'graded') {
    if (submission.submittedAt.kind === 'known') return 'submitted';
    if (submission.submittedAt.kind === 'none') return 'review_required';
  }
  if (submission.workflowState === 'unsubmitted' && submission.submittedAt.kind === 'none') return 'incomplete';
  return 'unknown';
}

function hasUnknownInfo(item: Assignment): boolean {
  const submission = item.submission;
  return item.due.kind === 'unknown' || item.unlock.kind === 'unknown' || item.updatedAt.kind === 'unknown' ||
    item.published === null || item.lockedForUser === null || !item.submissionTypes.length || item.submissionTypes.includes('unknown') ||
    !submission || submission.workflowState === 'unknown' || submission.submittedAt.kind === 'unknown' ||
    submission.excused === null || submission.redoRequest === null || submission.assignmentVisible === null;
}

export async function getAssignments(courseId: string, signal: AbortSignal): Promise<AssignmentResult> {
  signal.throwIfAborted();
  const id = lmsIdSchema.safeParse(courseId);
  if (!id.success) throw new LmsRequestError('INVALID_RESPONSE');
  const pathname = `/api/v1/courses/${id.data}/assignments`;
  let url: string | null = `https://canvas.ssu.ac.kr${pathname}?include[]=submission&per_page=100`;
  const visited = new Set<string>();
  const seen = new Set<string>();
  const result: AssignmentResult = { items: [], invalidItems: 0, unsupportedItems: 0, hiddenItems: 0, unknownItems: 0 };
  while (url) {
    if (visited.size === 100 || visited.has(url)) throw new LmsRequestError('INVALID_RESPONSE');
    visited.add(url);
    const page = await getJsonPage(url, signal);
    canvasPageUrl(page.url, url, pathname);
    if (!Array.isArray(page.data)) throw new LmsRequestError('INVALID_RESPONSE');
    for (const input of page.data) {
      const parsed = assignmentSchema.safeParse(input);
      if (!parsed.success || parsed.data.courseId !== id.data) {
        result.invalidItems++;
        continue;
      }
      const item = parsed.data;
      if (seen.has(item.id)) continue;
      seen.add(item.id);
      if (item.submissionTypes.includes('discussion_topic')) {
        result.unsupportedItems++;
      } else if (item.published === false || item.submission?.assignmentVisible === false) {
        result.hiddenItems++;
      } else {
        result.items.push(item);
        if (hasUnknownInfo(item)) result.unknownItems++;
      }
    }
    url = nextCanvasPage(page.link, page.url, pathname);
  }
  return result;
}

// Return the next hidden unlock time so the page can schedule a fresh collection.
export async function reportAssignments(courses: readonly Course[], user: CurrentUser, signal: AbortSignal, onResult?: (report: CollectionReport<AssignmentDisplay>) => void, access?:ReadOutcome): Promise<number | null> {
  if (signal.aborted) return null;
  const controller = new AbortController();
  const abort = () => controller.abort();
  signal.addEventListener('abort', abort, { once: true });
  let cursor = 0;
  let stopCode: LmsRequestError['code'] | 'ACCOUNT_CHANGED' | undefined;
  let accountCheck: Promise<CurrentUser> | undefined;
  // Reuse the first check only within this batch; the final check stays independent.
  const checkAccount = async () => {
    try {
      const current = await (accountCheck ??= getCurrentUser(controller.signal));
      if (controller.signal.aborted) return;
      if (current.id !== user.id || current.loginId !== user.loginId) {
        stopCode = 'ACCOUNT_CHANGED';
        controller.abort();
      }
    } catch (error) {
      if (!controller.signal.aborted) {
        stopCode = error instanceof LmsRequestError ? error.code : 'REQUEST_FAILED';
        controller.abort();
      }
    }
  };
  const summary = {
    succeededCourses: 0, failedCourses: 0, restrictedCourses: 0, count: 0, displayedCount: 0,
    invalidItems: 0, unsupportedItems: 0, hiddenItems: 0, unknownItems: 0,
    accessCheck: 'AVAILABLE' as 'AVAILABLE' | 'UNAVAILABLE',
  };
  const itemsByCourse = new Map<string, Assignment[]>();
  try {
    let restricted = new Set<string>();
    if (courses.length) {
      try {
        if(access?.error)throw new LmsRequestError(access.error as LmsRequestError['code']);
        restricted = new Set(access ? access.value as string[] : await readAcademic<string[]>({kind:'restricted'}, controller.signal, async () => [...await getRestrictedCourseIds(controller.signal)]));
      } catch (error) {
        if (!controller.signal.aborted) {
          summary.accessCheck = 'UNAVAILABLE';
          if (error instanceof LmsRequestError && error.code === 'AUTH_REQUIRED') await checkAccount();
        }
      }
    }
    const eligible = courses.filter(course => !restricted.has(course.id));
    const shared = readAssignmentBatch(eligible, controller.signal);
    const sharedResults = shared ? await shared : undefined;
    const byCourse = new Map(eligible.map((course,index) => [course.id,sharedResults?.[index]]));
    await Promise.all(Array.from({ length: Math.min(3, courses.length) }, async () => {
      while (!controller.signal.aborted) {
        const course = courses[cursor++];
        if (!course) return;
        if (restricted.has(course.id)) {
          summary.restrictedCourses++;
          continue;
        }
        try {
          const outcome = byCourse.get(course.id);
          if (outcome?.error) throw new LmsRequestError(outcome.error as LmsRequestError['code'], outcome.status);
          const result = outcome ? outcome.value as AssignmentResult : await getAssignments(course.id, controller.signal);
          if (controller.signal.aborted) return;
          summary.succeededCourses++;
          summary.count += result.items.length;
          summary.invalidItems += result.invalidItems;
          summary.unsupportedItems += result.unsupportedItems;
          summary.hiddenItems += result.hiddenItems;
          summary.unknownItems += result.unknownItems;
          itemsByCourse.set(course.id, result.items);
        } catch (error) {
          if (controller.signal.aborted) return;
          if (error instanceof LmsRequestError && error.code === 'AUTH_REQUIRED') {
            await checkAccount();
            if (controller.signal.aborted) return;
          }
          summary.failedCourses++;
        }
      }
    }));
    signal.throwIfAborted();
    if (stopCode) {
      logger.warn('ASSIGNMENTS', stopCode);
      onResult?.({ status: 'failed', items: [], checkedAt: Date.now(), fatal: true });
      return null;
    }
    const current = consumeAssignmentValidation(controller.signal) ? user : await getCurrentUser(controller.signal);
    if (signal.aborted) return null;
    if (current.id !== user.id || current.loginId !== user.loginId) {
      logger.warn('ASSIGNMENTS', 'ACCOUNT_CHANGED');
      onResult?.({ status: 'failed', items: [], checkedAt: Date.now(), fatal: true });
      return null;
    }
    const now = Date.now();
    const upcoming = new Map<string,number>();
    for(const [courseId, records] of itemsByCourse) for(const item of records) {
      if(item.unlock.kind !== 'known' || ['submitted','excused'].includes(getAssignmentState(item))) continue;
      const at = Date.parse(item.unlock.at);
      if(at>now) upcoming.set(courseId,Math.min(upcoming.get(courseId) ?? Infinity,at));
    }
    unlocks.set(JSON.stringify(user),upcoming);
    let nextUnlockAt: number | null = null;
    for (const at of upcoming.values()) nextUnlockAt = Math.min(nextUnlockAt ?? Infinity, at);
    const items: AssignmentDisplay[] = [];
    for (const course of courses) for (const item of itemsByCourse.get(course.id) ?? []) {
      const officialState = getAssignmentState(item);
      if (officialState === 'submitted' || officialState === 'excused') continue;
      if (item.lockedForUser === true || (item.unlock.kind === 'known' && Date.parse(item.unlock.at) > now)) continue;
      items.push({ courseName: course.name, ...item, officialState });
    }
    summary.displayedCount = items.length;
    const checkedAt=Math.min(now,...(sharedResults??[]).flatMap(result=>result.checkedAt===undefined?[]:[result.checkedAt]));
    onResult?.({ items, checkedAt, status: summary.failedCourses && !summary.succeededCourses ? 'failed' : summary.failedCourses || summary.invalidItems || summary.restrictedCourses || summary.accessCheck === 'UNAVAILABLE' ? 'partial' : 'confirmed' });
    if (summary.failedCourses || summary.invalidItems) {
      logger.warn('ASSIGNMENTS', summary.succeededCourses ? 'PARTIAL' : 'FAILED', summary);
    } else {
      logger.info('ASSIGNMENTS', summary.restrictedCourses ? 'PARTIAL' : 'CONFIRMED', summary);
    }
    if (logger.debugEnabled && summary.displayedCount) {
      const formatter = new Intl.DateTimeFormat('ko-KR', {
        timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit',
        hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
      });
      const formatDate = (date: Assignment['due'] | undefined, label: string) => date?.kind === 'known'
        ? formatter.format(new Date(date.at)) : date?.kind === 'none' ? `${label} 없음` : `${label} 확인 필요`;
      const formatBoolean = (value: boolean | null | undefined) => value === true ? '예' : value === false ? '아니오' : '확인 필요';
      const order = { known: 0, none: 1, unknown: 2 };
      logger.table([...items].sort((a, b) => order[a.due.kind] - order[b.due.kind] ||
        (a.due.kind === 'known' && b.due.kind === 'known' ? Date.parse(a.due.at) - Date.parse(b.due.at) : 0)
      ).map(item => ({
        courseName: item.courseName,
        title: item.title,
        unlock: formatDate(item.unlock, '시작일'),
        due: formatDate(item.due, '마감'),
        dueState: item.due.kind === 'known' ? (Date.parse(item.due.at) <= now ? 'overdue' : 'upcoming') : item.due.kind,
        lockedForUser: formatBoolean(item.lockedForUser),
        'submission.workflowState': item.submission && item.submission.workflowState !== 'unknown' ? item.submission.workflowState : '확인 필요',
        'submission.submittedAt': formatDate(item.submission?.submittedAt, '제출 시각'),
        'submission.excused': formatBoolean(item.submission?.excused),
        'submission.redoRequest': formatBoolean(item.submission?.redoRequest),
        officialState: item.officialState,
      })));
    }
    return nextUnlockAt;
  } catch (error) {
    if (!signal.aborted) logger.warn('ASSIGNMENTS',
      error instanceof LmsRequestError ? error.code : 'REQUEST_FAILED');
    if (!signal.aborted) onResult?.({ status: 'failed', items: [], checkedAt: Date.now(), fatal: true });
  } finally {
    controller.abort();
    signal.removeEventListener('abort', abort);
  }
  return null;
}
