import { beforeEach, afterEach, expect, it, vi } from 'vitest';
const storage = vi.hoisted(() => ({ get: vi.fn(), set: vi.fn(), remove: vi.fn() }));
vi.mock('wxt/browser', () => ({ browser: { storage: { local: storage } } }));
vi.mock('../src/lms/client', async original => ({ ...await original<typeof import('../src/lms/client')>(), getJsonPage: vi.fn(), patchPlannerNote: vi.fn() }));
vi.mock('../src/lms/current-user', () => ({ getCurrentUser: vi.fn() }));
import { getJsonPage, patchPlannerNote, LmsRequestError } from '../src/lms/client';
import { getCurrentUser } from '../src/lms/current-user';
import { deriveNotePatch, editDraft, startPlannerEditing, type EditableNote, type EditState } from '../src/lms/planner-edit';
import { memoTaskOffset } from '../src/lms/planner-memo';
const user = { id: '42', loginId: 'fixture' };
const base: EditableNote = { id: '1', userId: '42', title: 'Title', details: 'Memo', courseId: '12', due: { kind: 'known', at: '2026-11-15T14:59:31.123Z' }, workflowState: 'active', courseLocked: false };
const wire = (note = base) => ({ id: note.id, user_id: note.userId, title: note.title, details: note.details, todo_date: note.due.kind === 'known' ? note.due.at : null, course_id: note.courseId, workflow_state: note.workflowState });
let records: Record<string, unknown>, states: Record<string, EditState>, controller: AbortController;
const owner = { acquire: vi.fn(), release: vi.fn(), updateContent: vi.fn(), removeContent: vi.fn() }, fatal = vi.fn();
const start = () => startPlannerEditing(user, controller.signal, value => { states = value; }, owner, fatal);
beforeEach(() => {
  records = {}; states = {}; controller = new AbortController(); vi.clearAllMocks();
  storage.get.mockReset().mockImplementation(async () => ({ ...records })); storage.set.mockReset().mockImplementation(async data => { Object.assign(records, data); }); storage.remove.mockReset().mockImplementation(async key => { delete records[key]; });
  vi.mocked(getCurrentUser).mockReset().mockResolvedValue(user);
  vi.mocked(getJsonPage).mockReset().mockImplementation(async path => ({ url: 'https://canvas.ssu.ac.kr' + path, link: null, data: wire() }));
  vi.mocked(patchPlannerNote).mockReset().mockImplementation(async (_id, patch) => wire({ ...base, title: patch.title ?? base.title, details: patch.details ?? base.details, courseId: patch.courseId === undefined ? base.courseId : patch.courseId }));
});
afterEach(() => controller.abort());
it('derives only changed fields and preserves seconds unless the displayed minute changes', () => {
  const draft = editDraft(base);
  expect(deriveNotePatch(base, draft)).toEqual({});
  expect(deriveNotePatch(base, { ...draft, title: 'New' })).toEqual({ title: 'New' });
  expect(deriveNotePatch(base, { ...draft, date: '2026-11-16T09:00', courseId: '' })).toEqual({ todoDate: '2026-11-16T00:00:00.000Z', courseId: null });
  const unknown = { ...base, due: { kind: 'unknown' as const, reason: 'missing' as const } };
  expect(deriveNotePatch(unknown, { ...editDraft(unknown), details: 'New' })).toEqual({ details: 'New' });
});
it('limits changed titles while accepting long memo edits', () => {
  const title = '한'.repeat(253) + '😀';
  const details = '한'.repeat(9996) + '😀\n$';
  const draft = editDraft(base);
  expect(deriveNotePatch(base, { ...draft, title, details })).toEqual({ title, details });
  expect(deriveNotePatch(base, { ...draft, title: '  ' + title + '  ' })).toEqual({ title });
  expect(() => deriveNotePatch(base, { ...draft, title: title + '자' })).toThrow(RangeError);
  expect(deriveNotePatch(base, { ...draft, details: details + '\n' })).toEqual({ details: details + '\n' });
  const longNote = { ...base, details: details + '\n' };
  expect(deriveNotePatch(longNote, { ...editDraft(longNote), title })).toEqual({ title });
});
it('preserves external changes to other fields while updating only the requested field', async () => {
  vi.mocked(getJsonPage).mockResolvedValueOnce({ url: 'https://canvas.ssu.ac.kr/api/v1/planner_notes/1', link: null, data: wire({ ...base, details: 'External' }) });
  vi.mocked(patchPlannerNote).mockResolvedValueOnce(wire({ ...base, title: 'New', details: 'External' }));
  const result = await start().save(base, { title: 'New' });
  expect(result).toMatchObject({ status: 'saved', note: { title: 'New', details: 'External' } });
  expect(patchPlannerNote).toHaveBeenCalledExactlyOnceWith('1', { title: 'New' }, expect.any(AbortSignal));
  expect(records).toEqual({}); expect(owner.release).toHaveBeenCalledWith('1');
});
it('overwrites an externally changed field with the later submitted value', async () => {
  vi.mocked(getJsonPage).mockResolvedValueOnce({ url: 'https://canvas.ssu.ac.kr/api/v1/planner_notes/1', link: null, data: wire({ ...base, title: 'External' }) });
  expect(await start().save(base, { title: 'New' })).toMatchObject({ status: 'saved', note: { title: 'New' } });
  expect(patchPlannerNote).toHaveBeenCalledExactlyOnceWith('1', { title: 'New' }, expect.any(AbortSignal));
  expect(records).toEqual({});
});
it('writes one marker in the saved memo without changing its original line endings or format', async () => {
  const body = '- [ ] Repeat\r\n  - [X] Repeat';
  const details = '<!-- ssu-lms-helper:memo:v1:markdown -->\r\n' + body;
  const source = { ...base, details };
  const offset = memoTaskOffset(body, body.lastIndexOf('-'));
  vi.mocked(getJsonPage).mockResolvedValueOnce({ url: 'https://canvas.ssu.ac.kr/api/v1/planner_notes/1', link: null, data: wire(source) });
  expect(deriveNotePatch(source, { ...editDraft(source), title: 'New' })).toEqual({ title: 'New' });
  expect(editDraft(source).details).toBe(body);
  expect(deriveNotePatch(source, { ...editDraft(source), details: body + '\r\nNext' })).toEqual({ details: body + '\r\nNext' });
  expect(await start().saveMemoTask('1', details, offset!, false)).toMatchObject({ status: 'saved' });
  expect(patchPlannerNote).toHaveBeenCalledExactlyOnceWith('1', { details: details.replace('[X]', '[ ]') }, expect.any(AbortSignal));
});

