// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { watchDashboardLayout } from '../src/dashboard-layout';

const controller = new AbortController();
afterEach(() => {
  controller.abort();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

it('tracks only the dashboard header and restores Canvas on hide, replacement and exit', () => {
  let resize!: () => void;
  const disconnect = vi.fn();
  vi.stubGlobal('ResizeObserver', class {
    constructor(callback: ResizeObserverCallback) { resize = () => callback([], this); }
    observe() {}
    unobserve() {}
    disconnect = disconnect;
  });
  document.body.innerHTML = `
    <header id="mobile-header"></header>
    <div id="wrapper"><div class="tool_content_wrapper">
      <form id="tool_form" data-tool-id="other"></form>
      <iframe id="tool_content"></iframe>
    </div></div>`;
  const header = document.querySelector('header')!;
  let height = 55.25;
  vi.spyOn(header, 'getBoundingClientRect').mockImplementation(() => new DOMRect(0, 0, 400, height));
  const sync = watchDashboardLayout(document, controller.signal);
  const css = () => document.head.textContent;
  expect(css()).not.toContain('--ssu-dashboard-height');

  const form = document.querySelector('form')!;
  form.dataset.toolId = 'xinics_dashboard';
  sync();
  expect(css()).toContain('100dvh - 55.25px');
  height = 0;
  resize();
  expect(css()).not.toContain('--ssu-dashboard-height');
  height = 64;
  resize();
  expect(css()).toContain('100dvh - 64px');

  const replacement = header.cloneNode() as HTMLElement;
  header.replaceWith(replacement);
  sync();
  expect(disconnect).toHaveBeenCalledOnce();
  expect(css()).not.toContain('--ssu-dashboard-height');
  replacement.replaceWith(header);
  sync();
  expect(css()).toContain('100dvh - 64px');
  controller.abort();
  expect(css()).not.toContain('--ssu-dashboard-height');
});
