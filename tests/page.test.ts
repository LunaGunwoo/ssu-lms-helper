// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ContentScriptContext } from 'wxt/utils/content-script-context';
import { isDashboard, waitForDashboard } from '../src/dashboard';
import { reportReady } from '../src/messaging/report-ready';
import { reportCurrentUser } from '../src/lms/current-user';
import { reportTermScope } from '../src/lms/terms';
import page from '../entrypoints/lms.content';

vi.mock('wxt/utils/define-content-script', () => ({ defineContentScript: (definition: unknown) => definition }));
vi.mock('../src/messaging/report-ready', () => ({ reportReady: vi.fn(async () => {}) }));
vi.mock('../src/lms/current-user', () => ({ reportCurrentUser: vi.fn(async () => ({ id: '42', loginId: 'fixture-login' })) }));
vi.mock('../src/lms/terms', () => ({ reportTermScope: vi.fn(async () => {}) }));

// 대시보드 공통 구조: 헤더는 main의 바깥에 있으며, 학기 선택은 비어 있을 수 있다.
const dashboard = '<header class="xndb-header"></header><main class="xn-main-section"><p></p><div class="xn-head-total-student"></div><div></div></main>';
const shell = '<iframe id="tool_content" srcdoc="<header class=xndb-header></header><main class=xn-main-section></main>"></iframe>';
let controller: AbortController;

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  vi.stubGlobal('location', new URL('https://canvas.ssu.ac.kr/'));
  document.body.innerHTML = '';
  controller = new AbortController();
});

