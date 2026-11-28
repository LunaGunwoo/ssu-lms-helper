import {readPlannerJournal} from './planner-journal';
import { z } from 'zod';
import { browser } from 'wxt/browser';
import { accountKey } from '../personal/model';
import { canvasPageUrl, getJsonPage, LmsRequestError, patchPlannerNote } from './client';
import { getCurrentUser, type CurrentUser } from './current-user';
import { noteSchema, PLANNER_TITLE_LIMIT } from './planner';
import { koreaInput } from './planner-create';
import type { PlannerDraft } from '../ui/planner-form';
import { readPlannerMemo, toggleMemoTask } from './planner-memo';

export type EditableNote = z.infer<typeof noteSchema> & { courseLocked: boolean };
export const patchSchema = z.strictObject({ title: z.string().trim().min(1).optional(), details: z.string().optional(), todoDate: z.iso.datetime().optional(), courseId: z.string().regex(/^[1-9]\d*$/).nullable().optional() });
export type PlannerNotePatch = z.infer<typeof patchSchema>;
export type EditState = { saving: boolean; uncertain: boolean; message: string };
export type EditResult = { status: 'saved'; note: EditableNote } | { status: 'failed' | 'uncertain' };
export type EditActions = {
  read: (id: string, signal: AbortSignal) => Promise<EditableNote>;
  save: (base: EditableNote, patch: PlannerNotePatch) => Promise<EditResult>;
  saveMemoTask?: (id: string, details: string, offset: number, checked: boolean) => Promise<EditResult>;
  recheck: (id: string) => Promise<EditResult>;
};
const journalSchema = z.object({ account: z.string(), requestId: z.uuid(), noteId: z.string().regex(/^[1-9]\d*$/), patch: patchSchema });
type Journal = z.infer<typeof journalSchema>;
export function editDraft(note: EditableNote): PlannerDraft {
  const date = note.due.kind === 'known' ? new Date(Date.parse(note.due.at) + 9 * 3600000).toISOString().slice(0, 16) : '';
  return { title: note.title, details: readPlannerMemo(note.details), date, courseId: note.courseId ?? '' };
}
export function deriveNotePatch(base: EditableNote, draft: PlannerDraft): PlannerNotePatch {
  const original = editDraft(base), patch: PlannerNotePatch = {};
  const title = draft.title.trim();
  if (draft.title !== original.title && title !== original.title) {
    if (title.length > PLANNER_TITLE_LIMIT) throw new RangeError('Planner title is too long');
    patch.title = title;
  }
  if (draft.details !== original.details) patch.details = draft.details;
  if (draft.courseId !== original.courseId) patch.courseId = draft.courseId || null;
  if (draft.date !== original.date) patch.todoDate = koreaInput(draft.date);
  return patchSchema.parse(patch);
}
const field = (note: EditableNote, key: string) => key === 'todoDate' ? note.due.kind === 'known' ? note.due.at : JSON.stringify(note.due) : note[key as 'title' | 'details' | 'courseId'];
const matches = (note: EditableNote, patch: PlannerNotePatch) => Object.entries(patch).every(([key, value]) => field(note, key) === value);