it('refreshes a stale saved memo without sending a checkbox PUT', async () => {
  const oldDetails = '- [ ] Older';
  const api = start();
  expect(await api.saveMemoTask('1', oldDetails, 3, true)).toEqual({ status: 'failed' });
  expect(patchPlannerNote).not.toHaveBeenCalled();
  expect(owner.updateContent).toHaveBeenCalledWith(base);
  expect(states['1']?.message).toContain('다른 곳');
});

it('reconciles a lost memo checkbox reply without repeating the write', async () => {
  const details = '- [ ] Item';
  const updated = details.replace('[ ]', '[x]');
  const url = 'https://canvas.ssu.ac.kr/api/v1/planner_notes/1';
  vi.mocked(patchPlannerNote).mockRejectedValueOnce(new Error('timeout'));
  vi.mocked(getJsonPage).mockResolvedValueOnce({ url, link: null, data: wire({ ...base, details }) })
    .mockResolvedValueOnce({ url, link: null, data: wire({ ...base, details: updated }) });
  expect(await start().saveMemoTask('1', details, 3, true)).toMatchObject({ status: 'saved', note: { details: updated } });
  expect(patchPlannerNote).toHaveBeenCalledOnce();
  expect(records).toEqual({});
});
it('does not PUT an empty patch or when the local journal fails', async () => {
  const api = start(); expect(await api.save(base, {})).toMatchObject({ status: 'saved' });
  storage.set.mockRejectedValueOnce(new Error('disk'));
  expect(await api.save(base, { title: 'New' })).toMatchObject({ status: 'failed' });
  expect(patchPlannerNote).not.toHaveBeenCalled();
});
it('reconciles a lost response with GET and never repeats PUT', async () => {
  vi.mocked(patchPlannerNote).mockRejectedValueOnce(new Error('timeout'));
  vi.mocked(getJsonPage).mockResolvedValueOnce({ url: 'https://canvas.ssu.ac.kr/api/v1/planner_notes/1', link: null, data: wire() }).mockResolvedValueOnce({ url: 'https://canvas.ssu.ac.kr/api/v1/planner_notes/1', link: null, data: wire({ ...base, title: 'New' }) });
  expect(await start().save(base, { title: 'New' })).toMatchObject({ status: 'saved' });
  expect(patchPlannerNote).toHaveBeenCalledOnce(); expect(records).toEqual({});
});
it('restores an uncertain request after restart and resolves it with reads only', async () => {
  vi.mocked(patchPlannerNote).mockRejectedValueOnce(new Error('timeout'));
  vi.mocked(getJsonPage).mockResolvedValueOnce({ url: 'https://canvas.ssu.ac.kr/api/v1/planner_notes/1', link: null, data: wire() }).mockRejectedValueOnce(new Error('offline'));
  expect(await start().save(base, { title: 'New' })).toMatchObject({ status: 'uncertain' });
  const restored = start();
  expect(await restored.recheck('1')).toMatchObject({ status: 'failed' });
  expect(patchPlannerNote).toHaveBeenCalledOnce(); expect(records).toEqual({});
  expect(states['1']?.uncertain).toBe(false);
  expect(await restored.save(base, { title: 'New' })).toMatchObject({ status: 'saved' });
  expect(patchPlannerNote).toHaveBeenCalledTimes(2);
});
it.each(['account', 'id', 'deleted', 'linked'] as const)('rejects unsafe source data: %s', async kind => {
  const data = { ...wire(), ...(kind === 'account' ? { user_id: '99' } : kind === 'id' ? { id: '2' } : kind === 'deleted' ? { workflow_state: 'deleted' } : { linked_object_type: 'assignment', linked_object_id: '3' }) };
  vi.mocked(getJsonPage).mockResolvedValueOnce({ url: 'https://canvas.ssu.ac.kr/api/v1/planner_notes/1', link: null, data });
  expect(await start().save(base, kind === 'linked' ? { courseId: null } : { title: 'New' })).toMatchObject({ status: 'failed' });
  expect(patchPlannerNote).not.toHaveBeenCalled();
});
it('checks scope after asynchronous preparation and drops a response after exit', async () => {
  expect(await start().save(base, { courseId: '13' }, () => { throw new Error('scope'); })).toMatchObject({ status: 'failed' });
  expect(patchPlannerNote).not.toHaveBeenCalled();
  vi.mocked(patchPlannerNote).mockImplementationOnce(async () => { controller.abort(); return wire({ ...base, title: 'New' }); });
  await start().save(base, { title: 'New' }); expect(owner.updateContent).not.toHaveBeenCalled();
});

it('removes a deleted note and clears an uncertain journal without recreating it', async () => {
  vi.mocked(patchPlannerNote).mockRejectedValueOnce(new Error('timeout'));
  vi.mocked(getJsonPage).mockResolvedValueOnce({ url: 'https://canvas.ssu.ac.kr/api/v1/planner_notes/1', link: null, data: wire() }).mockRejectedValueOnce(new Error('offline'));
  const api = start();
  expect(await api.save(base, { title: 'New' })).toMatchObject({ status: 'uncertain' });
  vi.mocked(getJsonPage).mockRejectedValueOnce(new LmsRequestError('REQUEST_FAILED', 404));
  expect(await api.recheck('1')).toMatchObject({ status: 'failed' });
  expect(owner.removeContent).toHaveBeenCalledWith('1'); expect(records).toEqual({});
  expect(patchPlannerNote).toHaveBeenCalledOnce(); expect(states['1']?.uncertain).toBe(false);
});
