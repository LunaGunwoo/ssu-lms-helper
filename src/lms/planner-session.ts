import { LmsRequestError } from './client';
import type { CurrentUser } from './current-user';
import { reportPlannerNotes, setPlannerNoteCompletion, type PlannerNote } from './planner';
import type { CollectionReport } from './report';
import type { CheckResult } from '../ui/task-checks';
import { logger } from '../logging';

export function startPlannerSession(user: CurrentUser, signal: AbortSignal, publish: (report: CollectionReport<PlannerNote>) => void) {
  let notes = new Map<string, PlannerNote>();
  let report: CollectionReport<PlannerNote> = { status: 'confirmed', items: [], checkedAt: Date.now() };
  let reading: AbortController | undefined;
  let generation = 0;
  let lastRead = 0;
  const saving = new Set<string>();
  let creating = false;
  const fatal = () => { if (!signal.aborted) publish({ status: 'failed', items: [], checkedAt: Date.now(), fatal: true }); };
  const emit = () => { if (!signal.aborted) publish({ ...report, items: [...notes.values()] }); };
  const cancelRead = () => { generation++; reading?.abort(); reading = undefined; };
  const refresh = async (background = true) => {
    if (signal.aborted || reading || saving.size || creating) return;
    const current = ++generation;
    reading = new AbortController(); lastRead = Date.now();
    const requestSignal = AbortSignal.any([signal, reading.signal]);
    const allowed = await reportPlannerNotes(user, requestSignal, result => {
      if (requestSignal.aborted || current !== generation) return;
      if (result.fatal) { fatal(); return; }
      report = result;
      if (!background || result.status !== 'failed') notes = new Map(result.items.map(note => [note.id, note]));
      emit();
    });
    if (current !== generation || signal.aborted) return;
    reading = undefined;
    if (!allowed) fatal();
  };
  const resume = () => { if (!document.hidden && Date.now() - lastRead >= 30_000) void refresh(); };
  const timer = setInterval(() => { if (!document.hidden) void refresh(); }, 120_000);
  document.addEventListener('visibilitychange', resume); window.addEventListener('focus', resume);
  signal.addEventListener('abort', () => { cancelRead(); clearInterval(timer); document.removeEventListener('visibilitychange', resume); window.removeEventListener('focus', resume); }, { once: true });
  void refresh(false);
  return {
    refresh,
    getNote: (id: string) => notes.get(id),
    acquire(id: string) { if (signal.aborted || saving.has(id)) throw new LmsRequestError('INVALID_RESPONSE'); saving.add(id); cancelRead(); },
    release(id: string) { saving.delete(id); },
    removeContent(id: string) { if (!signal.aborted) { cancelRead(); notes.delete(id); emit(); } },
    updateContent(note: Omit<PlannerNote, 'markedComplete' | 'override'>) { if (!signal.aborted) { const old = notes.get(note.id); notes.set(note.id, { ...note, markedComplete: old?.markedComplete ?? null, override: old?.override ?? null }); emit(); } },
    setCreating(value: boolean) { creating = value; if (value) cancelRead(); },
    accept(note: PlannerNote, replace = false) { if (!signal.aborted && (replace || !notes.has(note.id))) { cancelRead(); notes.set(note.id, note); emit(); } },
    async set(id: string, checked: boolean): Promise<CheckResult> {
      const note = notes.get(id);
      if (signal.aborted || !note || saving.has(id)) throw new LmsRequestError('INVALID_RESPONSE');
      saving.add(id); cancelRead();
      try {
        const saved = await setPlannerNoteCompletion(user, note, checked, signal);
        if (!signal.aborted) { notes.set(id, saved); emit(); }
        return { status: 'saved' };
      } catch (error) {
        if (signal.aborted) return { status: 'uncertain' };
        logger.warn('PLANNER_SAVE', error instanceof LmsRequestError ? error.code : 'REQUEST_FAILED');
        if (error instanceof LmsRequestError && ['AUTH_REQUIRED', 'ACCOUNT_CHANGED'].includes(error.code)) { fatal(); return { status: 'failed' }; }
        // Reconcile only this item: other notes may be saving concurrently.
        let result: CollectionReport<PlannerNote> | undefined;
        const allowed = await reportPlannerNotes(user, signal, value => { result = value; });
        if (signal.aborted) return { status: 'uncertain' };
        if (!allowed || result?.fatal) { fatal(); return { status: 'failed' }; }
        if (result && result.status !== 'failed') {
          const actual = result.items.find(item => item.id === id);
          if (actual) notes.set(id, actual); else notes.delete(id);
          emit();
          if (actual?.markedComplete === checked) return { status: 'saved' };
          if (actual && actual.markedComplete === null) return { status: 'uncertain', message: 'Canvas의 완료 상태를 확인하지 못했습니다.' };
          return { status: 'failed', message: actual ? 'Canvas에 저장하지 못했습니다. 다시 시도해 주세요.' : 'Canvas에서 이 개인 할 일을 찾지 못했습니다.' };
        }
        notes.set(id, { ...note, markedComplete: null }); report = { ...report, status: 'partial' }; emit();
        return { status: 'uncertain', message: '저장 결과 확인 필요 · 다음 조회에서 다시 확인합니다.' };
      } finally {
        saving.delete(id);
        if (!saving.size && !signal.aborted) void refresh();
      }
    },
  };
}
