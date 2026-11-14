import { expect, it, vi } from 'vitest';
import { handleOpenVideo } from '../src/messaging/open-video';

const message = { type: 'OPEN_VIDEO', courseId: '1', moduleItemId: '1001', toolId: '90' };
const sender = { id: 'extension', url: 'https://canvas.ssu.ac.kr/learningx/lti/dashboard', tab: { id: 2, windowId: 3 }, frameId: 4 };
it('opens a fixed-origin module link in the originating window and reports tab creation failure without retrying', async () => {
  const open = vi.fn(async (_options: { url: string; windowId: number }) => ({}));
  expect(await handleOpenVideo(message, sender, 'extension', open)).toEqual({ ok: true });
  const options = open.mock.calls[0]![0]!;
  expect(options.windowId).toBe(3);
  const url = new URL(options.url);
  expect(url.origin + url.pathname).toBe('https://canvas.ssu.ac.kr/courses/1/modules/items/1001');
  expect(url.searchParams.get('return_url')).toBe('/courses/1/external_tools/90');
  open.mockRejectedValueOnce(new Error('window closed'));
  expect(await handleOpenVideo(message, sender, 'extension', open)).toEqual({ ok: false });
  expect(open).toHaveBeenCalledTimes(2);
});
it.each([
  null, { ...message, courseId: '../1' }, { ...message, moduleItemId: '0' },
  { ...message, toolId: '90/other' }, { ...message, href: 'https://example.com' },
])('rejects invalid payloads without opening any tab: %j', async input => {
  const open = vi.fn();
  expect(await handleOpenVideo(input, sender, 'extension', open)).toEqual({ ok: false });
  expect(open).not.toHaveBeenCalled();
});
it.each([
  { ...sender, id: 'other' }, { ...sender, url: 'https://lms.ssu.ac.kr/mypage' },
  { ...sender, url: 'https://canvas.ssu.ac.kr.evil.example/' }, { ...sender, frameId: -1 },
  { ...sender, tab: { id: 2 } }, { ...sender, tab: { id: -1, windowId: 3 } },
])('rejects untrusted or incomplete senders: %j', async untrusted => {
  const open = vi.fn();
  expect(await handleOpenVideo(message, untrusted, 'extension', open)).toEqual({ ok: false });
  expect(open).not.toHaveBeenCalled();
});
