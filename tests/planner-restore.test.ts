// @vitest-environment happy-dom
import { beforeEach, afterEach, expect, it, vi } from 'vitest';
const storage = vi.hoisted(() => ({ get: vi.fn(), set: vi.fn(), remove: vi.fn() }));
vi.mock('wxt/browser', () => ({ browser: { storage: { local: storage } } }));
vi.mock('../src/lms/current-user', () => ({ getCurrentUser: vi.fn() }));
vi.mock('../src/lms/client', async (original) => ({ ...await original<typeof import('../src/lms/client')>(), requestPlannerArchive: vi.fn(), requestPlannerArchiveBody: vi.fn(), requestTrashCollection: vi.fn(), requestPlannerNote: vi.fn(), deleteExpiredArchive: vi.fn(), requestPlannerNoteOverride: vi.fn(), getJson: vi.fn() }));
vi.mock('../src/lms/planner', async (original) => ({ ...await original<typeof import('../src/lms/planner')>(), readNoteBaseline: vi.fn(), getPlannerNotes: vi.fn(), setPlannerNoteCompletion: vi.fn() }));
import { getCurrentUser } from '../src/lms/current-user';
import { requestPlannerArchive, requestPlannerArchiveBody, requestTrashCollection, requestPlannerNote, deleteExpiredArchive, requestPlannerNoteOverride, getJson, LmsRequestError } from '../src/lms/client';
import { getPlannerNotes, readNoteBaseline, setPlannerNoteCompletion, type PlannerNote } from '../src/lms/planner';
import { startPlannerRestore, type RestoreState } from '../src/lms/planner-restore';
import { sourceKey } from '../src/personal/model';
const user = { id: '42', loginId: 'fixture' }, entity = 'planner:1', mutationId = '00000000-0000-4000-8000-000000000001';
let remote: Record<string, unknown>, local: Record<string, unknown>, notes: PlannerNote[], states: Record<string, RestoreState>, controller: AbortController;
const accept = vi.fn(), refresh = vi.fn(), fatal = vi.fn();
const start = () => startPlannerRestore(user, controller.signal, s => { states = s; }, accept, refresh, fatal);
beforeEach(() => {
    vi.resetAllMocks();
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-11-18T00:00:00Z'));
    controller = new AbortController();
    local = {};
    notes = [];
    states = {};
    remote = { archives: { schemaVersion: 1, mutationId, updatedAt: '2026-11-15T00:00:00Z', value: { entityId: entity, id: '1', userId: '42', title: 'Fixture', details: 'Memo', courseId: null, due: { kind: 'known', at: '2026-11-14T12:00:31Z' }, markedComplete: true } }, lifecycle: { schemaVersion: 1, mutationId, updatedAt: '2026-11-15T00:00:00Z', value: 'deleted' } };
    storage.get.mockImplementation(async () => structuredClone(local));
    storage.set.mockImplementation(async (data) => { Object.assign(local, structuredClone(data)); });
    storage.remove.mockImplementation(async (key) => { delete local[key]; });
    vi.mocked(getCurrentUser).mockResolvedValue(user);
    vi.mocked(requestPlannerArchive).mockImplementation(async (_key, area, method, _signal, data) => {
        if (method === 'PUT')
            remote[area] = structuredClone(data);
        if (area === 'manual') return {data:{binding:remote.binding,lifecycle:remote.lifecycle}};
        return remote[area] ? { data: structuredClone(remote[area]) } : null;
    });
    vi.mocked(requestTrashCollection).mockImplementation(async () => ({ data: { [sourceKey(entity)]: { binding: remote.binding } } }));
    vi.mocked(getPlannerNotes).mockImplementation(async () => ({ items: structuredClone(notes), invalidItems: 0, invalidOverrides: 0 }));
    vi.mocked(readNoteBaseline).mockImplementation(async()=>structuredClone(notes));
    vi.mocked(requestPlannerNoteOverride).mockImplementation(async (_oid,id,checked,_dismissed,signal)=>{const note=notes.find(n=>n.id===id)!;const saved=await setPlannerNoteCompletion(user,note,checked,signal);return {id:8,user_id:42,plannable_id:id,plannable_type:"planner_note",marked_complete:saved.markedComplete,dismissed:false,workflow_state:"active"};});
    vi.mocked(requestPlannerNote).mockImplementation(async (input) => {
        const note: PlannerNote = { id: '2', userId: '42', title: input.title, details: input.details, courseId: input.courseId, due: { kind: 'known', at: input.todoDate }, workflowState: 'active', markedComplete: false, override: null };
        notes.push(note);
        return { id: 2, user_id: 42, title: input.title, details: input.details, course_id: input.courseId, todo_date: input.todoDate, workflow_state: 'active' };
    });
    vi.mocked(setPlannerNoteCompletion).mockImplementation(async (_user, n, checked) => { const note = { ...n, markedComplete: checked }; notes = notes.map(v => v.id === note.id ? note : v); return note; });
    vi.mocked(deleteExpiredArchive).mockImplementation(async () => { const data=remote.archives; delete remote.archives; return {data}; });
    vi.mocked(getJson).mockResolvedValue({ id: 7 });
});
afterEach(() => { controller.abort(); vi.useRealTimers(); });
it.each([false, true])('clears only the completed restore notice after three seconds (common=%s)', async common => {
    if (common) {
        (remote.archives as any).value.courseId = '7';
        vi.mocked(getJson).mockRejectedValue(new LmsRequestError('AUTH_REQUIRED', 403));
    }
    await start().restore(entity);
    expect(states[entity]?.message).toContain('복원했습니다.');
    await vi.advanceTimersByTimeAsync(2999);
    expect(states[entity]?.message).toContain('복원했습니다.');
    await vi.advanceTimersByTimeAsync(1);
    expect(states[entity]).toBeUndefined();
});
it('keeps an unresolved restore notice until it is resolved', async () => {
    vi.mocked(requestPlannerNote).mockRejectedValue(new Error('offline'));
    await start().restore(entity);
    await vi.advanceTimersByTimeAsync(3000);
    expect(states[entity]).toMatchObject({ uncertain: true, message: expect.stringContaining('확인 필요') });
});
it('does not let an earlier success timer remove a later failure notice', async () => {
    const actions = start();
    await actions.restore(entity);
    await actions.restore(entity);
    const failure = states[entity];
    expect(failure?.message).toContain('복원하지 못했습니다.');
    await vi.advanceTimersByTimeAsync(3000);
    expect(states[entity]).toBe(failure);
});
it('cancels notice timers when the account session ends', async () => {
    await start().restore(entity);
    expect(vi.getTimerCount()).toBe(1);
    controller.abort();
    expect(vi.getTimerCount()).toBe(0);
});
it('restores content, seconds, completion and stable binding before removing archive', async () => {
    await start().restore(entity);
    expect(requestPlannerNote).toHaveBeenCalledExactlyOnceWith({ title: 'Fixture', details: 'Memo', todoDate: '2026-11-14T12:00:31Z', courseId: null }, controller.signal);
    expect(setPlannerNoteCompletion).toHaveBeenCalledOnce();
    expect(accept).toHaveBeenCalledWith(expect.objectContaining({ id: '2', markedComplete: true }));
    expect(remote.binding).toMatchObject({ value: { entityId: entity, plannerNoteId: '2', previousPlannerNoteId: '1', stage: 'active' } });
    expect(remote.lifecycle).toMatchObject({ value: 'active' });
    expect(remote.archives).toBeUndefined();
    expect(local).toEqual({});
});
it('keeps the split archive when the restored note returns a truncated memo', async () => {
    const archive = remote.archives as { value: Record<string, unknown> };
    remote.archives = { ...archive, schemaVersion: 2, value: { ...archive.value, details: null } };
    const details = '안녕하세요. '.repeat(34312) + '\r\n';
    vi.mocked(requestPlannerArchiveBody).mockResolvedValue({ data: { userId: user.id, mutationId, details } });
    const send = vi.mocked(requestPlannerNote).getMockImplementation()!;
    vi.mocked(requestPlannerNote).mockImplementation((input, signal) => send({ ...input, details: 'Truncated' }, signal));
    const actions = start();
    await actions.restore(entity);
    await actions.recheck(entity);
    expect(requestPlannerNote).toHaveBeenCalledOnce();
    expect(states[entity]).toMatchObject({ noteId: '2', uncertain: true });
    expect(remote.archives).toBeDefined();
    expect(deleteExpiredArchive).not.toHaveBeenCalled();
    expect(requestPlannerArchiveBody).toHaveBeenCalledExactlyOnceWith(sourceKey(entity), mutationId, 'GET', controller.signal);
});
it('falls back to common only after confirmed course denial; network failures do not detach', async () => {
    (remote.archives as any).value.courseId = '7';
    vi.mocked(getJson).mockRejectedValue(new LmsRequestError('AUTH_REQUIRED', 403));
    await start().restore(entity);
    expect(requestPlannerNote).toHaveBeenCalledWith(expect.objectContaining({ courseId: null }), controller.signal);
    expect(states[entity]?.message).toContain('공통');
    expect(fatal).not.toHaveBeenCalled();
});
it('retains archive on an unconfirmed course request failure', async () => {
    (remote.archives as any).value.courseId = '7';
    vi.mocked(getJson).mockRejectedValue(new Error('offline'));
    await start().restore(entity);
    expect(requestPlannerNote).not.toHaveBeenCalled();
    expect(remote.archives).toBeDefined();
});
it('lost POST response survives restart and connects an explicitly selected new note without POST repetition', async () => {
    const send = vi.mocked(requestPlannerNote).getMockImplementation()!;
    vi.mocked(requestPlannerNote).mockImplementation(async (...args) => { await send(...args); throw new Error('lost'); });
    await start().restore(entity);
    expect(states[entity]?.uncertain).toBe(true);
    const recovery = start();
    await recovery.recheck(entity);
    expect(states[entity]?.candidates?.map(n => n.id)).toEqual(['2']);
    notes[0]!.details = 'Changed in Canvas';
    await recovery.connect(entity, '2');
    expect(requestPlannerNote).toHaveBeenCalledOnce();
    expect(accept).toHaveBeenCalledWith(expect.objectContaining({ details: 'Changed in Canvas', markedComplete: true }));
    expect(local).toEqual({});
});
it('known ID resumes completion failure without another Note POST', async () => {
    vi.mocked(setPlannerNoteCompletion).mockRejectedValueOnce(new Error('offline'));
    const actions = start();
    await actions.restore(entity);
    expect(states[entity]?.noteId).toBe('2');
    await actions.recheck(entity);
    expect(requestPlannerNote).toHaveBeenCalledOnce();
    expect(remote.lifecycle).toMatchObject({ value: 'active' });
});
it('reconciles archive cleanup after its response is lost', async () => {
    vi.mocked(deleteExpiredArchive).mockImplementation(async () => { delete remote.archives; throw new Error('lost'); });
    await start().restore(entity);
    expect(states[entity]?.uncertain).toBe(false);
    expect(local).toEqual({});
});
it('cleanup failure resumes only the same restore and never recreates it', async () => {
    vi.mocked(deleteExpiredArchive).mockRejectedValueOnce(new Error('offline'));
    const actions = start();
    await actions.restore(entity);
    expect(states[entity]?.uncertain).toBe(true);
    await actions.recheck(entity);
    expect(requestPlannerNote).toHaveBeenCalledOnce();
    expect(local).toEqual({});
});
it('blocks expired records and never fabricates dates', async () => {
    (remote.lifecycle as any).updatedAt = '2026-10-01T00:00:00Z';
    await start().restore(entity);
    expect(requestPlannerNote).not.toHaveBeenCalled();
    (remote.lifecycle as any).updatedAt = '2026-11-15T00:00:00Z';
    (remote.archives as any).value.due = { kind: 'none' };
    await start().restore(entity);
    expect(requestPlannerNote).not.toHaveBeenCalled();
    expect(states[entity]?.message).toContain('날짜 없는');
});
it('local journal failure prevents any creation', async () => {
    storage.set.mockRejectedValue(new Error('quota'));
    await start().restore(entity);
    expect(requestPlannerNote).not.toHaveBeenCalled();
});
it('account changes stop the session without writes', async () => {
    vi.mocked(getCurrentUser).mockResolvedValue({ id: '99', loginId: 'other' });
    await start().restore(entity);
    expect(fatal).toHaveBeenCalledOnce();
    expect(requestPlannerNote).not.toHaveBeenCalled();
});
it('restores linked metadata when course access succeeds', async () => {
    Object.assign((remote.archives as any).value, { courseId: '7', linkedObjectType: 'assignment', linkedObjectId: '8' });
    await start().restore(entity);
    expect(requestPlannerNote).toHaveBeenCalledWith(expect.objectContaining({ courseId: '7', linkedObjectType: 'assignment', linkedObjectId: '8' }), controller.signal);
});
it('blocks a replacement remote operation instead of repeating a POST', async () => {
    vi.mocked(setPlannerNoteCompletion).mockRejectedValueOnce(new Error('offline'));
    const actions = start();
    await actions.restore(entity);
    (remote.lifecycle as any).mutationId = '00000000-0000-4000-8000-000000000099';
    await actions.recheck(entity);
    expect(requestPlannerNote).toHaveBeenCalledOnce();
    expect(deleteExpiredArchive).not.toHaveBeenCalled();
});
it('can restore the same stable entity after a second deletion with a different Canvas ID', async () => {
    const archive = structuredClone(remote.archives) as any;
    await start().restore(entity);
    archive.value.id = '2';
    archive.mutationId = '00000000-0000-4000-8000-000000000003';
    remote.archives = archive;
    remote.lifecycle = { schemaVersion: 1, mutationId: archive.mutationId, updatedAt: '2026-11-18T00:00:00Z', value: 'deleted' };
    notes = [];
    vi.mocked(requestPlannerNote).mockImplementation(async (input) => {
        notes = [{ id: '3', userId: '42', title: input.title, details: input.details, courseId: null, due: { kind: 'known', at: input.todoDate }, workflowState: 'active', markedComplete: false, override: null }];
        return { id: 3, user_id: 42, title: input.title, details: input.details, todo_date: input.todoDate, workflow_state: 'active' };
    });
    await start().restore(entity);
    expect(remote.binding).toMatchObject({ value: { entityId: entity, plannerNoteId: '3', previousPlannerNoteId: '2', stage: 'active' } });
    expect(requestPlannerNote).toHaveBeenCalledTimes(2);
});

