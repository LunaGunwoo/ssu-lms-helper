import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { getPendingVideos, reportPendingVideos, type VideoScope } from '../src/lms/pending-videos';
import { setDebugEnabled } from '../src/logging';
import { createVideoResolver } from '../src/lms/video-links';
import { personalRows, videoSection, emptySection } from '../src/ui/model';

const fetchMock = vi.fn<typeof fetch>();
const endpoint = 'https://canvas.ssu.ac.kr/learningx/api/v1/learn_activities/to_dos';
const user = { id: '42', loginId: 'fixture-login' };
const profile = { id: 42, login_id: 'fixture-login' };
const course = (id = '1', termId = '10', ended = false) => ({ id, termId, ended, name: `Course ${id}` });
const video = (componentId = 101) => ({
  component_type: 'commons', commons_type: 'movie', component_id: componentId,
  section_id: 20, unit_id: 30, generated_from_lecture_content: false,
  title: ' Fixture video ', due_date: '2026-10-20T23:59:37+09:00', privateDetail: 'Private fixture',
});
const payload = (items: unknown[] = [video()]) => ({ to_dos: [{ course_id: 1, todo_list: items }] });
let controller: AbortController;

it('filters confirmed restrictions, retains unknowns and reuses the checked modules on click', async () => {
  const start = Date.parse('2026-10-21T01:00:00Z');
  vi.setSystemTime(start - 1000);
  const moduleItem = (id: number, fields = {}, moduleId = id + 100) => ({
    module_item_id: moduleId, content_type: 'attendance_item', title: 'Video',
    content_data: { item_id: id, course_id: 1, use_attendance: true, item_content_type: 'commons',
      item_content_data: { content_type: 'movie' }, published: true, opened: true, unlock_at: null, ...fields },
  });
  const future = { unlock_at: new Date(start).toISOString() };
  const feed = payload([1,2,3,4,5,6,7,8].map(video));
  feed.to_dos.push({ course_id: 2, todo_list: [video(1)] });
  fetchMock.mockImplementation(async input => {
    const url = String(input);
    if (url.endsWith('/profile')) return response(profile, url);
    if (url.includes('/to_dos')) return response(feed, url);
    if (url.includes('/courses/2/')) return response({}, url, 503);
    return response([{ module_items: [
      moduleItem(1), moduleItem(2, { published: false }), moduleItem(3, { opened: false }),
      moduleItem(4, future), moduleItem(5, { ...future, opened: false }), moduleItem(6, { opened: null }),
      moduleItem(7), moduleItem(7, {}, 700),
    ] }], url);
  });
  const scope: VideoScope = { unlocks: new Map(), modules: new Map() };
  const collect = async () => {
    const output = vi.fn();
    await reportPendingVideos(['10'], [course(), course('2'), course('3')], user, controller.signal, output, scope);
    const videos = videoSection(output.mock.calls[0]![0]);
    expect(videos.status).toBe('partial');
    return personalRows({ busy: false, message: '', videos, assignments: emptySection() }).todo;
  };
  const rows = await collect();
  expect(rows).toHaveLength(5);
  expect(rows.map(row => row.note)).toEqual(['', ...Array(4).fill('접근 정보 확인 필요')]);
  expect(scope.unlocks.get('1')).toBe(start);
  const resolve = createVideoResolver(user, controller.signal, scope.modules);
  await expect(resolve({ key: rows[0]!.key, courseId: '1', type: '동영상' }, '90')).resolves.toMatchObject({ moduleItemId: '101' });
  expect(fetchMock.mock.calls.filter(([url]) => String(url).includes('/modules?'))).toHaveLength(2);
  vi.setSystemTime(start);
  const opened = await collect();
  expect(scope.unlocks.size).toBe(0);
  expect(opened).toHaveLength(6);
  expect(opened.filter(row => !row.note).map(row => JSON.parse(row.key.slice(6))[3])).toEqual(['1','4']);
});

it('keeps video requests and callbacks identical across logging modes', async () => {
  fetchMock.mockImplementation(async input => response(String(input).includes('/profile') ? profile : payload(), String(input)));
  const output = vi.fn(); const formatter = vi.spyOn(Intl, 'DateTimeFormat');
  setDebugEnabled(false);
  const first = await reportPendingVideos(['10'], [course()], user, controller.signal, output);
  const calls = fetchMock.mock.calls.map(call => call[0]);
  expect(formatter).not.toHaveBeenCalled();
  expect(console.info).not.toHaveBeenCalled(); expect(console.table).not.toHaveBeenCalled();
  fetchMock.mockClear(); setDebugEnabled(true);
  expect(await reportPendingVideos(['10'], [course()], user, controller.signal, output)).toBe(first);
  expect(output.mock.calls[1]![0]).toEqual(output.mock.calls[0]![0]);
  expect(fetchMock.mock.calls.map(call => call[0])).toEqual(calls);
  expect(console.table).toHaveBeenCalledOnce();
});

