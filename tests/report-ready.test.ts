import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { handleReadyMessage } from '../src/messaging/ready';
import { reportReady } from '../src/messaging/report-ready';

const sendMessage = vi.hoisted(() => vi.fn());
vi.mock('wxt/browser', () => ({ browser: { runtime: { sendMessage } } }));

beforeEach(() => {
  vi.useFakeTimers();
  sendMessage.mockReset();
  vi.stubGlobal('location', new URL('https://canvas.ssu.ac.kr/learningx/dashboard'));
  vi.spyOn(console, 'info').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it('generates a request accepted by the ready handler and logs the acknowledgement', async () => {
  sendMessage.mockImplementation((message: unknown) => Promise.resolve(handleReadyMessage(message, {
    id: 'extension', url: location.href, tab: { id: 7 }, frameId: 0,
  }, 'extension')));
  await reportReady();
  expect(console.info).toHaveBeenCalledWith('[ssu-lms-helper]', 'FRAME_READY', 'ACK', {
    type: 'FRAME_READY', pathname: '/learningx/dashboard', tabId: 7, frameId: 0,
  });
  expect(console.warn).not.toHaveBeenCalled();
  expect(vi.getTimerCount()).toBe(0);
});

it.each([
  {
    response: undefined,
    code: 'INVALID_REPLY',
  },
  {
    response: {
      ok: false, requestId: '56ad582a-26b1-4337-a797-81f32789ea5f',
      error: { code: 'INVALID_SENDER', retryable: false, message: 'Do not log this response detail' },
    },
    code: 'INVALID_SENDER',
  },
  {
    response: {
      ok: true, requestId: '56ad582a-26b1-4337-a797-81f32789ea5f',
      data: { type: 'FRAME_READY', pathname: '/learningx/dashboard', tabId: 7, frameId: 0 },
    },
    code: 'REQUEST_ID_MISMATCH',
  },
])('reports only a validated rejection code: $code', async ({ response, code }) => {
  sendMessage.mockResolvedValue(response);
  await reportReady();
  expect(console.warn).toHaveBeenCalledExactlyOnceWith(
    '[ssu-lms-helper]', 'FRAME_READY', code, 'READY_REJECTED', '/learningx/dashboard',
  );
  expect(console.info).not.toHaveBeenCalled();
  expect(vi.getTimerCount()).toBe(0);
});

it('finishes a missing response after ten seconds and clears the timer', async () => {
  sendMessage.mockReturnValue(new Promise(() => {}));
  const pending = reportReady();
  await vi.advanceTimersByTimeAsync(9_999);
  expect(console.warn).not.toHaveBeenCalled();
  expect(console.info).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  await pending;
  expect(console.warn).toHaveBeenCalledExactlyOnceWith(
    '[ssu-lms-helper]', 'FRAME_READY', 'READY_UNAVAILABLE', '/learningx/dashboard',
  );
  expect(vi.getTimerCount()).toBe(0);
});

it('handles a rejected send without logging the error detail and clears the timer', async () => {
  sendMessage.mockRejectedValue(new Error('Do not log this transport error detail'));
  await expect(reportReady()).resolves.toBeUndefined();
  expect(console.warn).toHaveBeenCalledExactlyOnceWith(
    '[ssu-lms-helper]', 'FRAME_READY', 'READY_UNAVAILABLE', '/learningx/dashboard',
  );
  expect(console.info).not.toHaveBeenCalled();
  expect(vi.getTimerCount()).toBe(0);
});

it('does not send a ready request from the outer LMS page', async () => {
  vi.stubGlobal('location', new URL('https://lms.ssu.ac.kr/mypage'));
  await reportReady();
  expect(sendMessage).not.toHaveBeenCalled();
  expect(vi.getTimerCount()).toBe(0);
});
