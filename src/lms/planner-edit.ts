import {readPlannerJournal} from './planner-journal';
import { z } from 'zod';
import { browser } from 'wxt/browser';
import { accountKey, sourceKey } from '../personal/model';
import { canvasPageUrl, getJsonPage, LmsRequestError, patchPlannerNote } from './client';
import { getCurrentUser, type CurrentUser } from './current-user';
import { noteSchema, PLANNER_TITLE_LIMIT } from './planner';
import { koreaInput } from './planner-create';
import type { PlannerDraft } from '../ui/planner-form';
import { readPlannerMemo, toggleMemoTask } from './planner-memo';
import { findUploadedMemo, memoFileReference, readPlannerFileMemo, removeEmptyMemoFolder, removePlannerMemoFile, uploadPlannerMemo } from "./planner-file";
import { plannerEntity, withPlannerLock } from "./planner-binding";

export type EditableNote = z.infer<typeof noteSchema> & { courseLocked: boolean; memoBody?: string };
export const patchSchema = z.strictObject({ title: z.string().trim().min(1).optional(), details: z.string().optional(), todoDate: z.iso.datetime().optional(), courseId: z.string().regex(/^[1-9]\d*$/).nullable().optional(), memoStorage: z.enum(["canvas", "file"]).optional() });
export type PlannerNotePatch = z.infer<typeof patchSchema>;
export type EditState = { saving: boolean; uncertain: boolean; message: string; source?: "checklist" };
export type EditResult = { status: 'saved'; note: EditableNote } | { status: 'failed' | 'uncertain' };
export type EditActions = {
  read: (id: string, signal: AbortSignal) => Promise<EditableNote>;
  save: (base: EditableNote, patch: PlannerNotePatch) => Promise<EditResult>;
  saveMemoTask?: (id: string, details: string, offset: number, checked: boolean, memoBody?: string) => Promise<EditResult>;
  recheck: (id: string) => Promise<EditResult>;
  clearFeedback: (id: string) => void;
};
const journalSchema = z.object({
  account: z.string(), requestId: z.uuid(), noteId: z.string().regex(/^[1-9]\d*$/), patch: patchSchema,
  source: z.literal("checklist").optional(),
  fileWork: z.object({
    folder: z.uuid(), previous: z.string().optional(), requestPatch: patchSchema.optional(),
  }).optional(),
});
type Journal = z.infer<typeof journalSchema>;
export function editDraft(note: EditableNote): PlannerDraft {
  const date = note.due.kind === 'known' ? new Date(Date.parse(note.due.at) + 9 * 3600000).toISOString().slice(0, 16) : '';
  return {
    title: note.title, details: note.memoBody ?? readPlannerMemo(note.details), date, courseId: note.courseId ?? '',
    ...(memoFileReference(note.details) ? { memoStorage: "file" as const } : {}),
  };
}
export function deriveNotePatch(base: EditableNote, draft: PlannerDraft): PlannerNotePatch {
  const original = editDraft(base), patch: PlannerNotePatch = {};
  const title = draft.title.trim();
  if (draft.title !== original.title && title !== original.title) {
    if (title.length > PLANNER_TITLE_LIMIT) throw new RangeError('Planner title is too long');
    patch.title = title;
  }
  const storage = draft.memoStorage ?? "canvas";
  if (draft.details !== original.details || storage !== (original.memoStorage ?? "canvas")) {
    patch.details = draft.details;
    if (storage === "file" || original.memoStorage) patch.memoStorage = storage;
  }
  if (draft.courseId !== original.courseId) patch.courseId = draft.courseId || null;
  if (draft.date !== original.date) patch.todoDate = koreaInput(draft.date);
  return patchSchema.parse(patch);
}
const field = (note: EditableNote, key: string) => key === 'todoDate' ? note.due.kind === 'known' ? note.due.at : JSON.stringify(note.due) : note[key as 'title' | 'details' | 'courseId'];
const matches = (note: EditableNote, patch: PlannerNotePatch) => Object.entries(patch).every(([key, value]) => field(note, key) === value);