function response(data: unknown, url = endpoint, status = 200) {
  return Object.defineProperty(new Response('while(1);' + JSON.stringify(data), { status }), 'url', { value: url });
}

beforeEach(() => {
  vi.useFakeTimers();
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
  vi.stubGlobal('document', { cookie: 'xn_api_token=fixture%3Dtoken' });
  vi.spyOn(console, 'info').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'table').mockImplementation(() => {});
  controller = new AbortController();
});

afterEach(() => {
  controller.abort();
  expect(vi.getTimerCount()).toBe(0);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it('requests all selected terms once, joins course names and returns the item list with original locators', async () => {
  fetchMock.mockResolvedValue(response({ to_dos: [
    { course_id: 1, todo_list: [video()] },
    { course_id: '2', todo_list: [{ ...video(102), commons_type: 'readystream', due_date: null, section_id: null, unit_id: undefined }] },
    { course_id: 3, todo_list: [video()] },
    { course_id: 4, todo_list: [video()] },
    { course_id: 99, todo_list: [video()] },
  ], total_count: 5, total_unread_messages: 99 }));
  await expect(getPendingVideos(['10', '20', '10'], [course(), course('2', '20'), course('3', '10', true), course('4', '99')], controller.signal)).resolves.toEqual({
    items: [
      { courseId: '1', courseName: 'Course 1', title: 'Fixture video', due: { kind: 'known', at: '2026-10-20T14:59:37.000Z' },
        componentId: '101', sectionId: '20', unitId: '30', generatedFromLectureContent: false, mediaType: 'movie' },
      { courseId: '2', courseName: 'Course 2', title: 'Fixture video', due: { kind: 'none' },
        componentId: '102', sectionId: null, unitId: null, generatedFromLectureContent: false, mediaType: 'readystream' },
    ], invalidItems: 0, unsupportedItems: 0,
  });
  expect(fetchMock).toHaveBeenCalledExactlyOnceWith(`${endpoint}?term_ids%5B%5D=10&term_ids%5B%5D=20`, {
    credentials: 'same-origin', headers: { Accept: 'application/json', Authorization: 'Bearer fixture=token' }, signal: expect.any(AbortSignal),
  });
  expect(console.info).not.toHaveBeenCalled();
  expect(console.table).not.toHaveBeenCalled();
});

it('keeps only supported videos and deduplicates full locators rather than titles or component IDs alone', async () => {
  fetchMock.mockResolvedValue(response(payload([
    video(), video(), { ...video(), unit_id: 31 }, video(102),
    { ...video(103), commons_type: 'mp4' }, { ...video(104), commons_type: 'everlec' },
    { component_type: 'assignment' }, { component_type: 'video_conference' },
    { ...video(), commons_type: 'pdf' }, { ...video(), commons_type: 'future_media' }, { ...video(), commons_type: undefined },
  ])));
  const result = await getPendingVideos(['10'], [course()], controller.signal);
  expect(result.items.map(v => [v.componentId, v.unitId])).toEqual([['101', '30'], ['101', '31'], ['102', '30'], ['103', '30'], ['104', '30']]);
  expect(result).toMatchObject({ invalidItems: 0, unsupportedItems: 2 });
});

it('preserves zero section/unit placeholders but still rejects a zero video component ID', async () => {
  fetchMock.mockResolvedValue(response(payload([
    { ...video(), section_id: 0, unit_id: '0' },
    { ...video(), section_id: '0', unit_id: 0 },
    { ...video(0), section_id: 0, unit_id: 0 },
  ])));
  const result = await getPendingVideos(['10'], [course()], controller.signal);
  expect(result.items).toEqual([expect.objectContaining({ componentId: '101', sectionId: '0', unitId: '0' })]);
  expect(result.invalidItems).toBe(1);
});

it('isolates damaged item identities and preserves unknown deadlines without guessing a date', async () => {
  fetchMock.mockResolvedValue(response(payload([
    { ...video(), component_id: 0 }, { ...video(), title: '' }, { ...video(), section_id: 'bad' }, null,
    { ...video(201), due_date: undefined }, { ...video(202), due_date: '2026-02-30T00:00:00Z' },
    { ...video(203), due_date: '2026-10-20T23:59:37', generated_from_lecture_content: undefined },
  ])));
  const result = await getPendingVideos(['10'], [course()], controller.signal);
  expect(result.items.map(v => v.due)).toEqual([
    { kind: 'unknown', reason: 'missing' }, { kind: 'unknown', reason: 'invalid' }, { kind: 'unknown', reason: 'invalid' },
  ]);
  expect(result.items[2]?.generatedFromLectureContent).toBeNull();
  expect(result.invalidItems).toBe(4);
});

it('does not request an empty, ended or unrelated course scope, or send invalid term IDs', async () => {
  for (const [terms, courses] of [[[], [course()]], [['10'], []], [['10'], [course('1', '10', true)]], [['10'], [course('1', '20')]]] as const) {
    await expect(getPendingVideos(terms, courses, controller.signal)).resolves.toEqual({ items: [], invalidItems: 0, unsupportedItems: 0 });
  }
  await expect(getPendingVideos(['bad'], [course()], controller.signal)).rejects.toMatchObject({ code: 'INVALID_RESPONSE' });
  expect(fetchMock).not.toHaveBeenCalled();
});

it('returns a successful empty list but rejects broken response structures instead of partial data', async () => {
  for (const data of [{ to_dos: [] }, payload([])]) {
    fetchMock.mockResolvedValueOnce(response(data));
    await expect(getPendingVideos(['10'], [course()], controller.signal)).resolves.toEqual({ items: [], invalidItems: 0, unsupportedItems: 0 });
  }
  for (const data of [[], {}, { to_dos: [{ course_id: 0, todo_list: [] }] }, { to_dos: [...payload().to_dos, { course_id: 2, todo_list: null }] }]) {
    fetchMock.mockResolvedValueOnce(response(data));
    await expect(getPendingVideos(['10'], [course()], controller.signal)).rejects.toMatchObject({ code: 'INVALID_RESPONSE' });
  }
});

it('discards a late response after cancellation and sends no new request in the cancelled context', async () => {
  let complete!: () => void;
  let requestSignal!: AbortSignal;
  fetchMock.mockImplementation(async (_input, init) => {
    requestSignal = init!.signal!;
    return new Promise(resolve => { complete = () => resolve(response(payload())); });
  });
  const rejected = expect(getPendingVideos(['10'], [course()], controller.signal)).rejects.toThrow();
  controller.abort();
  expect(requestSignal.aborted).toBe(true);
  complete();
  await rejected;
  await expect(getPendingVideos(['10'], [course()], controller.signal)).rejects.toThrow();
  expect(fetchMock).toHaveBeenCalledOnce();
});

it.each([false, true])('reports the summary and nonempty table only after account confirmation: empty=%s', async empty => {
  let confirm!: () => void;
  fetchMock.mockImplementation(async input => String(input).endsWith('/profile')
    ? new Promise(resolve => { confirm = () => resolve(response(profile, String(input))); })
    : String(input).includes('/modules?') ? response([], String(input)) : response(payload(empty ? [] : [video()])));
  const pending = reportPendingVideos(['10'], [course()], user, controller.signal);
  await vi.advanceTimersByTimeAsync(0);
  expect(console.info).not.toHaveBeenCalled();
  expect(console.table).not.toHaveBeenCalled();
  confirm();
  await expect(pending).resolves.toBe(true);
  expect(fetchMock.mock.calls.map(call => new URL(String(call[0])).pathname.split('/').pop()))
    .toEqual(empty ? ['to_dos', 'profile'] : ['to_dos', 'modules', 'profile']);
  expect(console.info).toHaveBeenCalledExactlyOnceWith('[ssu-lms-helper]', 'PENDING_VIDEOS', 'CONFIRMED', { count: empty ? 0 : 1, invalidItems: 0, unsupportedItems: 0 });
  if (empty) expect(console.table).not.toHaveBeenCalled();
  else expect(console.table).toHaveBeenCalledExactlyOnceWith([{
    courseName: 'Course 1', title: 'Fixture video', due: '2026. 10. 20. 23:59:37',
  }]);
  expect(console.warn).not.toHaveBeenCalled();
});

it('sorts table rows by deadline, keeps ties stable and distinguishes missing deadlines across the Korean date boundary', async () => {
  const fixtures = [
    { ...video(1), title: 'Unknown first', due_date: undefined },
    { ...video(2), title: 'Later', due_date: '2026-10-21T03:00:00Z' },
    { ...video(3), title: 'No deadline', due_date: null },
    { ...video(4), title: 'Earlier', due_date: '2026-10-20T16:00:00Z' },
    { ...video(5), title: 'Tied', due_date: '2026-10-20T16:00:00Z' },
    { ...video(6), title: 'Unknown second', due_date: 'invalid' },
  ];
  fetchMock.mockImplementation(async input => String(input).endsWith('/profile') ? response(profile, String(input)) : response(payload(fixtures)));
  await reportPendingVideos(['10'], [course()], user, controller.signal);
  expect(console.table).toHaveBeenCalledExactlyOnceWith([
    { courseName: 'Course 1', title: 'Earlier', due: '2026. 10. 21. 01:00:00' },
    { courseName: 'Course 1', title: 'Tied', due: '2026. 10. 21. 01:00:00' },
    { courseName: 'Course 1', title: 'Later', due: '2026. 10. 21. 12:00:00' },
    { courseName: 'Course 1', title: 'No deadline', due: '마감 없음' },
    { courseName: 'Course 1', title: 'Unknown first', due: '마감 확인 필요' },
    { courseName: 'Course 1', title: 'Unknown second', due: '마감 확인 필요' },
  ]);
});

it('keeps damaged items visible as a partial warning while allowing other collectors', async () => {
  fetchMock.mockImplementation(async input => String(input).endsWith('/profile') ? response(profile, String(input)) : response(payload([video(), { ...video(), component_id: 0 }])));
  await expect(reportPendingVideos(['10'], [course()], user, controller.signal)).resolves.toBe(true);
  expect(console.warn).toHaveBeenCalledExactlyOnceWith('[ssu-lms-helper]', 'PENDING_VIDEOS', 'PARTIAL', { count: 1, invalidItems: 1, unsupportedItems: 0 });
  expect(console.info).not.toHaveBeenCalled();
  expect(console.table).toHaveBeenCalledExactlyOnceWith([{
    courseName: 'Course 1', title: 'Fixture video', due: '2026. 10. 20. 23:59:37',
  }]);
});

it.each([401, 403, 503])('reports an isolated request failure and still allows assignments if the account is valid: %s', async status => {
  fetchMock.mockImplementation(async input => String(input).endsWith('/profile') ? response(profile, String(input)) : response({}, endpoint, status));
  await expect(reportPendingVideos(['10'], [course()], user, controller.signal)).resolves.toBe(true);
  expect(console.warn).toHaveBeenCalledExactlyOnceWith('[ssu-lms-helper]', 'PENDING_VIDEOS', status === 503 ? 'REQUEST_FAILED' : 'AUTH_REQUIRED');
  expect(console.info).not.toHaveBeenCalled();
  expect(fetchMock).toHaveBeenCalledTimes(status === 401 ? 3 : 2);
  expect(console.table).not.toHaveBeenCalled();
});

it.each([
  { data: { ...profile, id: 43 }, status: 200, code: 'ACCOUNT_CHANGED' },
  { data: { ...profile, login_id: 'other-fixture' }, status: 200, code: 'ACCOUNT_CHANGED' },
  { data: {}, status: 401, code: 'AUTH_REQUIRED' },
  { data: {}, status: 503, code: 'REQUEST_FAILED' },
])('blocks results and subsequent collection when the final account check changes or fails: $code', async ({ data, status, code }) => {
  fetchMock.mockImplementation(async input => String(input).endsWith('/profile') ? response(data, String(input), status) : response(payload()));
  await expect(reportPendingVideos(['10'], [course()], user, controller.signal)).resolves.toBe(false);
  expect(console.info).not.toHaveBeenCalled();
  expect(console.warn).toHaveBeenCalledExactlyOnceWith('[ssu-lms-helper]', 'PENDING_VIDEOS', code);
  expect(console.table).not.toHaveBeenCalled();
});

it('stays silent and stops the chain if cancelled during the account check', async () => {
  let complete!: () => void;
  fetchMock.mockImplementation(async input => {
    if (!String(input).endsWith('/profile')) return response(payload());
    return new Promise(resolve => { complete = () => resolve(response(profile, String(input))); });
  });
  const pending = reportPendingVideos(['10'], [course()], user, controller.signal);
  await vi.advanceTimersByTimeAsync(0);
  controller.abort();
  complete();
  await expect(pending).resolves.toBe(false);
  await expect(reportPendingVideos(['10'], [course()], user, controller.signal)).resolves.toBe(false);
  expect(fetchMock).toHaveBeenCalledTimes(3);
  expect(console.info).not.toHaveBeenCalled();
  expect(console.warn).not.toHaveBeenCalled();
  expect(console.table).not.toHaveBeenCalled();
});
