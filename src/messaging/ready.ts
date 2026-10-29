import { z } from 'zod';

// Both entrypoints load this module before creating any Zod object schemas.
z.config({ jitless: true });

export const PAGE_MATCHES = ['https://canvas.ssu.ac.kr/*'];

const readyTypeSchema = z.literal('FRAME_READY');

// 메시지를 보낼 수 있는 출처만 판정한다. 대시보드 실행 여부는 실제 DOM으로 결정한다.
export function isCanvasUrl(href: string): boolean {
  try {
    return new URL(href).origin === 'https://canvas.ssu.ac.kr';
  } catch {
    return false;
  }
}

export const readyMessageSchema = z.strictObject({
  protocolVersion: z.literal(1),
  requestId: z.uuid(),
  type: readyTypeSchema,
  contextId: z.null(),
  accountKey: z.null(),
  payload: z.strictObject({}),
});
export type ReadyMessage = z.infer<typeof readyMessageSchema>;

export const readyReplySchema = z.discriminatedUnion('ok', [
  z.strictObject({
    ok: z.literal(true),
    requestId: z.uuid(),
    data: z.strictObject({
      type: readyTypeSchema,
      pathname: z.string(),
      tabId: z.int().nonnegative(),
      frameId: z.int().nonnegative(),
    }),
  }),
  z.strictObject({
    ok: z.literal(false),
    requestId: z.string(),
    error: z.strictObject({
      code: z.enum(['INVALID_MESSAGE', 'INVALID_SENDER']),
      retryable: z.literal(false),
      message: z.string(),
    }),
  }),
]);
export type ReadyReply = z.infer<typeof readyReplySchema>;

interface ReadySender {
  id?: string | undefined;
  url?: string | undefined;
  tab?: { id?: number | undefined } | undefined;
  frameId?: number | undefined;
}

export function handleReadyMessage(
  input: unknown,
  sender: ReadySender,
  extensionId: string,
): ReadyReply {
  const parsed = readyMessageSchema.safeParse(input);
  if (!parsed.success) {
    return {
      ok: false,
      requestId: '',
      error: { code: 'INVALID_MESSAGE', retryable: false, message: '진단 메시지 형식 오류' },
    };
  }
  const message = parsed.data;
  const tabId = sender.tab?.id;
  const frameId = sender.frameId;
  if (
    !extensionId || sender.id !== extensionId ||
    !sender.url || !isCanvasUrl(sender.url) ||
    !Number.isSafeInteger(tabId) || tabId === undefined || tabId < 0 ||
    !Number.isSafeInteger(frameId) || frameId === undefined || frameId < 0
  ) {
    return {
      ok: false,
      requestId: message.requestId,
      error: { code: 'INVALID_SENDER', retryable: false, message: '허용되지 않은 발신자' },
    };
  }
  return {
    ok: true,
    requestId: message.requestId,
    data: { type: message.type, pathname: new URL(sender.url).pathname, tabId, frameId },
  };
}
