import { describe, expect, it, vi } from 'vitest';
import { isCanvasUrl, handleReadyMessage, readyReplySchema, type ReadyMessage } from '../src/messaging/ready';

const extensionId = 'test-extension';
const frame: ReadyMessage = {
  protocolVersion: 1,
  requestId: '56ad582a-26b1-4337-a797-81f32789ea5f',
  type: 'FRAME_READY',
  contextId: null,
  accountKey: null,
  payload: {},
};
const frameSender = { id: extensionId, url: 'https://canvas.ssu.ac.kr/learningx/dashboard', tab: { id: 7 }, frameId: 12 };

describe('ready diagnostics', () => {
  it.each([0, 12])('acknowledges Canvas frame %i without parent registration', frameId => {
    const reply = handleReadyMessage(frame, { ...frameSender, frameId }, extensionId);
    expect(reply).toEqual({
      ok: true, requestId: frame.requestId,
      data: { type: 'FRAME_READY', pathname: '/learningx/dashboard', tabId: 7, frameId },
    });
    expect(readyReplySchema.safeParse(reply).success).toBe(true);
  });

  it.each([
    ['https://canvas.ssu.ac.kr/learningx/lti/dashboard/?tab=1#probe', '/learningx/lti/dashboard/'],
    ['https://canvas.ssu.ac.kr/', '/'],
    ['https://canvas.ssu.ac.kr/new-dashboard-path', '/new-dashboard-path'],
  ])('allows Canvas sender origins and returns only the pathname: %s', (url, pathname) => {
    expect(isCanvasUrl(url)).toBe(true);
    expect(handleReadyMessage(frame, { ...frameSender, url }, extensionId)).toMatchObject({
      ok: true, data: { pathname },
    });
  });

  it.each([
    'invalid', 'https://lms.ssu.ac.kr/mypage',
    'http://canvas.ssu.ac.kr/learningx/dashboard',
    'https://canvas.ssu.ac.kr:444/learningx/dashboard',
    'https://canvas.ssu.ac.kr.evil.example/learningx/dashboard',
  ])('rejects non-target URLs: %s', url => {
    expect(isCanvasUrl(url)).toBe(false);
    expect(handleReadyMessage(frame, { ...frameSender, url }, extensionId)).toMatchObject({
      ok: false, error: { code: 'INVALID_SENDER' },
    });
  });

  it.each([
    null, {}, { ...frame, protocolVersion: 2 }, { ...frame, requestId: 'invalid' },
    { ...frame, type: 'HOST_READY' },
    { ...frame, accountKey: 'another-account' },
    { ...frame, payload: { url: 'https://example.com' } }, { ...frame, extra: true },
  ])('rejects malformed or out-of-scope messages: %j', input => {
    expect(handleReadyMessage(input, frameSender, extensionId)).toMatchObject({
      ok: false, error: { code: 'INVALID_MESSAGE' },
    });
  });

  it.each([
    { ...frameSender, id: 'other-extension' },
    { url: frameSender.url, tab: { id: 7 }, frameId: 0 },
    { ...frameSender, frameId: -1 },
    { ...frameSender, frameId: 0.5 },
    { ...frameSender, tab: {} },
    { ...frameSender, tab: { id: -1 } },
    { ...frameSender, tab: { id: Number.NaN } },
    { id: extensionId, url: frameSender.url, tab: { id: 7 } },
  ])('rejects invalid sender metadata: %j', sender => {
    expect(handleReadyMessage(frame, sender, extensionId)).toMatchObject({
      ok: false, error: { code: 'INVALID_SENDER' },
    });
  });
});
it('validates messages under strict CSP without attempting dynamic functions', async () => {
  const { z } = await import('zod');
  z.config({ jitless: false });
  vi.resetModules();
  const blockedFunction = vi.fn(function blockedDynamicFunction() { throw new EvalError('CSP blocks dynamic functions'); });
  vi.stubGlobal('Function', blockedFunction);
  try {
    const { readyMessageSchema } = await import('../src/messaging/ready');
    expect(readyMessageSchema.safeParse(frame).success).toBe(true);
    expect(blockedFunction).not.toHaveBeenCalled();
  } finally {
    vi.unstubAllGlobals();
    z.config({ jitless: true });
  }
});
