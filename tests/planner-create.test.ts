import { afterEach, beforeEach, expect, it, vi } from 'vitest';
const storage = vi.hoisted(() => ({ get: vi.fn(), set: vi.fn(), remove: vi.fn(async () => {}) }));
vi.mock('wxt/browser', () => ({ browser: { storage: { local: storage } } }));
vi.mock('../src/lms/current-user', () => ({ getCurrentUser: vi.fn() }));
vi.mock('../src/lms/client', async original => ({ ...await original<typeof import('../src/lms/client')>(), requestPlannerNote: vi.fn(), getJson: vi.fn() }));
vi.mock('../src/lms/planner', async original => ({ ...await original<typeof import('../src/lms/planner')>(), getPlannerNotes: vi.fn() }));
import { startPlannerCreation, koreaToday, koreaInput, type CreationState } from '../src/lms/planner-create';
import { getCurrentUser } from '../src/lms/current-user';
import { getJson, requestPlannerNote } from '../src/lms/client';
import { getPlannerNotes } from '../src/lms/planner';
const user = { id: '42', loginId: 'fixture' };
const input = { title: 'Fixture', details: '<b>plain</b>', todoDate: '2026-11-15T14:59:00.000Z', courseId: null };
const note = { id: 101, user_id: 42, title: input.title, details: input.details, todo_date: input.todoDate, workflow_state: 'active', course_id: null };
let records: Record<string, unknown>, controller: AbortController, state: CreationState;
const accept = vi.fn(), lock = vi.fn(), fatal = vi.fn();
const start = () => startPlannerCreation(user, controller.signal, value => { state = value; }, accept, lock, fatal);
const ready = async () => { for (let i = 0; i < 40 && !state?.ready; i++) await new Promise(resolve => setTimeout(resolve, 1)); };
beforeEach(() => {
  records = {}; controller = new AbortController(); state = undefined!; vi.clearAllMocks();
  storage.get.mockReset().mockImplementation(async () => ({ ...records })); storage.set.mockReset().mockImplementation(async value => { Object.assign(records, value); });
  vi.mocked(getCurrentUser).mockReset().mockResolvedValue(user); vi.mocked(requestPlannerNote).mockReset().mockResolvedValue(note);
  vi.mocked(getJson).mockReset().mockResolvedValue(note); vi.mocked(getPlannerNotes).mockReset().mockResolvedValue({ items: [], invalidItems: 0, invalidOverrides: 0 });
});
afterEach(() => controller.abort());
it('calculates Korea defaults and rejects invalid calendar dates independently of browser timezone', () => {
  expect(koreaToday(new Date('2026-11-14T16:00:00Z'))).toBe('2026-11-15T23:59');
  expect(koreaInput('2026-11-15T23:59')).toBe(input.todoDate);
  expect(() => koreaInput('2026-02-30T10:00')).toThrow();
});
it('journals before sending once, prevents double submission and accepts the verified server note', async () => {
  let finish!: (value: unknown) => void;
  vi.mocked(requestPlannerNote).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  const api = start(); await ready(); const pending = api.submit(input); expect(await api.submit(input)).toBe(false);
  while (!finish) await new Promise(resolve => setTimeout(resolve, 1));
  expect(Object.values(records)[0]).toMatchObject({ stage: 'sending', input }); expect(accept).not.toHaveBeenCalled();
  finish(note); expect(await pending).toBe(true);
  expect(requestPlannerNote).toHaveBeenCalledOnce(); expect(getCurrentUser).toHaveBeenCalledTimes(2);
  expect(accept).toHaveBeenCalledWith(expect.objectContaining({ id: '101', markedComplete: false, details: input.details }));
  expect(Object.values(records)[0]).toMatchObject({ stage: 'confirmed', noteId: '101' });
});
it('does not send when journaling fails', async () => {
  const api = start(); await ready(); storage.set.mockRejectedValueOnce(new Error('disk'));
  expect(await api.submit(input)).toBe(false); expect(requestPlannerNote).not.toHaveBeenCalled();
});
it('recovers a shorter saved memo by Note ID without locking future creation', async () => {
  const shorter = { ...note, details: 'Truncated' };
  vi.mocked(requestPlannerNote).mockResolvedValueOnce(shorter).mockResolvedValueOnce({ ...note, id: 102 });
  const api = start(); await ready();
  expect(await api.submit(input)).toBe(true);
  expect(state.unresolved).toEqual([]);
  expect(state.memoRecovery).toEqual({ '101': input.details });
  const restarted = start(); state = undefined!; await ready();
  expect(state.memoRecovery).toEqual({ '101': input.details });
  expect(await restarted.submit(input)).toBe(true);
  expect(requestPlannerNote).toHaveBeenCalledTimes(2);
  await restarted.clearMemoRecovery('101');
  expect(storage.remove).toHaveBeenCalledWith(expect.stringMatching(/^plannerCreate:/));
  expect(state.memoRecovery).toEqual({});
});
it('validates the trimmed title at the creation boundary', async () => {
  const api = start(); await ready();
  const title = '한'.repeat(253) + '😀';
  await expect(api.submit({ ...input, title: title + '자' })).rejects.toThrow(RangeError);
  expect(requestPlannerNote).not.toHaveBeenCalled();
  expect(await api.submit({ ...input, title: '  ' + title + '  ' })).toBe(true);
  expect(requestPlannerNote).toHaveBeenCalledWith({ ...input, title }, controller.signal);
});
it('rechecks the selected course after asynchronous preparation and rejects a stale selection before POST', async () => {
  const api = start(); await ready(); const validate = vi.fn().mockImplementationOnce(() => {}).mockImplementationOnce(() => { throw new Error('COURSE_CHANGED'); });
  expect(await api.submit(input, false, validate)).toBe(false);
  expect(requestPlannerNote).not.toHaveBeenCalled();
});
it('recovers uncertainty across restart without POST and requires review before explicit new creation', async () => {
  const api = start(); await ready(); vi.mocked(requestPlannerNote).mockRejectedValueOnce(new Error('timeout'));
  expect(await api.submit(input)).toBe(false); expect(state.unresolved).toHaveLength(1);
  const restarted = start(); state = undefined!; await ready();
  expect(await restarted.submit(input)).toBe(false); expect(requestPlannerNote).toHaveBeenCalledOnce();
  await restarted.recheck(); expect(state.reviewed).toBe(true);
  expect(await restarted.submit(input, true)).toBe(true); expect(requestPlannerNote).toHaveBeenCalledTimes(2);
  expect(Object.keys(records)).toHaveLength(2);
});
it('retains a known note ID on final account failure and only GETs that ID on recovery', async () => {
  const api = start(); await ready(); vi.mocked(getCurrentUser).mockResolvedValueOnce(user).mockResolvedValueOnce({ ...user, id: '43' });
  expect(await api.submit(input)).toBe(false); expect(fatal).toHaveBeenCalledOnce(); expect(accept).not.toHaveBeenCalled();
  const restored = start(); state = undefined!; await ready(); await restored.recheck();
  expect(getJson).toHaveBeenCalledWith('/api/v1/planner_notes/101', expect.any(AbortSignal));
  expect(requestPlannerNote).toHaveBeenCalledOnce(); expect(state.unresolved).toHaveLength(0);
});
it('does not publish or accept a response after context exit', async () => {
  let finish!: (value: unknown) => void;
  vi.mocked(requestPlannerNote).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  const api = start(); await ready(); const pending = api.submit(input);
  while (!finish) await new Promise(resolve => setTimeout(resolve, 1));
  controller.abort(); finish(note); await pending; expect(accept).not.toHaveBeenCalled();
});