it('cleanup recheck preserves a later completion change in Canvas', async()=>{
  vi.mocked(deleteExpiredArchive).mockRejectedValueOnce(new Error('offline'));
  const actions=start();await actions.restore(entity);
  notes[0]!.markedComplete=false;
  await actions.recheck(entity);
  expect(setPlannerNoteCompletion).toHaveBeenCalledOnce();expect(accept).toHaveBeenLastCalledWith(expect.objectContaining({markedComplete:false}));
});
it('suppresses simultaneous clicks before sending a second creation',async()=>{
  const actions=start();await Promise.all([actions.restore(entity),actions.restore(entity)]);
  expect(requestPlannerNote).toHaveBeenCalledOnce();
});
it('does not permit manual selection of an unrelated pre-existing note',async()=>{
  notes=[{id:'8',userId:'42',title:'Other',details:'Other',courseId:null,due:{kind:'none'},workflowState:'active',markedComplete:false,override:null}];
  vi.mocked(requestPlannerNote).mockRejectedValue(new Error('lost'));
  const actions=start();await actions.restore(entity);await actions.recheck(entity);await actions.connect(entity,'8');
  expect(accept).not.toHaveBeenCalled();expect(states[entity]?.uncertain).toBe(true);expect(remote.archives).toBeDefined();
});
