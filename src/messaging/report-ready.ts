import { logger } from '../logging';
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
      logger.warn(type, code, 'READY_REJECTED', location.pathname);
      return;
    }
    logger.info(type, 'ACK', reply.data.data);
  } catch {
    logger.warn(type, 'READY_UNAVAILABLE', location.pathname);
  } finally {
    if (timeout !== undefined) clearTimeout(timeout);
  }
}
