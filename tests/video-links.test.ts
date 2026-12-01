import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createVideoResolver } from '../src/lms/video-links';
import { getVideos, type VideoResult } from '../src/lms/modules';
import { getCurrentUser } from '../src/lms/current-user';
import { LmsRequestError } from '../src/lms/client';

vi.mock('../src/lms/modules', () => ({ getVideos: vi.fn() }));
vi.mock('../src/lms/current-user', () => ({ getCurrentUser: vi.fn() }));
const user = { id: '42', loginId: 'fixture' };
const source = { key: 'video:["1","0","0","101",true]', courseId: '1', type: '동영상' as const };
const result = (ids = ['1001']): VideoResult => ({ items: [{ id: '101', courseId: '1', title: 'Fixture', due: { kind: 'none' }, unlock: { kind: 'none' }, published: true, accessAllowed: true, completed: false, completionDeterminable: true, attendanceStatus: 'none', mediaType: 'movie', moduleItemIds: ids }], invalidItems: 0, unsupportedItems: 0, unknownItems: 0 });
let controller: AbortController;
beforeEach(() => {
  controller = new AbortController();
  vi.mocked(getVideos).mockReset().mockResolvedValue(result());
  vi.mocked(getCurrentUser).mockReset().mockResolvedValue(user);
});
afterEach(() => controller.abort());

it('lazily shares the clicked course lookup and verifies the user even on cache hits', async () => {
  const resolve = createVideoResolver(user, controller.signal);
  expect(getVideos).not.toHaveBeenCalled();
  const target = { courseId: '1', moduleItemId: '1001', toolId: '90' };
  expect(await Promise.all([resolve(source, '90'), resolve(source, '90')])).toEqual([target, target]);
  expect(await resolve(source, '90')).toEqual(target);
  expect(getVideos).toHaveBeenCalledExactlyOnceWith('1', controller.signal);
  expect(getCurrentUser).toHaveBeenCalledTimes(3);
  const anotherScope = createVideoResolver(user, new AbortController().signal);
  await anotherScope(source, '90');
  expect(getVideos).toHaveBeenCalledTimes(2);
});
it.each(['missing', 'ambiguous', 'course', 'id', 'failure'] as const)('retains successful module data after a mapping failure: %s', async scenario => {
    const first = result(scenario === 'ambiguous' ? ['1001', '1002'] : scenario === 'missing' ? [] : ['1001']);
    if (scenario === 'course') first.items[0]!.courseId = '2';
    if (scenario === 'id') first.items[0]!.id = '102';
    if (scenario === 'failure') vi.mocked(getVideos).mockRejectedValueOnce(new LmsRequestError('REQUEST_FAILED'));
    else vi.mocked(getVideos).mockResolvedValueOnce(first);
    const resolve = createVideoResolver(user, controller.signal);
    await expect(resolve(source, '90')).rejects.toBeInstanceOf(LmsRequestError);
    expect(getCurrentUser).toHaveBeenCalledOnce();
    if (scenario === 'failure') {
      expect(await resolve(source, '90')).toMatchObject({ moduleItemId: '1001' });
      expect(getVideos).toHaveBeenCalledTimes(2);
    } else {
      await expect(resolve(source, '90')).rejects.toBeInstanceOf(LmsRequestError);
      expect(getVideos).toHaveBeenCalledOnce();
    }
});
it('isolates module access errors when the profile is still valid, but rejects account changes and profile failures', async () => {
  const resolve = createVideoResolver(user, controller.signal);
  vi.mocked(getVideos).mockRejectedValueOnce(new LmsRequestError('AUTH_REQUIRED', 403));
  await expect(resolve(source, '90')).rejects.toMatchObject({ code: 'REQUEST_FAILED', status: 403 });
  await resolve(source, '90');
  vi.mocked(getCurrentUser).mockResolvedValueOnce({ ...user, loginId: 'other' });
  await expect(resolve(source, '90')).rejects.toMatchObject({ code: 'ACCOUNT_CHANGED' });
  vi.mocked(getCurrentUser).mockRejectedValueOnce(new LmsRequestError('REQUEST_FAILED'));
  await expect(resolve(source, '90')).rejects.toMatchObject({ code: 'AUTH_REQUIRED' });
});
it('rejects malformed locators and absent tool configuration without making requests', async () => {
  const resolve = createVideoResolver(user, controller.signal);
  await expect(resolve({ ...source, courseId: '2' }, '90')).rejects.toMatchObject({ code: 'INVALID_RESPONSE' });
  await expect(resolve(source, null)).rejects.toMatchObject({ code: 'INVALID_RESPONSE' });
  expect(getVideos).not.toHaveBeenCalled(); expect(getCurrentUser).not.toHaveBeenCalled();
});
it('discards a late module response after scope cancellation without checking the account', async () => {
  let finish!: (value: VideoResult) => void;
  vi.mocked(getVideos).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  const pending = createVideoResolver(user, controller.signal)(source, '90');
  const rejected = expect(pending).rejects.toBeDefined();
  controller.abort(); finish(result()); await rejected;
  expect(getCurrentUser).not.toHaveBeenCalled();
});
