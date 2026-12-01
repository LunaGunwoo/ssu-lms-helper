import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { getVideos } from '../src/lms/modules';

const url = 'https://canvas.ssu.ac.kr/learningx/api/v1/courses/10/modules?include_detail=true';
const fetchMock = vi.fn<typeof fetch>();
let controller: AbortController;

function video(id = 101, moduleItemId = 1001) {
  return {
    module_item_id: moduleItemId, title: ' Fixture video ', content_type: 'attendance_item', content_id: id,
    published: null, completed: true, completion_determinable: true, attendance_status: 'attendance',
    url: 'Private player URL', content_data: {
      item_id: id, course_id: 10, use_attendance: true, item_content_type: 'commons',
      item_content_data: { content_type: 'readystream', view_url: 'Private signed URL' },
      published: true, opened: true, due_at: '2026-10-20T23:59:37+09:00', unlock_at: null,
      lock_at: '2027-01-01T00:00:00Z', late_at: '2026-10-30T00:00:00Z', description: 'Private description',
    },
  };
}

const moduleWith = (items: unknown[]) => ({ module_id: 1, module_items: items });
function response(data: unknown, status = 200): Response {
  return Object.defineProperty(new Response('while(1);' + JSON.stringify(data), { status }), 'url', { value: url });
}

beforeEach(() => {
  vi.useFakeTimers();
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
  vi.stubGlobal('document', { cookie: 'xn_api_token=fixture%3Dtoken' });
  vi.spyOn(console, 'info').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  controller = new AbortController();
});

