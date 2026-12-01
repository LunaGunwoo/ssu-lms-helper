// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { observeTermSelection, readTermSelection } from '../src/term-selection';
import { reportTermScope } from '../src/lms/terms';

const fetchMock = vi.fn<typeof fetch>();
const user = { id: '42', loginId: 'fixture-login' };
let controller: AbortController;

function render(ids: string[] | null): void {
  document.body.innerHTML = `<header class="xndb-header">${ids === null ? '' :
    `<div class="xndb-header-selected_term-wrap">${ids.map(id =>
      `<div class="xndb-header-selected_term"><button class="xndb-header-selected_term-button" value="${id}"></button></div>`).join('')}</div>`}</header>`;
}

function response(data: unknown = { enrollment_terms: [{ id: 10, name: 'Private term A' }, { id: 20, name: 'Private term B' }] }): Response {
  return Object.defineProperty(new Response(JSON.stringify(data)), 'url', {
    value: 'https://canvas.ssu.ac.kr/learningx/api/v1/users/fixture-login/terms',
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
  vi.spyOn(document, 'cookie', 'get').mockReturnValue('xn_api_token=fixture-token');
  vi.spyOn(console, 'info').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  controller = new AbortController();
  render(null);
});

afterEach(() => {
  controller.abort();
  document.body.innerHTML = '';
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it.each([
  { ids: ['20', '10', '20'], expected: { status: 'SELECTED', ids: ['10', '20'] } },
  { ids: [], expected: { status: 'NONE', ids: [] } },
  { ids: ['10', 'bad'], expected: { status: 'INVALID', ids: [] } },
])('reads the complete selection without broadening its scope: $expected.status', ({ ids, expected }) => {
  render(ids);
  expect(readTermSelection(document)).toEqual(expected);
});

it('does not silently ignore a button without a value', () => {
  render(['10', '20']);
  document.querySelector('button')?.removeAttribute('value');
  expect(readTermSelection(document)).toEqual({ status: 'INVALID', ids: [] });
});

it('distinguishes an absent selection area from an empty selection', () => {
  expect(readTermSelection(document)).toEqual({ status: 'PENDING', ids: [] });
});

it('accepts an area inserted just before the ten-second deadline', async () => {
  const changed = vi.fn();
  observeTermSelection(document, changed, controller.signal);
  await vi.advanceTimersByTimeAsync(9_999);
  render(['10']);
  await vi.advanceTimersByTimeAsync(1);
  expect(changed.mock.calls.map(call => call[0].status)).toEqual(['PENDING', 'SELECTED']);
  await vi.advanceTimersByTimeAsync(300);
  expect(changed).toHaveBeenCalledTimes(2);
});

it('reports a missing area after ten seconds and recovers when it appears', async () => {
  const changed = vi.fn();
  observeTermSelection(document, changed, controller.signal);
  await vi.advanceTimersByTimeAsync(9_999);
  expect(changed).toHaveBeenCalledExactlyOnceWith({ status: 'PENDING', ids: [] });
  await vi.advanceTimersByTimeAsync(1);
  expect(changed).toHaveBeenLastCalledWith({ status: 'UNAVAILABLE', ids: [] });
  expect(vi.getTimerCount()).toBe(0);
  render(['20']);
  await vi.advanceTimersByTimeAsync(300);
  expect(changed).toHaveBeenLastCalledWith({ status: 'SELECTED', ids: ['20'] });
});

it('debounces replacements, ignores unchanged sets and validates every selected ID without refetching', async () => {
  render(['20', '10', '20']);
  fetchMock.mockResolvedValue(response());
  const changed = vi.fn();
  await reportTermScope(user, document, controller.signal, changed);
  expect(console.info).toHaveBeenCalledExactlyOnceWith('[ssu-lms-helper]', 'TERM_SCOPE', 'CONFIRMED', { count: 2 });
  expect(changed).toHaveBeenCalledExactlyOnceWith({ status: 'CONFIRMED', ids: ['10', '20'] });
  render(['10', '20']);
  await vi.advanceTimersByTimeAsync(300);
  expect(console.info).toHaveBeenCalledOnce();
  expect(changed).toHaveBeenCalledOnce();
  render(['20']);
  await vi.advanceTimersByTimeAsync(299);
  expect(console.info).toHaveBeenCalledOnce();
  await vi.advanceTimersByTimeAsync(1);
  expect(console.info).toHaveBeenLastCalledWith('[ssu-lms-helper]', 'TERM_SCOPE', 'CONFIRMED', { count: 1 });
  render(['20', '20']);
  await vi.advanceTimersByTimeAsync(300);
  expect(console.info).toHaveBeenCalledTimes(2);
  render(['20', '99']);
  await vi.advanceTimersByTimeAsync(300);
  expect(console.warn).toHaveBeenCalledExactlyOnceWith('[ssu-lms-helper]', 'TERM_SCOPE', 'INVALID');
  expect(changed).toHaveBeenLastCalledWith({ status: 'INVALID', ids: [] });
  render([]);
  await vi.advanceTimersByTimeAsync(300);
  expect(console.info).toHaveBeenLastCalledWith('[ssu-lms-helper]', 'TERM_SCOPE', 'NONE');
  expect(changed).toHaveBeenLastCalledWith({ status: 'NONE', ids: [] });
  expect(fetchMock).toHaveBeenCalledOnce();
});

it('tracks value, class and selection-area changes inside the current header', async () => {
  render(['10', '20']);
  const changed = vi.fn();
  observeTermSelection(document, changed, controller.signal);
  document.querySelector('button')?.setAttribute('value', '30');
  await vi.advanceTimersByTimeAsync(299);
  expect(changed).toHaveBeenCalledOnce();
  await vi.advanceTimersByTimeAsync(1);
  expect(changed).toHaveBeenLastCalledWith({ status: 'SELECTED', ids: ['20', '30'] });
  const area = document.querySelector('.xndb-header-selected_term-wrap')!;
  area.innerHTML = '<button class="xndb-header-selected_term-button" value="20"></button>';
  await vi.advanceTimersByTimeAsync(300);
  expect(changed).toHaveBeenLastCalledWith({ status: 'SELECTED', ids: ['20'] });
  area.querySelector('button')?.classList.remove('xndb-header-selected_term-button');
  await vi.advanceTimersByTimeAsync(300);
  expect(changed).toHaveBeenLastCalledWith({ status: 'NONE', ids: [] });
  area.remove();
  await vi.advanceTimersByTimeAsync(300);
  expect(changed).toHaveBeenLastCalledWith({ status: 'PENDING', ids: [] });
  document.querySelector('header')?.append(area);
  await vi.advanceTimersByTimeAsync(300);
  expect(changed).toHaveBeenLastCalledWith({ status: 'NONE', ids: [] });
  expect(vi.getTimerCount()).toBe(0);
});

it('uses the latest DOM after a delayed API response', async () => {
  render(['10']);
  let complete!: (response: Response) => void;
  fetchMock.mockReturnValueOnce(new Promise(resolve => { complete = resolve; }));
  const pending = reportTermScope(user, document, controller.signal);
  render(['10', '20']);
  complete(response());
  await pending;
  expect(console.info).toHaveBeenCalledExactlyOnceWith('[ssu-lms-helper]', 'TERM_SCOPE', 'CONFIRMED', { count: 2 });
});

it('cleans observers, waiting and debounce timers on cancellation', async () => {
  const disconnect = vi.spyOn(MutationObserver.prototype, 'disconnect');
  const removeListener = vi.spyOn(controller.signal, 'removeEventListener');
  const changed = vi.fn();
  const stop = observeTermSelection(document, changed, controller.signal);
  disconnect.mockClear();
  document.querySelector('header')?.append(document.createElement('div'));
  await vi.advanceTimersByTimeAsync(0);
  expect(vi.getTimerCount()).toBe(2);
  controller.abort();
  expect(disconnect).toHaveBeenCalled();
  expect(removeListener).toHaveBeenCalledWith('abort', stop);
  expect(vi.getTimerCount()).toBe(0);
  stop();
  render(['10']);
  await vi.advanceTimersByTimeAsync(10_000);
  expect(changed).toHaveBeenCalledOnce();
});

it('does not observe an already invalid context', () => {
  controller.abort();
  const changed = vi.fn();
  observeTermSelection(document, changed, controller.signal);
  expect(changed).not.toHaveBeenCalled();
  expect(vi.getTimerCount()).toBe(0);
});

it('ignores a term response received after cancellation', async () => {
  let complete!: (response: Response) => void;
  fetchMock.mockReturnValueOnce(new Promise(resolve => { complete = resolve; }));
  const pending = reportTermScope(user, document, controller.signal);
  controller.abort();
  complete(response());
  await pending;
  expect(console.info).not.toHaveBeenCalled();
  expect(console.warn).not.toHaveBeenCalled();
  expect(vi.getTimerCount()).toBe(0);
});

it('reports invalid API data without logging response contents', async () => {
  fetchMock.mockResolvedValue(response({ enrollment_terms: 'Private response detail' }));
  await reportTermScope(user, document, controller.signal);
  expect(console.warn).toHaveBeenCalledExactlyOnceWith('[ssu-lms-helper]', 'TERM_SCOPE', 'INVALID_RESPONSE');
  expect(console.info).not.toHaveBeenCalled();
});
