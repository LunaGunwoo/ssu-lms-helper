import {browser} from 'wxt/browser';
// A bootstrap snapshot belongs only to this controller cohort, never to later sessions.
const snapshots = new WeakMap<AbortSignal, Promise<Record<string, unknown>>>();
export function preparePlannerJournal(signal: AbortSignal) {
  const read = Promise.resolve().then(() => browser.storage.local.get(null));
  snapshots.set(signal,read);
  // Each controller reports bootstrap failure through its existing UI state.
  void read.catch(()=>{});
}
export function readPlannerJournal(signal: AbortSignal) {
  return snapshots.get(signal) ?? browser.storage.local.get(null);
}