afterEach(() => {
  controller.abort();
  expect(console.info).not.toHaveBeenCalled();
  expect(console.warn).not.toHaveBeenCalled();
  expect(vi.getTimerCount()).toBe(0);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it('fetches one course with LearningX authentication and normalizes only the allowed video fields', async () => {
  const types = ['movie', 'mp4', 'everlec', 'readystream'];
  fetchMock.mockResolvedValue(response([moduleWith(types.map((content_type, index) => {
    const item = video(index + 1, index + 100);
    return { ...item, content_data: { ...item.content_data, item_content_data: { ...item.content_data.item_content_data, content_type } } };
  }))]));
  await expect(getVideos('10', controller.signal)).resolves.toEqual({
    items: types.map((mediaType, index) => ({
      id: String(index + 1), courseId: '10', title: 'Fixture video',
      due: { kind: 'known', at: '2026-10-20T14:59:37.000Z' }, unlock: { kind: 'none' },
      published: true, accessAllowed: true, completed: true, completionDeterminable: true,
      attendanceStatus: 'attendance', mediaType, moduleItemIds: [String(index + 100)],
    })), invalidItems: 0, unsupportedItems: 0, unknownItems: 0,
  });
  expect(fetchMock).toHaveBeenCalledExactlyOnceWith(url, {
    credentials: 'same-origin', headers: { Accept: 'application/json', Authorization: 'Bearer fixture=token' }, signal: expect.any(AbortSignal),
  });
});

it('excludes assignments, non-attendance media and PDFs while reporting unsupported attendance content', async () => {
  const item = video();
  fetchMock.mockResolvedValue(response([moduleWith([
    { content_type: 'assignment', content_data: null },
    { ...item, content_data: { ...item.content_data, use_attendance: false } },
    { ...item, content_data: { ...item.content_data, item_content_data: { content_type: 'pdf' } } },
    { ...item, content_data: { ...item.content_data, item_content_type: 'zoom' } },
    { ...item, content_data: { ...item.content_data, item_content_data: { content_type: 'future_media' } } },
    item,
  ])]));
  await expect(getVideos('10', controller.signal)).resolves.toMatchObject({
    items: [expect.objectContaining({ id: '101' })], invalidItems: 0, unsupportedItems: 2, unknownItems: 0,
  });
});

it('deduplicates attendance IDs across modules, merges unique references and keeps distinct IDs with the same title', async () => {
  fetchMock.mockResolvedValue(response([
    moduleWith([video(), video()]),
    moduleWith([{ ...video(101, 1002), content_data: { ...video().content_data, item_id: '101' }, completed: false }, video(102, 1003)]),
  ]));
  const result = await getVideos('10', controller.signal);
  expect(result.items.map(item => ({ id: item.id, completed: item.completed, refs: item.moduleItemIds }))).toEqual([
    { id: '101', completed: true, refs: ['1001', '1002'] }, { id: '102', completed: true, refs: ['1003'] },
  ]);
  expect(result).toMatchObject({ invalidItems: 0, unsupportedItems: 0, unknownItems: 0 });
});

it.each([
  { itemId: '101', contentId: 202, expected: '101' },
  { itemId: undefined, contentId: '202', expected: '202' },
  { itemId: null, contentId: 202, expected: '202' },
])('uses the attendance ID first and falls back only when it is absent: %j', async ({ itemId, contentId, expected }) => {
  const item = video();
  fetchMock.mockResolvedValue(response([moduleWith([{
    ...item, module_item_id: undefined, content_id: contentId,
    content_data: { ...item.content_data, item_id: itemId, course_id: undefined },
  }])]));
  const result = await getVideos('10', controller.signal);
  expect(result.items[0]).toMatchObject({ id: expected, courseId: '10', moduleItemIds: [] });
});

it('isolates damaged identities and mismatched courses without using module IDs as attendance IDs', async () => {
  const item = video();
  fetchMock.mockResolvedValue(response([moduleWith([
    { ...item, title: '' },
    { ...item, content_data: { ...item.content_data, item_id: 0 } },
    { ...item, content_data: { ...item.content_data, item_id: Number.MAX_SAFE_INTEGER + 1 } },
    { ...item, content_data: { ...item.content_data, item_id: 'bad' } },
    { ...item, content_id: undefined, content_data: { ...item.content_data, item_id: undefined } },
    { ...item, content_data: { ...item.content_data, course_id: 11 } },
    { ...item, module_item_id: 0 },
    item,
  ])]));
  await expect(getVideos('10', controller.signal)).resolves.toMatchObject({
    items: [expect.objectContaining({ id: '101' })], invalidItems: 7, unsupportedItems: 0, unknownItems: 0,
  });
});

it('keeps internal restriction flags and completion/attendance contradictions without classifying completion', async () => {
  const item = video();
  fetchMock.mockResolvedValue(response([moduleWith([
    { ...item, completed: false, content_data: { ...item.content_data, published: false, opened: false } },
    { ...video(102, 1002), published: false, attendance_status: 'absent' },
  ])]));
  const result = await getVideos('10', controller.signal);
  expect(result.items.map(({ published, accessAllowed, completed, attendanceStatus }) => ({ published, accessAllowed, completed, attendanceStatus }))).toEqual([
    { published: false, accessAllowed: false, completed: false, attendanceStatus: 'attendance' },
    { published: true, accessAllowed: true, completed: true, attendanceStatus: 'absent' },
  ]);
  expect(result.unknownItems).toBe(0);
});

it('preserves absent, missing and invalid dates, flags and new attendance states as distinct values', async () => {
  const item = video();
  fetchMock.mockResolvedValue(response([moduleWith([
    { ...item, completed: undefined, completion_determinable: 'true', attendance_status: 'future_state', content_data: {
      ...item.content_data, due_at: undefined, unlock_at: '2026-02-30T00:00:00Z', published: 'false', opened: undefined,
    } },
    { ...video(102, 1002), attendance_status: undefined, content_data: {
      ...item.content_data, item_id: 102, due_at: '2026-10-20T23:59:37', unlock_at: null, published: null, opened: false,
    } },
  ])]));
  const result = await getVideos('10', controller.signal);
  expect(result.items[0]).toMatchObject({
    due: { kind: 'unknown', reason: 'missing' }, unlock: { kind: 'unknown', reason: 'invalid' },
    published: null, accessAllowed: null, completed: null, completionDeterminable: null, attendanceStatus: 'unknown',
  });
  expect(result.items[1]).toMatchObject({
    due: { kind: 'unknown', reason: 'invalid' }, unlock: { kind: 'none' }, published: null, accessAllowed: false, attendanceStatus: 'unknown',
  });
  expect(result.unknownItems).toBe(2);
});

it('distinguishes valid empty modules from broken list structures, even after a valid module', async () => {
  for (const data of [[], [moduleWith([])]]) {
    fetchMock.mockResolvedValueOnce(response(data));
    await expect(getVideos('10', controller.signal)).resolves.toEqual({ items: [], invalidItems: 0, unsupportedItems: 0, unknownItems: 0 });
  }
  for (const data of [{ modules: [] }, [null], [moduleWith([video()]), {}], [{ module_items: null }]]) {
    fetchMock.mockResolvedValueOnce(response(data));
    await expect(getVideos('10', controller.signal)).rejects.toMatchObject({ code: 'INVALID_RESPONSE' });
  }
});

it('isolates malformed items and attendance metadata instead of interpreting them as supported videos', async () => {
  fetchMock.mockResolvedValue(response([moduleWith([
    null, 42, {}, { content_type: 'attendance_item', content_data: null },
    { content_type: 'attendance_item', content_data: { use_attendance: 'true' } },
    video(),
  ])]));
  await expect(getVideos('10', controller.signal)).resolves.toMatchObject({ items: [expect.objectContaining({ id: '101' })], invalidItems: 5 });
});

it('rejects malformed course IDs and already cancelled work before sending a request', async () => {
  for (const id of ['0', '../10']) await expect(getVideos(id, controller.signal)).rejects.toMatchObject({ code: 'INVALID_RESPONSE' });
  controller.abort();
  await expect(getVideos('10', controller.signal)).rejects.toThrow();
  expect(fetchMock).not.toHaveBeenCalled();
});

it.each([
  { status: 403, code: 'AUTH_REQUIRED' },
  { status: 503, code: 'REQUEST_FAILED' },
])('propagates request failures rather than returning zero videos: $status', async ({ status, code }) => {
  fetchMock.mockResolvedValue(response({}, status));
  await expect(getVideos('10', controller.signal)).rejects.toMatchObject({ code, status });
  expect(fetchMock).toHaveBeenCalledOnce();
});

it('discards a late response after cancellation', async () => {
  let complete!: () => void;
  let requestSignal!: AbortSignal;
  fetchMock.mockImplementation(async (_input, init) => {
    requestSignal = init!.signal!;
    return new Promise(resolve => { complete = () => resolve(response([moduleWith([video()])])); });
  });
  const pending = expect(getVideos('10', controller.signal)).rejects.toThrow();
  controller.abort();
  expect(requestSignal.aborted).toBe(true);
  complete();
  await pending;
});

it('uses the shared request timeout instead of reporting a successful empty response', async () => {
  fetchMock.mockImplementation(async (_input, init) => new Promise((_resolve, reject) => {
    init!.signal!.addEventListener('abort', () => reject(init!.signal!.reason), { once: true });
  }));
  const pending = expect(getVideos('10', controller.signal)).rejects.toMatchObject({ code: 'REQUEST_TIMEOUT' });
  await vi.advanceTimersByTimeAsync(15_000);
  await pending;
});
