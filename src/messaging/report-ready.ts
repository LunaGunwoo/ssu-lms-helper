import { browser } from 'wxt/browser';
import { isCanvasUrl, readyReplySchema, type ReadyMessage } from './ready';

export async function reportReady(): Promise<void> {
  if (!isCanvasUrl(location.href)) return;
  const type = 'FRAME_READY';

  const message: ReadyMessage = {
    protocolVersion: 1,
    requestId: crypto.randomUUID(),
    type,
    contextId: null,
    accountKey: null,
    payload: {},
  };
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    const response: unknown = await Promise.race([
      browser.runtime.sendMessage(message),
      new Promise<never>((_, reject) => {
        timeout = setTimeout(() => reject(new Error('timeout')), 10_000);
      }),
    ]);
    const reply = readyReplySchema.safeParse(response);
    if (!reply.success || !reply.data.ok || reply.data.requestId !== message.requestId) {
      const code = !reply.success ? 'INVALID_REPLY' :
        !reply.data.ok ? reply.data.error.code : 'REQUEST_ID_MISMATCH';
      console.warn('[ssu-lms-helper]', type, location.pathname, 'READY_REJECTED', code);
      return;
    }
    console.info('[ssu-lms-helper]', type, 'ACK', reply.data.data);
  } catch {
    console.warn('[ssu-lms-helper]', type, location.pathname, 'READY_UNAVAILABLE');
  } finally {
    if (timeout !== undefined) clearTimeout(timeout);
  }
}
