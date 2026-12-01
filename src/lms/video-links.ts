import { LmsRequestError } from './client';
import { getCurrentUser, type CurrentUser } from './current-user';
import { getVideos, type VideoResult } from './modules';
import { learningListLink, videoLocator } from './source-links';
import type { PersonalSnapshot } from '../personal/model';
import { readAcademic } from './shared-read';

// One resolver per account and collection scope; the owner aborts it on refresh or scope change.
export function createVideoResolver(user: CurrentUser, signal: AbortSignal) {
  const courses = new Map<string, Promise<VideoResult>>();
  return async (source: Pick<PersonalSnapshot, 'key' | 'courseId' | 'type'>, toolId: string | null) => {
    signal.throwIfAborted();
    const locator = videoLocator(source);
    if (!locator || !learningListLink(source.courseId, toolId)) throw new LmsRequestError('INVALID_RESPONSE');
    let request = courses.get(source.courseId);
    if (!request) { request = readAcademic<VideoResult>({kind:'modules',course:source.courseId}, signal, () => getVideos(source.courseId, signal)); courses.set(source.courseId, request); }
    let moduleItemId: string | undefined, failure: unknown;
    try {
      const result = await request.catch(error => {if (courses.get(source.courseId) === request) courses.delete(source.courseId); throw error;});
      const item = result.items.find(video => video.courseId === source.courseId && video.id === locator.componentId);
      if (item?.moduleItemIds.length !== 1) throw new LmsRequestError('INVALID_RESPONSE');
      moduleItemId = item.moduleItemIds[0];
    } catch (error) {
      failure = error;

    }
    signal.throwIfAborted();
    let current: CurrentUser;
    try { current = await getCurrentUser(signal); }
    catch { signal.throwIfAborted(); throw new LmsRequestError('AUTH_REQUIRED'); }
    signal.throwIfAborted();
    if (current.id !== user.id || current.loginId !== user.loginId) throw new LmsRequestError('ACCOUNT_CHANGED');
    if (failure) {
      if (failure instanceof LmsRequestError && failure.code === 'AUTH_REQUIRED') throw new LmsRequestError('REQUEST_FAILED', failure.status);
      throw failure;
    }
    return { courseId: source.courseId, moduleItemId: moduleItemId!, toolId: toolId! };
  };
}