afterEach(() => {
  controller.abort();
  document.body.innerHTML = '';
  vi.restoreAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function startPage() {
  const ctx = {
    signal: controller.signal,
    get isInvalid() { return controller.signal.aborted; },
    addEventListener(target: EventTarget, type: string, listener: EventListener) {
      target.addEventListener(type, listener, { signal: controller.signal });
    },
  } as unknown as ContentScriptContext;
  page.main(ctx);
}

describe('common dashboard DOM', () => {
  it('recognizes a header outside main without requiring a selected term', () => {
    document.body.innerHTML = dashboard;
    expect(isDashboard(document)).toBe(true);
    const ready = vi.fn();
    waitForDashboard(document, ready, controller.signal);
    expect(ready).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each([
    '',
    '<main class="xn-main-section"></main>',
    '<header class="xndb-header"></header>',
    '<div class="xndb-header-selected_term-button"></div>',
  ])('ignores partial markers and outer shells: %s', html => {
    document.body.innerHTML = html;
    expect(isDashboard(document)).toBe(false);
  });

  it('accepts DOM just before the deadline and releases resources after the first match', async () => {
    const disconnect = vi.spyOn(MutationObserver.prototype, 'disconnect');
    const removeListener = vi.spyOn(controller.signal, 'removeEventListener');
    const ready = vi.fn();
    const stop = waitForDashboard(document, ready, controller.signal);
    document.body.innerHTML = '<header class="xndb-header"></header>';
    await vi.advanceTimersByTimeAsync(9_999);
    expect(ready).not.toHaveBeenCalled();
    expect(disconnect).not.toHaveBeenCalled();
    document.body.insertAdjacentHTML('beforeend', '<main class="xn-main-section"></main>');
    await vi.advanceTimersByTimeAsync(0);
    expect(ready).toHaveBeenCalledOnce();
    expect(disconnect).toHaveBeenCalled();
    expect(removeListener).toHaveBeenCalledWith('abort', stop);
    document.body.append(document.createElement('div'));
    await vi.advanceTimersByTimeAsync(0);
    expect(ready).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('stops waiting after ten seconds without starting late', async () => {
    const disconnect = vi.spyOn(MutationObserver.prototype, 'disconnect');
    const ready = vi.fn();
    waitForDashboard(document, ready, controller.signal);
    await vi.advanceTimersByTimeAsync(9_999);
    expect(disconnect).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(disconnect).toHaveBeenCalled();
    document.body.innerHTML = dashboard;
    await vi.advanceTimersByTimeAsync(0);
    expect(ready).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('detects markers assigned as classes after elements are inserted', async () => {
    document.body.innerHTML = '<header></header><main></main>';
    const ready = vi.fn();
    waitForDashboard(document, ready, controller.signal);
    document.querySelector('header')?.classList.add('xndb-header');
    document.querySelector('main')?.classList.add('xn-main-section');
    await vi.advanceTimersByTimeAsync(0);
    expect(ready).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('cleans up pending observation when the context is invalidated', async () => {
    const disconnect = vi.spyOn(MutationObserver.prototype, 'disconnect');
    const ready = vi.fn();
    waitForDashboard(document, ready, controller.signal);
    controller.abort();
    expect(disconnect).toHaveBeenCalled();
    document.body.innerHTML = dashboard;
    await vi.advanceTimersByTimeAsync(0);
    expect(ready).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('does not initialize an already invalid context', () => {
    document.body.innerHTML = dashboard;
    controller.abort();
    const ready = vi.fn();
    waitForDashboard(document, ready, controller.signal);
    expect(ready).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('supports explicit, repeated cleanup', async () => {
    const disconnect = vi.spyOn(MutationObserver.prototype, 'disconnect');
    const ready = vi.fn();
    const stop = waitForDashboard(document, ready, controller.signal);
    stop();
    stop();
    expect(disconnect).toHaveBeenCalled();
    document.body.innerHTML = dashboard;
    await vi.advanceTimersByTimeAsync(0);
    expect(ready).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('shared page entrypoint', () => {
  it('initializes a dashboard on a new Canvas path once per document', async () => {
    vi.stubGlobal('location', new URL('https://canvas.ssu.ac.kr/new-dashboard-path'));
    vi.mocked(reportReady).mockImplementationOnce(() => new Promise(() => {}));
    document.body.innerHTML = dashboard;
    startPage();
    window.dispatchEvent(new Event('wxt:locationchange'));
    document.body.innerHTML = dashboard;
    await vi.advanceTimersByTimeAsync(0);
    expect(reportReady).toHaveBeenCalledExactlyOnceWith();
    expect(reportCurrentUser).toHaveBeenCalledExactlyOnceWith(controller.signal);
    expect(reportTermScope).toHaveBeenCalledExactlyOnceWith({ id: '42', loginId: 'fixture-login' }, document, controller.signal);
  });

  it('does not start terms lookup when current user lookup fails', async () => {
    vi.mocked(reportCurrentUser).mockResolvedValueOnce(null);
    document.body.innerHTML = dashboard;
    startPage();
    await vi.advanceTimersByTimeAsync(0);
    expect(reportTermScope).not.toHaveBeenCalled();
  });

  it('ignores a late user result after invalidation', async () => {
    let resolveUser!: (user: { id: string; loginId: string }) => void;
    vi.mocked(reportCurrentUser).mockReturnValueOnce(new Promise(resolve => { resolveUser = resolve; }));
    document.body.innerHTML = dashboard;
    startPage();
    controller.abort();
    resolveUser({ id: '42', loginId: 'fixture-login' });
    await vi.advanceTimersByTimeAsync(0);
    expect(reportTermScope).not.toHaveBeenCalled();
  });

  it('does not initialize an outer Canvas shell containing dashboard DOM in an iframe', async () => {
    document.body.innerHTML = shell;
    const frameDocument = document.querySelector('iframe')?.contentDocument;
    expect(frameDocument?.querySelector('.xndb-header')).toBeTruthy();
    expect(frameDocument?.querySelector('.xn-main-section')).toBeTruthy();
    startPage();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(reportReady).not.toHaveBeenCalled();
    expect(reportCurrentUser).not.toHaveBeenCalled();
  });

  it('restarts detection on location change after a timeout', async () => {
    startPage();
    await vi.advanceTimersByTimeAsync(10_000);
    window.dispatchEvent(new Event('wxt:locationchange'));
    document.body.innerHTML = dashboard;
    await vi.advanceTimersByTimeAsync(0);
    expect(reportReady).toHaveBeenCalledExactlyOnceWith();
    expect(reportCurrentUser).toHaveBeenCalledExactlyOnceWith(controller.signal);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('replaces pending detection when locations change repeatedly', async () => {
    startPage();
    window.dispatchEvent(new Event('wxt:locationchange'));
    window.dispatchEvent(new Event('wxt:locationchange'));
    expect(vi.getTimerCount()).toBe(1);
    document.body.innerHTML = dashboard;
    await vi.advanceTimersByTimeAsync(0);
    expect(reportReady).toHaveBeenCalledExactlyOnceWith();
    expect(reportCurrentUser).toHaveBeenCalledExactlyOnceWith(controller.signal);
  });

  it('does not initialize on DOM or navigation changes after invalidation', async () => {
    startPage();
    controller.abort();
    document.body.innerHTML = dashboard;
    window.dispatchEvent(new Event('wxt:locationchange'));
    await vi.advanceTimersByTimeAsync(0);
    expect(reportReady).not.toHaveBeenCalled();
    expect(reportCurrentUser).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('ignores the outer LMS page even if dashboard DOM is present', () => {
    vi.stubGlobal('location', new URL('https://lms.ssu.ac.kr/mypage'));
    document.body.innerHTML = dashboard;
    startPage();
    expect(reportReady).not.toHaveBeenCalled();
    expect(reportCurrentUser).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('does not initialize on another origin even if the DOM is copied', () => {
    vi.stubGlobal('location', new URL('https://example.com/'));
    document.body.innerHTML = dashboard;
    startPage();
    expect(reportReady).not.toHaveBeenCalled();
    expect(reportCurrentUser).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });
});
