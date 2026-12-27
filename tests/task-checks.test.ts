import { expect, it, vi } from 'vitest';
import { createTaskChecks, hasSavingChecks, taskCheckState, type CheckCommand, type CheckResult } from '../src/ui/task-checks';
import { emptySection, personalRows, type PanelState, type TaskRow } from '../src/ui/model';

const row: TaskRow = { key: 'assignment:1:2', courseId: '1', termId: '10', courseName: 'Fixture', title: 'Fixture task', type: '과제', href: 'https://canvas.ssu.ac.kr/courses/1/assignments/2', due: { kind: 'none' }, note: '' };
const note: TaskRow = { key: 'planner:3', courseName: '공통', title: 'Fixture note', type: '개인', markedComplete: false, details: '', due: { kind: 'none' }, note: '' };
function setup() {
  let state: PanelState = { busy: false, message: '', assignments: { status: 'confirmed', rows: [row] }, videos: emptySection('confirmed'), planner: { status: 'confirmed', rows: [note] }, personal: { records: [], pending: 0, status: 'saved' } };
  const pending: { command: CheckCommand; resolve: (result: CheckResult) => void; reject: (error: Error) => void }[] = [];
  const save = vi.fn((command: CheckCommand) => new Promise<CheckResult>((resolve, reject) => pending.push({ command, resolve, reject })));
  const checks = createTaskChecks(() => state, save, operations => { state = { ...state, checks: operations }; });
  return { checks, save, pending, state: () => state, update: (next: Partial<PanelState>) => { state = { ...state, ...next }; } };
}
it.each(['과제', '퀴즈'] as const)('requires a fresh check for a new %s redo', async type => {
  const h = setup();
  const original = { ...row, type };
  const save = async (item: TaskRow, checked: boolean) => {
    const saving = h.checks.toggle(item, checked);
    const job = h.pending.at(-1)!;
    h.update({ personal: { records: [job.command.record!], pending: 0, status: 'saved' } });
    job.resolve({ status: 'saved' });
    await saving;
    return job.command.record!;
  };
  await save(original, true);
  const redo = { ...original, redoSubmittedAt: '2026-11-02T01:00:00.000Z' };
  h.update({ assignments: { status: 'confirmed', rows: [redo] } });
  expect(personalRows(h.state()).todo).toContainEqual(redo);
  expect(h.save).toHaveBeenCalledOnce();
  expect(await save(redo, true)).toMatchObject({ redoSubmittedAt: redo.redoSubmittedAt });
  expect(personalRows(h.state()).handled).toEqual([redo]);
  expect(taskCheckState({ ...redo, redoSubmittedAt: '2026-11-03T01:00:00.000Z' }, h.state()).checked).toBe(false);
  const unknown = { ...redo, redoSubmittedAt: null };
  expect(taskCheckState(unknown, h.state()).checked).toBe(true);
  expect(await save(redo, false)).not.toHaveProperty('redoSubmittedAt');
  expect(taskCheckState(unknown, h.state()).checked).toBe(false);
  expect(await save(unknown, true)).toMatchObject({ redoSubmittedAt: null });
  expect(taskCheckState(unknown, h.state()).checked).toBe(true);
});
it('moves all types immediately, rejects a same-tick duplicate and allows different items concurrently', async () => {
  const h = setup();
  const first = h.checks.toggle(row, true); const duplicate = h.checks.toggle(row, false); const second = h.checks.toggle(note, true);
  expect(h.save).toHaveBeenCalledTimes(2); expect(personalRows(h.state()).handled).toHaveLength(2);
  expect(hasSavingChecks(h.state())).toBe(true);
  expect(h.pending[0]!.command.record?.value).toBe('handled'); expect(h.pending[1]!.command.record).toBeUndefined();
  h.update({ personal: { records: [h.pending[0]!.command.record!], pending: 0, status: 'saved' } });
  h.pending[0]!.resolve({ status: 'saved' }); await first; await duplicate;
  expect(taskCheckState(row, h.state()).saving).toBe(false); expect(taskCheckState(note, h.state()).saving).toBe(true);
  h.update({ planner: { status: 'confirmed', rows: [{ ...note, markedComplete: true }] } });
  h.pending[1]!.resolve({ status: 'saved' }); await second;
  expect(hasSavingChecks(h.state())).toBe(false);
  const restore = h.checks.toggle(note, false);
  expect(personalRows(h.state()).todo.map(row => row.key)).toContain(note.key);
  h.pending[2]!.reject(new Error('fixture failure')); await restore;
  expect(taskCheckState(note, h.state())).toMatchObject({ checked: true, saving: false, message: expect.stringContaining('저장하지 못했습니다') });
});
it('retains a local source save on remote failure and ignores results after session clearing', async () => {
  const h = setup(); const saving = h.checks.toggle(row, true);
  h.update({ personal: { records: [h.pending[0]!.command.record!], pending: 1, status: 'failed' } });
  h.pending[0]!.resolve({ status: 'local', message: 'LMS 저장 대기' }); await saving;
  expect(taskCheckState(row, h.state())).toMatchObject({ checked: true, saving: false, message: 'LMS 저장 대기' });
  const next = h.checks.toggle(note, true); h.checks.clear(); h.pending[1]!.reject(new Error('late failure')); await next;
  expect(h.state().checks).toEqual({});
});
it('uses backend progress to lock only queued source items, and blocks unknown personal completion', async () => {
  const h = setup(); h.update({ planner: { status: 'partial', rows: [{ ...note, markedComplete: null }] }, personal: { records: [], pending: 1, status: 'pending', itemStates: [{ key: row.key, mutationId: 'fixture', status: 'saving' }] } });
  await h.checks.toggle(row, true); await h.checks.toggle({ ...note, markedComplete: null }, true);
  expect(h.save).not.toHaveBeenCalled(); expect(hasSavingChecks(h.state())).toBe(true);
  expect(taskCheckState(note, h.state()).saving).toBe(false);
});

it('blocks completion during editing or uncertain recovery without locking other items', async () => {
  const h = setup();
  h.update({ edits: { '3': { saving: true, uncertain: false, message: '' } } });
  await h.checks.toggle(note, true);
  expect(h.save).not.toHaveBeenCalled(); expect(hasSavingChecks(h.state())).toBe(true);
  expect(taskCheckState(row, h.state()).saving).toBe(false);
  h.update({ edits: { '3': { saving: false, uncertain: true, message: 'Check result' } } });
  await h.checks.toggle(note, true);
  expect(h.save).not.toHaveBeenCalled(); expect(taskCheckState(note, h.state()).disabled).toBe(true);
  h.update({ edits: {}, deletions: { '3': { saving: true, uncertain: false, message: '' } } });
  await h.checks.toggle(note, true); expect(h.save).not.toHaveBeenCalled();
  expect(hasSavingChecks(h.state())).toBe(true); expect(taskCheckState(row, h.state()).saving).toBe(false);
});
