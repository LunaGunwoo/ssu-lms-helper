// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { startPlannerSession } from '../src/lms/planner-session';
import { reportPlannerNotes, setPlannerNoteCompletion, type PlannerNote } from '../src/lms/planner';
import { LmsRequestError } from '../src/lms/client';
vi.mock('../src/lms/planner', () => ({ reportPlannerNotes: vi.fn(), setPlannerNoteCompletion: vi.fn() }));
const user = { id: '42', loginId: 'fixture' };
const note = (id = '1'): PlannerNote => ({ id, userId: '42', courseId: null, title: `Fixture ${id}`, details: '', due: { kind: 'none' }, workflowState: 'active', markedComplete: false, override: null });
let controller: AbortController;
let server: PlannerNote[];
beforeEach(() => {
  vi.useFakeTimers(); vi.setSystemTime(1_000_000); vi.spyOn(document, 'hidden', 'get').mockReturnValue(false); vi.spyOn(console, 'warn').mockImplementation(() => {});
  controller = new AbortController(); server = [note(), note('2')];
  vi.mocked(reportPlannerNotes).mockReset().mockImplementation(async (_user, _signal, publish) => { publish?.({ status: 'confirmed', items: server, checkedAt: Date.now() }); return true; });
  vi.mocked(setPlannerNoteCompletion).mockReset();
});
afterEach(() => { controller.abort(); expect(vi.getTimerCount()).toBe(0); vi.restoreAllMocks(); vi.useRealTimers(); });
it('shares per-item write locks and keeps completion metadata when content changes', async () => {
  server[0] = { ...server[0]!, markedComplete: true, override: { id: '81', dismissed: true } };
  const publish = vi.fn(); const session = startPlannerSession(user, controller.signal, publish); await vi.advanceTimersByTimeAsync(0);
  session.acquire('1');
  await expect(session.set('1', false)).rejects.toBeInstanceOf(LmsRequestError);
  expect(() => session.acquire('1')).toThrow();
  session.updateContent({ ...note(), title: 'Edited' });
  expect(publish.mock.calls.at(-1)![0].items[0]).toMatchObject({ title: 'Edited', markedComplete: true, override: { id: '81', dismissed: true } });
  session.release('1'); expect(() => session.acquire('2')).not.toThrow(); session.release('2');
});
it('polls only visible pages, refreshes on return after 30s and keeps cached rows on an ordinary failure', async () => {
  const publish = vi.fn(); startPlannerSession(user, controller.signal, publish); await vi.advanceTimersByTimeAsync(0);
  expect(reportPlannerNotes).toHaveBeenCalledOnce();
  await vi.advanceTimersByTimeAsync(29_999); window.dispatchEvent(new Event('focus')); expect(reportPlannerNotes).toHaveBeenCalledOnce();
  await vi.advanceTimersByTimeAsync(1); window.dispatchEvent(new Event('focus')); await vi.advanceTimersByTimeAsync(0);
  expect(reportPlannerNotes).toHaveBeenCalledTimes(2);
  vi.spyOn(document, 'hidden', 'get').mockReturnValue(true); await vi.advanceTimersByTimeAsync(210_000); expect(reportPlannerNotes).toHaveBeenCalledTimes(2);
  vi.mocked(reportPlannerNotes).mockImplementationOnce(async (_user, _signal, publish) => { publish?.({ status: 'failed', items: [], checkedAt: Date.now() }); return true; });
  vi.spyOn(document, 'hidden', 'get').mockReturnValue(false); document.dispatchEvent(new Event('visibilitychange')); await vi.advanceTimersByTimeAsync(0);
  expect(publish).toHaveBeenLastCalledWith(expect.objectContaining({ status: 'failed', items: server }));
  await vi.advanceTimersByTimeAsync(120_000); expect(reportPlannerNotes).toHaveBeenCalledTimes(4);
});
it('cancels stale reads, lets different notes save concurrently and resumes polling after all saves', async () => {
  const publish = vi.fn(); const session = startPlannerSession(user, controller.signal, publish); await vi.advanceTimersByTimeAsync(0);
  let oldPublish: Parameters<typeof reportPlannerNotes>[2]; let finishRead!: () => void; let oldSignal!: AbortSignal;
  vi.mocked(reportPlannerNotes).mockImplementationOnce(async (_user, signal, result) => { oldSignal = signal; oldPublish = result; await new Promise<void>(resolve => { finishRead = resolve; }); return true; });
  const reading = session.refresh();
  const saves: { note: PlannerNote; checked: boolean; resolve: (note: PlannerNote) => void }[] = [];
  vi.mocked(setPlannerNoteCompletion).mockImplementation((_user, note, checked) => new Promise(resolve => saves.push({ note, checked, resolve })));
  const first = session.set('1', true); const second = session.set('2', true);
  expect(oldSignal.aborted).toBe(true); const count = publish.mock.calls.length;
  oldPublish?.({ status: 'confirmed', items: [], checkedAt: Date.now() }); finishRead(); await reading;
  expect(publish).toHaveBeenCalledTimes(count);
  await vi.advanceTimersByTimeAsync(120_000); expect(reportPlannerNotes).toHaveBeenCalledTimes(2);
  server = server.map(note => ({ ...note, markedComplete: true }));
  saves[0]!.resolve(server[0]!); await first; expect(reportPlannerNotes).toHaveBeenCalledTimes(2);
  saves[1]!.resolve(server[1]!); await second; await vi.advanceTimersByTimeAsync(0);
  expect(reportPlannerNotes).toHaveBeenCalledTimes(2); expect(publish).toHaveBeenLastCalledWith(expect.objectContaining({ items: server }));
});
it.each(['saved', 'opposite', 'unknown', 'account'] as const)('reconciles a failed write without repeating it: %s', async scenario => {
  const publish = vi.fn(result => { if (result.fatal) controller.abort(); });
  const session = startPlannerSession(user, controller.signal, publish); await vi.advanceTimersByTimeAsync(0);
  vi.mocked(setPlannerNoteCompletion).mockRejectedValue(new LmsRequestError(scenario === 'account' ? 'ACCOUNT_CHANGED' : 'REQUEST_TIMEOUT'));
  if (scenario === 'saved') server = server.map(note => ({ ...note, markedComplete: true }));
  if (scenario === 'unknown') vi.mocked(reportPlannerNotes).mockImplementation(async (_user, _signal, publish) => { publish?.({ status: 'failed', items: [], checkedAt: Date.now() }); return true; });
  const result = await session.set('1', true);
  expect(result.status).toBe(scenario === 'saved' ? 'saved' : scenario === 'unknown' ? 'uncertain' : 'failed');
  expect(setPlannerNoteCompletion).toHaveBeenCalledOnce();
  if (scenario === 'unknown') expect(publish.mock.calls.at(-1)![0].items[0].markedComplete).toBeNull();
  if (scenario === 'account') expect(controller.signal.aborted).toBe(true);
});

it('does not let an old list overwrite an accepted restore', async()=>{
  const publish=vi.fn();let deliver: (()=>void)|undefined;
  vi.mocked(reportPlannerNotes).mockImplementationOnce((_user,_signal,send)=>new Promise(resolve=>{deliver=()=>{send?.({status:'confirmed',items:[],checkedAt:Date.now()});resolve(true);};}));
  const session=startPlannerSession(user,controller.signal,publish);
  session.accept(note('3'),true);deliver!();await vi.advanceTimersByTimeAsync(0);
  expect(publish.mock.calls.at(-1)![0].items.map((n:PlannerNote)=>n.id)).toEqual(['3']);
  expect(reportPlannerNotes).toHaveBeenCalledOnce();
});
