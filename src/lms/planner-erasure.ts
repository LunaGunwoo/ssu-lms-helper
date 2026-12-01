import { canvasPageUrl, getJsonPage, LmsRequestError, patchPlannerNote, requestPlannerNoteOverride } from './client';
import type { CurrentUser } from './current-user';
import { noteSchema, overrideSchema, readNoteCompletion } from './planner';

const erased = { title: '삭제된 개인 할 일', details: '', todoDate: '2000-01-01T00:00:00.000Z', courseId: null } as const;

export async function readDeletedPlannerOriginal(user: CurrentUser, id: string, signal: AbortSignal) {
  const path = `/api/v1/planner_notes/${id}`;
  const page = await getJsonPage(path, signal).catch(error => {
    if (error instanceof LmsRequestError && error.status === 404) return null;
    throw error;
  });
  if (!page) return null;
  canvasPageUrl(page.url, 'https://canvas.ssu.ac.kr', path);
  const note = noteSchema.parse(page.data);
  if (note.userId !== user.id || note.id !== id) throw new LmsRequestError('ACCOUNT_CHANGED');
  const raw = page.data as Record<string, unknown>;
  if (note.workflowState !== 'deleted' || raw.linked_object_type != null || raw.linked_object_id != null)
    throw new LmsRequestError('STORAGE_CONFLICT');
  return note;
}

function isErased(note: Awaited<ReturnType<typeof readDeletedPlannerOriginal>>) {
  return !note || (note.title === erased.title && note.details === '' && note.courseId === null &&
    note.due.kind === 'known' && note.due.at === erased.todoDate);
}

export async function clearDeletedPlannerOriginal(user: CurrentUser, id: string, signal: AbortSignal, verifyUser: () => Promise<void>) {
  const original = await readDeletedPlannerOriginal(user, id, signal);
  await verifyUser();
  if (!isErased(original)) await patchPlannerNote(id, erased, signal);
  const completion = await readNoteCompletion(user, id, signal);
  if (completion.override && (completion.markedComplete || completion.override.dismissed)) {
    await verifyUser();
    const cleared = overrideSchema.parse(await requestPlannerNoteOverride(completion.override.id, id, false, false, signal));
    if (cleared.id !== completion.override.id || cleared.user_id !== user.id || cleared.plannable_id !== id ||
        cleared.marked_complete || cleared.dismissed) throw new LmsRequestError('INVALID_RESPONSE');
  }
  if (!isErased(await readDeletedPlannerOriginal(user, id, signal))) throw new LmsRequestError('STORAGE_CONFLICT');
  await verifyUser();
}
