import { browser } from 'wxt/browser';
import { personalRecordSchema, userSchema, type PersonalRecord, type PersonalView } from './model';
import { executePersonal } from './remote';
import type { CurrentUser } from '../lms/current-user';
export function startPersonalSession(user: CurrentUser, signal: AbortSignal, publish: (view: PersonalView) => void) {
  let syncing = false;
  let syncAgain = false;
  let lastSync = 0;
  let lastView: PersonalView | undefined;
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  let retryAttempt = 0;
  const send = async (type: 'PERSONAL_READ' | 'PERSONAL_SYNC' | 'PERSONAL_SET', record?: PersonalRecord) => {
    const reply = await browser.runtime.sendMessage({ type, user, ...(record ? { record } : {}) });
    if (!reply?.ok) throw new Error('LOCAL_STORAGE_FAILED');
    if (!signal.aborted && (reply.data.revision ?? 0) >= (lastView?.revision ?? 0)) {
      // A cached authentication failure must not abort the new authenticated session before rechecking it.
      lastView = type === 'PERSONAL_READ' && reply.data.status === 'auth' ? { ...reply.data, status: 'local' } : reply.data;
      publish(lastView!);
    }
    return reply.data as PersonalView;
  };
  const sync = async () => {
    if (signal.aborted) return;
    if (syncing) { syncAgain = true; return; }
    syncing = true; lastSync = Date.now();
    clearTimeout(retryTimer);
    try { await send('PERSONAL_SYNC'); }
    catch { if (!signal.aborted && lastView) { lastView = { ...lastView, status: 'failed' }; publish(lastView); } }
    finally {
      syncing = false;
      if (syncAgain && !signal.aborted) { syncAgain = false; void sync(); return; }
      if (!signal.aborted && lastView?.status === 'failed' && lastView.pending) {
        const delay = [5_000, 30_000, 120_000, 600_000][Math.min(retryAttempt++, 3)]!;
        retryTimer = setTimeout(() => { if (!document.hidden) void sync(); }, delay);
      } else retryAttempt = 0;
    }
  };
  const listener: Parameters<typeof browser.runtime.onMessage.addListener>[0] = (message, sender, reply) => {
    if (sender.id === browser.runtime.id && message?.type === 'PERSONAL_CHANGED' && message.user?.id === user.id && message.user?.loginId === user.loginId && !signal.aborted) { void send('PERSONAL_READ').catch(() => {}); return; }
    if (sender.id !== browser.runtime.id || message?.type !== 'PERSONAL_EXECUTE') return;
    const parsed = userSchema.safeParse(message.user);
    if (!parsed.success || parsed.data.id !== user.id || parsed.data.loginId !== user.loginId || signal.aborted) { reply({ ok: false, code: 'ACCOUNT_CHANGED' }); return; }
    const record = message.record === null ? null : personalRecordSchema.safeParse(message.record);
    if (record !== null && !record.success) { reply({ ok: false, code: 'INVALID_RESPONSE' }); return; }
    void executePersonal(user, record === null ? null : record.data, signal).then(records => reply({ ok: true, records }), error => reply({ ok: false, code: error instanceof Error ? error.message : 'REQUEST_FAILED' }));
    return true;
  };
  browser.runtime.onMessage.addListener(listener);
  const resume = () => { if (!document.hidden && Date.now() - lastSync >= 30_000) void sync(); };
  const timer = setInterval(() => { if (!document.hidden) void sync(); }, 120_000);
  document.addEventListener('visibilitychange', resume); window.addEventListener('focus', resume);
  signal.addEventListener('abort', () => { clearInterval(timer); clearTimeout(retryTimer); document.removeEventListener('visibilitychange', resume); window.removeEventListener('focus', resume); browser.runtime.onMessage.removeListener(listener); }, { once: true });
  void send('PERSONAL_READ').then(sync).catch(() => { if (!signal.aborted) publish({ records: [], pending: 0, status: 'failed' }); });
  return { sync, set: async (record: PersonalRecord) => { if (signal.aborted) throw new Error('ACCOUNT_CHANGED'); await send('PERSONAL_SET', record); void sync(); } };
}
