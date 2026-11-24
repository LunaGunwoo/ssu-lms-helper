// @vitest-environment happy-dom
import {afterEach,expect,it,vi} from 'vitest';
import {visiblePoll} from '../src/lms/visible-poll';
afterEach(()=>{vi.restoreAllMocks();vi.useRealTimers();});
it('moves the next deadline after a focus refresh instead of issuing another request one second later',async()=>{
  vi.useFakeTimers();vi.setSystemTime(1_000_000);vi.spyOn(document,'hidden','get').mockReturnValue(false);
  const abort=new AbortController(), times:number[]=[];
  const run=async()=>{times.push(Date.now());poll.started();};
  const poll=visiblePoll(run,abort.signal);
  await run();await vi.advanceTimersByTimeAsync(119000);window.dispatchEvent(new Event('focus'));
  await vi.advanceTimersByTimeAsync(1000);expect(times).toEqual([1000000,1119000]);
  await vi.advanceTimersByTimeAsync(119000);expect(times).toEqual([1000000,1119000,1239000]);
  abort.abort();expect(vi.getTimerCount()).toBe(0);
});
