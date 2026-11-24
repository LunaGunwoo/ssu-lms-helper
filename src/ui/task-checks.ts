import { snapshotSchema, type PersonalRecord } from '../personal/model';
import type { PanelState, TaskRow } from './model';

export type CheckOperation = { row: TaskRow; checked?: boolean; status: 'saving' | 'failed' | 'uncertain'; message?: string };
export type CheckOperations = Readonly<Record<string, CheckOperation>>;
export type CheckResult = { status: 'saved' | 'local' | 'failed' | 'uncertain'; message?: string };
export type CheckCommand = { row: TaskRow; checked: boolean; record?: PersonalRecord };

export function taskCheckState(row: TaskRow, state: PanelState) {
  const editing = row.type === '개인' ? state.edits?.[row.key.slice(8)] : undefined;
  const deletion = row.type === '개인' ? state.deletions?.[row.key.slice(8)] : undefined;
  const restoring = row.type === '개인' ? Object.values(state.restorations ?? {}).find(r => r.noteId === row.key.slice(8)) : undefined;
  const operation = state.checks?.[row.key];
  const source = row.type === '개인' ? undefined : state.personal?.itemStates?.find(item => item.key === row.key);
  const current = row.type === '개인' ? state.planner?.rows.find(item => item.key === row.key) ?? row : row;
  const checked = operation?.checked ?? (current.type === '개인' ? current.markedComplete : state.personal?.records.some(record => record.snapshot.key === row.key && record.value === 'handled') ?? false);
  return { checked, disabled: !!restoring?.uncertain || !!editing?.uncertain || !!deletion?.uncertain, saving: restoring?.saving || deletion?.saving || editing?.saving || operation?.status === 'saving' || source?.status === 'saving',
    message: (deletion?.message || editing?.message || operation?.message) ?? (source?.status === 'uncertain' ? '저장 결과 확인 필요' : source?.status === 'failed' ? '이 기기에 저장됨 · LMS 저장 대기' : '') };
}
export function hasSavingChecks(state: PanelState) {
  return Object.values(state.restorations ?? {}).some(item => item.saving) || Object.values(state.deletions ?? {}).some(item => item.saving) || Object.values(state.edits ?? {}).some(edit => edit.saving) || Object.values(state.checks ?? {}).some(item => item.status === 'saving') || !!state.personal?.itemStates?.some(item => item.status === 'saving');
}

// One controller per account session. Both storage paths share the same interaction rules.
export function createTaskChecks(getState: () => PanelState, save: (command: CheckCommand) => Promise<CheckResult>, publish: (checks: CheckOperations) => void) {
  let operations: Record<string, CheckOperation> = {};
  let generation = 0;
  const update = () => publish({ ...operations });
  return {
    clear() { generation++; operations = {}; update(); },
    clearErrors(keys: string[]) {
      let changed = false;
      for (const key of keys) if (operations[key] && operations[key]!.status !== 'saving') { delete operations[key]; changed = true; }
      if (changed) update();
    },
    async toggle(row: TaskRow, checked: boolean) {
      const state = getState();
      if (operations[row.key]?.status === 'saving' || taskCheckState(row, state).saving || taskCheckState(row, state).checked === null || taskCheckState(row, state).disabled) return;
      const current = generation;
      operations[row.key] = { row, checked, status: 'saving' }; update();
      try {
        let record: PersonalRecord | undefined;
        if (row.type !== '개인') {
          const snapshot = snapshotSchema.parse({ key: row.key, courseId: row.courseId, termId: row.termId, courseName: row.courseName, title: row.title, type: row.type, due: row.due });
          record = { schemaVersion: 1, value: checked ? 'handled' : 'none', mutationId: crypto.randomUUID(), updatedAt: new Date().toISOString(), snapshot };
        }
        const result = await save({ row, checked, ...(record ? { record } : {}) });
        if (generation !== current) return;
        if (result.status === 'saved') delete operations[row.key];
        else operations[row.key] = { row, status: result.status === 'uncertain' ? 'uncertain' : 'failed', message: result.message ?? '저장 결과를 확인하지 못했습니다.' };
      } catch {
        if (generation !== current) return;
        operations[row.key] = { row, status: 'failed', message: '저장하지 못했습니다. 다시 시도해 주세요.' };
      }
      update();
    },
  };
}