export function startPlannerEditing(user: CurrentUser, signal: AbortSignal, publish: (states: Record<string, EditState>) => void, session: { acquire: (id: string) => void; release: (id: string) => void; updateContent: (note: EditableNote) => void; removeContent?: (id: string) => void }, fatal: () => void) {
  let account = '', ready = false;
  const states: Record<string, EditState> = {}, pending = new Map<string, Journal>();
  const emit = () => { if (!signal.aborted) publish({ ...states }); };
  const key = (id: string) => `plannerEdit:${account}:${id}`;
  const status = (id: string, saving: boolean, uncertain: boolean, message: string) => { states[id] = { saving, uncertain, message }; emit(); };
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
  const failure = (error: unknown, id: string, uncertain: boolean) => {
    if (error instanceof LmsRequestError && error.status === 404) session.removeContent?.(id);
    if (error instanceof LmsRequestError && ['ACCOUNT_CHANGED', 'AUTH_REQUIRED'].includes(error.code)) fatal();
    status(id, false, uncertain, error instanceof LmsRequestError && error.status === 404 ? '이 개인 할 일을 찾을 수 없습니다. 수정은 중단됩니다.' : uncertain ? '수정 결과 확인 필요 · 다시 확인해 주세요.' : '수정 정보를 확인하지 못했습니다. 다시 시도해 주세요.');
  };
  const initialized = (async () => {
    try {
      account = await accountKey(user.id);
      const values = await readPlannerJournal(signal);
      for (const [name, value] of Object.entries(values)) if (name.startsWith(`plannerEdit:${account}:`)) {
        const record = journalSchema.parse(value);
        if (record.account !== account || name !== key(record.requestId)) throw new Error('INVALID_JOURNAL');
        pending.set(record.requestId, record); status(record.noteId, false, true, '수정 결과 확인 필요 · 다시 확인해 주세요.');
      }
      ready = true;
    } catch { status('_storage', false, true, '수정 요청 기록을 읽지 못했습니다. 새로고침으로 다시 확인해 주세요.'); }
  })();
  const finish = async (id: string) => { for (const [requestId, record] of pending) if (record.noteId === id) { await browser.storage.local.remove(key(requestId)); pending.delete(requestId); } };
  async function persist(id: string, patch: PlannerNotePatch, validate?: () => void, expectedDetails?: string): Promise<EditResult> {
      await initialized; if (!ready || signal.aborted || states[id]?.saving || states[id]?.uncertain) return { status: 'failed' };
      session.acquire(id); status(id, true, false, '');
      let sent = false;
      const record: Journal = { account, requestId: crypto.randomUUID(), noteId: id, patch };
      try {
        const latest = await read(id, signal);
        if (expectedDetails !== undefined && latest.details !== expectedDetails) {
          session.updateContent(latest);
          status(id, false, false, '메모가 다른 곳에서 바뀌었습니다. 내용을 확인하고 다시 체크해 주세요.');
          return { status: 'failed' };
        }
        if (patch.courseId !== undefined && latest.courseLocked) throw new LmsRequestError('INVALID_RESPONSE');
        validate?.();
        await browser.storage.local.set({ [key(record.requestId)]: record }); pending.set(record.requestId, record);
        signal.throwIfAborted(); validate?.(); sent = true;
        const result = parse(await patchPlannerNote(id, patch, signal), id);
        await verify(signal); if (!matches(result, patch)) throw new LmsRequestError('INVALID_RESPONSE');
        await finish(id); signal.throwIfAborted(); session.updateContent(result); status(id, false, false, '');
        return { status: 'saved', note: result };
      } catch (error) {
        if (!signal.aborted && sent) {
          try {
            const actual = await read(id, signal); await finish(id); session.updateContent(actual);
            if (matches(actual, patch)) { status(id, false, false, ''); return { status: 'saved', note: actual }; }
            status(id, false, false, expectedDetails === undefined
              ? '변경사항을 저장하지 못했습니다. 입력한 내용은 유지됩니다.'
              : '체크가 저장되지 않았습니다. 최신 내용을 확인하고 다시 체크해 주세요.'); return { status: 'failed' };
          } catch (checkError) { error = checkError; }
        }
        if (error instanceof LmsRequestError && error.status === 404) { await finish(id); failure(error, id, false); return { status: 'failed' }; }
        if (!sent) await finish(id).catch(() => {});
        failure(error, id, sent); return { status: sent ? 'uncertain' : 'failed' };
      } finally { session.release(id); }
  }
  return {
    async read(id: string, localSignal: AbortSignal) { await initialized; if (!ready) throw new Error('STORAGE_FAILED'); try { return await read(id, localSignal); } catch (error) { if (!signal.aborted && !localSignal.aborted) failure(error, id, !!states[id]?.uncertain); throw error; } },
    async save(base: EditableNote, input: PlannerNotePatch, validate?: () => void): Promise<EditResult> {
      const patch = patchSchema.parse(input);
      if (patch.title !== undefined && patch.title.length > PLANNER_TITLE_LIMIT)
        throw new RangeError('Planner title is too long');
      if (Object.keys(patch).length) return persist(base.id, patch, validate);
      await initialized;
      return ready && !signal.aborted && !states[base.id]?.saving && !states[base.id]?.uncertain
        ? { status: 'saved', note: base } : { status: 'failed' };
    },
    async saveMemoTask(id: string, details: string, offset: number, checked: boolean): Promise<EditResult> {
      const body = readPlannerMemo(details);
      const updated = toggleMemoTask(body, offset, checked);
      if (updated === body) return { status: 'failed' };
      return persist(id, { details: details.slice(0, details.length - body.length) + updated }, undefined, details);
    },
    async recheck(id: string): Promise<EditResult> {
      await initialized; if (!ready || signal.aborted || states[id]?.saving) return { status: 'failed' };
      session.acquire(id); status(id, true, true, '');
      try { const actual = await read(id, signal); const records = [...pending.values()].filter(r => r.noteId === id); const saved = records.every(r => matches(actual, r.patch)); await finish(id); signal.throwIfAborted(); session.updateContent(actual); status(id, false, false, saved ? '' : '변경사항을 저장하지 못했습니다. 입력한 내용은 유지됩니다.'); return saved ? { status: 'saved', note: actual } : { status: 'failed' }; }
      catch (error) { if (error instanceof LmsRequestError && error.status === 404) { await finish(id); failure(error, id, false); return { status: 'failed' }; } failure(error, id, true); return { status: 'uncertain' }; }
      finally { session.release(id); }
    },
  };
}
