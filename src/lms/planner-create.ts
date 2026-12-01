import {readPlannerJournal} from './planner-journal';
import { z } from 'zod';
import { browser } from 'wxt/browser';
import { accountKey } from '../personal/model';
import { getJson, LmsRequestError, requestPlannerNote } from './client';
import { getCurrentUser, type CurrentUser } from './current-user';
import { getPlannerNotes, noteSchema, PLANNER_TITLE_LIMIT, type PlannerNote } from './planner';
import { findUploadedMemo, removeEmptyMemoFolder, removePlannerMemoFile, uploadPlannerMemo } from "./planner-file";

export const plannerInputSchema = z.strictObject({ title: z.string().trim().min(1), details: z.string(), todoDate: z.iso.datetime(), courseId: z.string().regex(/^[1-9]\d*$/).nullable(), memoStorage: z.literal("file").optional() });
export type PlannerNoteInput = z.infer<typeof plannerInputSchema>;
const journalSchema = z.object({ requestId: z.uuid(), account: z.string(), input: plannerInputSchema, stage: z.enum(['uploading', 'sending', 'uncertain', 'confirmed', 'dismissed', 'memo-recovery']), noteId: z.string().regex(/^[1-9]\d*$/).optional(), fileDetails: z.string().optional() });
type Journal = z.infer<typeof journalSchema>;
export type CreationState = { ready: boolean; saving: boolean; unresolved: Journal[]; reviewed: boolean; message: string; memoRecovery?: Record<string, string> };
export function koreaToday(now = new Date()) {
  return new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now) + 'T23:59';
}
export function koreaInput(value: string) {
  if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(value)) throw new Error('예정 일시를 입력해 주세요.');
  const date = new Date(value + ':00+09:00');
  if (!Number.isFinite(date.valueOf()) || new Date(date.valueOf() + 9 * 3600000).toISOString().slice(0, 16) !== value) throw new Error('예정 일시를 확인해 주세요.');
  return date.toISOString();
}
export function startPlannerCreation(user: CurrentUser, signal: AbortSignal, publish: (state: CreationState) => void, accept: (note: PlannerNote) => void, lock: (value: boolean) => void, fatal: () => void) {
  let state: CreationState = { ready: false, saving: false, unresolved: [], reviewed: false, message: '' };
  const recoveries = new Map<string, Journal>();
  let account = '';
  const key = (id: string) => `plannerCreate:${account}:${id}`;
  const emit = () => {
    if (!signal.aborted) publish({
      ...state,
      unresolved: [...state.unresolved],
      memoRecovery: Object.fromEntries([...recoveries].map(([id, r]) => [id, r.input.details])),
    });
  };
  const verify = async () => { const current = await getCurrentUser(signal); signal.throwIfAborted(); if (current.id !== user.id || current.loginId !== user.loginId) throw new LmsRequestError('ACCOUNT_CHANGED'); };
  const parse = (data: unknown): PlannerNote => {
    const note = noteSchema.parse(data);
    if (note.userId !== user.id) throw new LmsRequestError('ACCOUNT_CHANGED');
    if (note.workflowState !== 'active' || note.due.kind !== 'known') throw new LmsRequestError('INVALID_RESPONSE');
    return { ...note, markedComplete: false, override: null };
  };
  const persist = async (record: Journal) => { await browser.storage.local.set({ [key(record.requestId)]: record }); };
  const confirm = async (record: Journal, note: PlannerNote) => {
    const mismatch = note.details !== (record.fileDetails ?? record.input.details);
    if (mismatch && record.fileDetails)
      await removePlannerMemoFile(user, record.fileDetails, signal, true);
    const confirmed: Journal = { ...record, stage: mismatch ? 'memo-recovery' : 'confirmed' };
    await persist(confirmed);
    signal.throwIfAborted();
    if (mismatch) recoveries.set(note.id, confirmed);
    else await browser.storage.local.remove(key(record.requestId)).catch(() => {});
    state.unresolved = state.unresolved.filter(r => r.requestId !== record.requestId);
    accept(note);
    return mismatch;
  };
  const failed = (error: unknown) => {
    if (error instanceof LmsRequestError && ['AUTH_REQUIRED', 'ACCOUNT_CHANGED'].includes(error.code)) fatal();
  };
  const initialized = (async () => {
    try {
      account = await accountKey(user.id);
      const values = await readPlannerJournal(signal);
      for (const [name, value] of Object.entries(values)) {
        if (!name.startsWith(`plannerCreate:${account}:`)) continue;
        const record = journalSchema.parse(value);
        if (record.account !== account || name !== key(record.requestId)) throw new Error('INVALID_JOURNAL');
        if (record.stage === 'uploading' || record.stage === 'sending' || record.stage === 'uncertain') state.unresolved.push(record);
        if (record.stage === 'memo-recovery' && record.noteId) recoveries.set(record.noteId, record);
      }
      state.ready = true;
    } catch { state.message = '추가 요청 기록을 읽지 못했습니다. 새로고침으로 다시 확인해 주세요.'; }
    emit();
  })();
  return {
    async submit(input: PlannerNoteInput, retry = false, validateContext: () => void = () => {}): Promise<boolean> {
      if (!state.ready || state.saving || signal.aborted || state.unresolved.length && (!retry || !state.reviewed || state.unresolved.some(r => r.noteId))) return false;
      const parsed = plannerInputSchema.parse(input);
      if (parsed.title.length > PLANNER_TITLE_LIMIT) throw new RangeError('Planner title is too long');
      state.saving = true; state.message = ''; lock(true); emit();
      let sent = false, uploadStarted = false;
      const record: Journal = { requestId: crypto.randomUUID(), account, input: parsed, stage: parsed.memoStorage ? 'uploading' : 'sending' };
      try {
        await verify();
        validateContext();
        if (retry) for (const old of state.unresolved) {
          if (old.fileDetails) await removePlannerMemoFile(user, old.fileDetails, signal, true);
          await persist({ ...old, stage: 'dismissed' });
        }
        state.unresolved = [];
        await persist(record); signal.throwIfAborted();
        if (parsed.memoStorage) {
          uploadStarted = true;
          record.fileDetails = await uploadPlannerMemo(user, record.requestId, record.requestId, parsed.details, signal);
          record.stage = 'sending';
          await persist(record);
        }
        validateContext();
        sent = true;
        const data = await requestPlannerNote({ ...parsed, details: record.fileDetails ?? parsed.details }, signal);
        const note = parse(data); record.noteId = note.id;
        // Keep the ID before the final profile check: a later auth/storage failure must not repeat POST.
        await persist({ ...record, stage: 'uncertain' });
        await verify();
        await confirm(record, note);
        return true;
      } catch (error) {
        if (!sent && !uploadStarted) await browser.storage.local.remove(key(record.requestId)).catch(() => {});
        if (!sent && uploadStarted) state.unresolved = [record];
        if (sent) { record.stage = 'uncertain'; state.unresolved = [record]; await persist(record).catch(() => {}); }
        state.reviewed = false;
        state.message = parsed.memoStorage && !sent
          ? '개인 파일 저장을 완료하지 못했습니다. 파일과 할 일의 상태를 다시 확인해 주세요.'
          : '저장하지 못했습니다. 연결과 입력을 확인한 뒤 다시 시도해 주세요.';
        if (sent) state.message = '추가 결과 확인 필요 · 목록을 확인하기 전에는 다시 추가하지 않습니다.';
        failed(error); return false;
      } finally { state.saving = false; lock(false); emit(); }
    },
    async recheck() {
      await initialized;
      if (!state.ready || state.saving || signal.aborted) return;
      state.saving = true; state.message = ''; lock(true); emit();
      try {
        await verify();
        let memoMismatch = false;
        for (const record of state.unresolved.filter(r => r.noteId)) {
          const note = parse(await getJson(`/api/v1/planner_notes/${record.noteId}`, signal));
          if (note.id !== record.noteId) throw new LmsRequestError('INVALID_RESPONSE');
          await verify();
          if (await confirm(record, note)) memoMismatch = true;
        }
        const result = await getPlannerNotes(user, signal); await verify();
        if (result.invalidItems) throw new LmsRequestError('INVALID_RESPONSE');
        for (const record of [...state.unresolved]) {
          if (!record.input.memoStorage || record.noteId) continue;
          const details = record.fileDetails ?? await findUploadedMemo(user, record.requestId, record.requestId, signal);
          const matches = details ? result.items.filter(note => note.details === details) : [];
          if (matches.length > 1) throw new LmsRequestError("STORAGE_CONFLICT");
          if (matches[0]) await confirm({ ...record, fileDetails: details }, matches[0]);
          else if (record.stage === 'uploading') {
            if (details) await removePlannerMemoFile(user, details, signal, true);
            else await removeEmptyMemoFolder(user, record.requestId, signal);
            await browser.storage.local.remove(key(record.requestId));
            state.unresolved = state.unresolved.filter(r => r.requestId !== record.requestId);
          }
        }
        result.items.forEach(accept);
        state.reviewed = true;
        state.message = memoMismatch ? '할 일은 추가됐지만 메모가 입력과 다릅니다. 추가된 할 일에서 내용을 확인해 주세요.'
          : state.unresolved.length ? '목록을 다시 확인했습니다. 이미 추가된 항목이 있는지 확인해 주세요. 새로 추가하면 중복될 수 있습니다.' : '추가 결과를 확인했습니다.';
      } catch (error) { state.reviewed = false; state.message = '목록을 다시 확인하지 못했습니다.'; failed(error); }
      finally { state.saving = false; lock(false); emit(); }
    },
    async clearMemoRecovery(id: string) {
      await initialized;
      signal.throwIfAborted();
      const record = recoveries.get(id);
      if (!record) return;
      await browser.storage.local.remove(key(record.requestId));
      recoveries.delete(id);
      emit();
    },
  };
}
