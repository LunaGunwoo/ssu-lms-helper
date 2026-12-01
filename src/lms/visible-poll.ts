// One movable deadline, rather than independent focus and interval schedules.
export function visiblePoll(run: () => Promise<unknown>, signal: AbortSignal) {
  let last = 0, timer: ReturnType<typeof setTimeout> | undefined;
  const schedule = (delay = Math.max(1, last + 120000 - Date.now())) => {
    clearTimeout(timer);
    if (!signal.aborted) timer = setTimeout(() => {
      timer = undefined;
      if (!document.hidden) void run().finally(() => {if (!timer && !signal.aborted) schedule(120000);});
      else schedule(120000);
    }, delay);
  };
  const resume = () => {if (!document.hidden && Date.now()-last >= 30000) void run();};
  document.addEventListener('visibilitychange',resume); window.addEventListener('focus',resume);
  signal.addEventListener('abort',()=>{clearTimeout(timer);document.removeEventListener('visibilitychange',resume);window.removeEventListener('focus',resume);},{once:true});
  return {started(){last=Date.now();schedule();}};
}