function unsavedMessage(record: Journal, actual: EditableNote): string {
  if (record.source === "checklist")
    return "체크가 저장되지 않았습니다. 최신 내용을 확인하고 다시 체크해 주세요.";
  const { patch } = record;
  if (patch.details === undefined || patch.memoStorage === "file" || actual.details === patch.details)
    return "변경사항을 저장하지 못했습니다. 입력한 내용은 유지됩니다.";
  return "메모를 저장하지 못했습니다. 다시 시도하거나 ‘개인 파일 (.md)’로 바꿔 저장해 보세요.";
}

export function startPlannerEditing(user: CurrentUser, signal: AbortSignal, publish: (states: Record<string, EditState>) => void, session: { acquire: (id: string) => void; release: (id: string) => void; updateContent: (note: EditableNote) => void; removeContent?: (id: string) => void }, fatal: () => void) {
  let account = '', ready = false;
  const states: Record<string, EditState> = {}, pending = new Map<string, Journal>();
  const emit = () => { if (!signal.aborted) publish({ ...states }); };
  const key = (id: string) => `plannerEdit:${account}:${id}`;
  const status = (id: string, saving: boolean, uncertain: boolean, message: string, source?: EditState["source"]) => {
    states[id] = { saving, uncertain, message, ...(source ? { source } : {}) };
    emit();
  };
  const verify = async (requestSignal: AbortSignal) => { const current = await getCurrentUser(requestSignal); requestSignal.throwIfAborted(); if (current.id !== user.id || current.loginId !== user.loginId) throw new LmsRequestError('ACCOUNT_CHANGED'); };
  const parse = (data: unknown, id: string): EditableNote => {
    const note = noteSchema.parse(data);
    if (note.userId !== user.id) throw new LmsRequestError('ACCOUNT_CHANGED');
    if (note.id !== id) throw new LmsRequestError('INVALID_RESPONSE');
    if (note.workflowState === 'deleted') throw new LmsRequestError('REQUEST_FAILED', 404);
    const source = data as Record<string, unknown>;
    return { ...note, courseLocked: source.linked_object_type != null || source.linked_object_id != null };
  };
  const read = async (id: string, localSignal: AbortSignal): Promise<EditableNote> => {
    if (!/^[1-9]\d*$/.test(id)) throw new LmsRequestError('INVALID_RESPONSE');
    const requestSignal = AbortSignal.any([signal, localSignal]);
    let data: unknown, failure: unknown;
    const path = `/api/v1/planner_notes/${id}`;
    try { const page = await getJsonPage(path, requestSignal); canvasPageUrl(page.url, 'https://canvas.ssu.ac.kr', path); data = page.data; } catch (error) { failure = error; }
    await verify(requestSignal);
    if (failure instanceof LmsRequestError && failure.code === 'AUTH_REQUIRED') throw new LmsRequestError('REQUEST_FAILED', failure.status);
    if (failure) throw failure;
    return parse(data, id);
  };
  const readIfPresent = async (id: string) => {
    try { return await read(id, signal); }
    catch (error) {
      if (error instanceof LmsRequestError && error.status === 404) return null;
      throw error;
    }
  };
  const failure = (error: unknown, id: string, uncertain: boolean, source?: EditState["source"]) => {
    if (error instanceof LmsRequestError && error.status === 404) session.removeContent?.(id);
    if (error instanceof LmsRequestError && ['ACCOUNT_CHANGED', 'AUTH_REQUIRED'].includes(error.code)) fatal();
    status(id, false, uncertain, error instanceof LmsRequestError && error.status === 404 ? '이 개인 할 일을 찾을 수 없습니다. 수정은 중단됩니다.' : uncertain ? '수정 결과 확인 필요 · 다시 확인해 주세요.' : '수정 정보를 확인하지 못했습니다. 다시 시도해 주세요.', source);
  };
  const initialized = (async () => {
    try {
      account = await accountKey(user.id);
      const values = await readPlannerJournal(signal);
      for (const [name, value] of Object.entries(values)) if (name.startsWith(`plannerEdit:${account}:`)) {
        const record = journalSchema.parse(value);
        if (record.account !== account || name !== key(record.requestId)) throw new Error('INVALID_JOURNAL');
        pending.set(record.requestId, record); status(record.noteId, false, true, '수정 결과 확인 필요 · 다시 확인해 주세요.', record.source);
      }
      ready = true;
    } catch { status('_storage', false, true, '수정 요청 기록을 읽지 못했습니다. 새로고침으로 다시 확인해 주세요.'); }
  })();
  const finish = async (id: string) => { for (const [requestId, record] of pending) if (record.noteId === id) { await browser.storage.local.remove(key(requestId)); pending.delete(requestId); } };
  const remember = async (record: Journal) => {
    await browser.storage.local.set({ [key(record.requestId)]: record });
    pending.set(record.requestId, record);
  };
  const withFileLock = async <T>(id: string, work: () => Promise<T>) =>
    withPlannerLock(user.id + ":" + sourceKey(await plannerEntity(id, signal)), work);
  const uploaded = async (record: Journal) => {
    const work = record.fileWork;
    if (!work || record.patch.memoStorage !== "file") return undefined;
    const details = work.requestPatch?.details;
    return details && memoFileReference(details) ? details : findUploadedMemo(user, work.folder, record.requestId, signal);
  };
  const reconcile = async (actual: EditableNote | null, record: Journal) => {
    if (!record.fileWork) return !!actual && matches(actual, record.patch);
    const work = record.fileWork;
    const saved = !!actual && !!work.requestPatch && matches(actual, work.requestPatch);
    const next = await uploaded(record);
    if (actual && work.previous && work.previous !== actual.details && work.requestPatch?.details === actual.details) {
      await removePlannerMemoFile(user, work.previous, signal);
      if (!memoFileReference(actual.details)) await removeEmptyMemoFolder(user, work.folder, signal);
    }
    if (next && next !== actual?.details)
      await removePlannerMemoFile(user, next, signal, !work.previous);
    if (!next && !work.previous) await removeEmptyMemoFolder(user, work.folder, signal);
    return saved;
  };
  async function persist(id: string, patch: PlannerNotePatch, validate?: () => void, expectedDetails?: string, expectedBody?: string): Promise<EditResult> {
      await initialized; if (!ready || signal.aborted || states[id]?.saving || states[id]?.uncertain) return { status: 'failed' };
      const source = expectedDetails === undefined ? undefined : "checklist";
      session.acquire(id); status(id, true, false, '', source);
      let sent = false;
      const record: Journal = { account, requestId: crypto.randomUUID(), noteId: id, patch, ...(source ? { source } : {}) };
      try {
        const latest = await read(id, signal);
        const previous = memoFileReference(latest.details);
        if (expectedDetails !== undefined && (latest.details !== expectedDetails ||
          (previous && (await readPlannerFileMemo(user, previous, signal)).body !== expectedBody))) {
          session.updateContent(latest);
          status(id, false, false, '메모가 다른 곳에서 바뀌었습니다. 내용을 확인하고 다시 체크해 주세요.', source);
          return { status: 'failed' };
        }
        if (patch.courseId !== undefined && latest.courseLocked) throw new LmsRequestError('INVALID_RESPONSE');
        validate?.();
        const { memoStorage, ...requestPatch } = patch;
        if (requestPatch.details !== undefined && (memoStorage === "file" || previous)) {
          const folder = previous?.folder ?? record.requestId;
          record.fileWork = { folder, ...(previous ? { previous: latest.details } : {}) };
          await remember(record);
          if (memoStorage === "file")
            requestPatch.details = await uploadPlannerMemo(user, folder, record.requestId, requestPatch.details, signal);
          record.fileWork.requestPatch = requestPatch;
        }
        await remember(record);
        signal.throwIfAborted(); validate?.(); sent = true;
        const result = parse(await patchPlannerNote(id, requestPatch, signal), id);
        await verify(signal); if (!matches(result, requestPatch)) throw new LmsRequestError('INVALID_RESPONSE');
        if (record.fileWork) await reconcile(result, record);
        await finish(id); signal.throwIfAborted(); session.updateContent(result); status(id, false, false, '');
        return { status: 'saved', note: result };
      } catch (error) {
        if (!signal.aborted && (sent || record.fileWork)) {
          try {
            const actual = await readIfPresent(id), saved = await reconcile(actual, record);
            await finish(id);
            if (!actual) { failure(new LmsRequestError("REQUEST_FAILED", 404), id, false, source); return { status: 'failed' }; }
            session.updateContent(actual);
            if (saved) { status(id, false, false, ''); return { status: 'saved', note: actual }; }
            status(id, false, false, unsavedMessage(record, actual), source);
            return { status: 'failed' };
          } catch (checkError) { error = checkError; }
        }
        if (error instanceof LmsRequestError && error.status === 404 && !record.fileWork) { await finish(id); failure(error, id, false, source); return { status: 'failed' }; }
        const uncertain = sent || !!record.fileWork;
        if (!uncertain) await finish(id).catch(() => {});
        failure(error, id, uncertain, source); return { status: uncertain ? 'uncertain' : 'failed' };
      } finally { session.release(id); }
  }
  return {
    async read(id: string, localSignal: AbortSignal) {
      await initialized;
      if (!ready) throw new Error('STORAGE_FAILED');
      let note: EditableNote;
      try { note = await read(id, localSignal); } catch (error) { if (!signal.aborted && !localSignal.aborted) failure(error, id, !!states[id]?.uncertain, states[id]?.uncertain ? states[id]?.source : undefined); throw error; }
      const ref = memoFileReference(note.details);
      if (ref) {
        const memo = await readPlannerFileMemo(user, ref, AbortSignal.any([localSignal, signal]));
        return { ...note, memoBody: memo.body };
      }
      return note;
    },
    async save(base: EditableNote, input: PlannerNotePatch, validate?: () => void): Promise<EditResult> {
      const patch = patchSchema.parse(input);
      if (patch.title !== undefined && patch.title.length > PLANNER_TITLE_LIMIT)
        throw new RangeError('Planner title is too long');
      if (Object.keys(patch).length) {
        const save = () => persist(base.id, patch, validate);
        return patch.memoStorage || memoFileReference(base.details) ? withFileLock(base.id, save) : save();
      }
      await initialized;
      return ready && !signal.aborted && !states[base.id]?.saving && !states[base.id]?.uncertain
        ? { status: 'saved', note: base } : { status: 'failed' };
    },
    async saveMemoTask(id: string, details: string, offset: number, checked: boolean, memoBody?: string): Promise<EditResult> {
      const file = memoFileReference(details);
      if (file && memoBody === undefined) return { status: 'failed' };
      const body = memoBody ?? readPlannerMemo(details);
      const updated = toggleMemoTask(body, offset, checked);
      if (updated === body) return { status: 'failed' };
      if (file) return withFileLock(id, () => persist(id, { details: updated, memoStorage: "file" }, undefined, details, body));
      return persist(id, { details: details.slice(0, details.length - body.length) + updated }, undefined, details);
    },
    async recheck(id: string): Promise<EditResult> {
      await initialized;
      const records = [...pending.values()].filter(r => r.noteId === id);
      const source = states[id]?.source;
      const check = async (): Promise<EditResult> => {
        if (!ready || signal.aborted || states[id]?.saving) return { status: 'failed' };
        session.acquire(id); status(id, true, true, '', source);
        try {
          const actual = await readIfPresent(id);
          const results = await Promise.all(records.map(record => reconcile(actual, record)));
          const unsaved = records[results.indexOf(false)];
          await finish(id);
          signal.throwIfAborted();
          if (!actual) { failure(new LmsRequestError("REQUEST_FAILED", 404), id, false, source); return { status: 'failed' }; }
          session.updateContent(actual);
          status(id, false, false, unsaved ? unsavedMessage(unsaved, actual) : '', unsaved?.source);
          return unsaved ? { status: 'failed' } : { status: 'saved', note: actual };
        } catch (error) { failure(error, id, true, source); return { status: 'uncertain' }; }
        finally { session.release(id); }
      };
      return records.some(record => record.fileWork) ? withFileLock(id, check) : check();
    },
    clearFeedback(id: string) {
      const state = states[id];
      if (!state?.message || state.saving || state.uncertain || state.source === "checklist") return;
      delete states[id];
      emit();
    },
  };
}
