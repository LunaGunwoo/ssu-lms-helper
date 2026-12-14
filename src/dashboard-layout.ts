// Canvas renders the mobile header outside the LearningX dashboard iframe.
export function watchDashboardLayout(doc: Document, signal: AbortSignal) {
  let header: HTMLElement | null = null;
  let observer: ResizeObserver | undefined;
  const style = doc.createElement('style');

  function update() {
    const height = header?.getBoundingClientRect().height;
    if (!height) {
      style.remove();
      return;
    }
    const css = `
      @media screen {
        body.ic-full-screen-lti-tool #wrapper {
          --ssu-dashboard-height: max(0px, 100dvh - ${height}px);
        }
        body.ic-full-screen-lti-tool #wrapper,
        body.ic-full-screen-lti-tool #wrapper :is(#main, #not_right_side, #content-wrapper, #content, .tool_content_wrapper) {
          min-height: 0 !important;
          height: var(--ssu-dashboard-height) !important;
        }
        #wrapper .tool_content_wrapper > iframe#tool_content {
          display: block;
          min-height: 0 !important;
          height: 100% !important;
        }
      }`;
    if (style.textContent !== css) style.textContent = css;
    if (!style.isConnected) doc.head.append(style);
  }

  function stop() {
    observer?.disconnect();
    header = null;
    style.remove();
  }

  function sync() {
    if (signal.aborted) return;
    const form = doc.getElementById('tool_form');
    const next = form?.dataset.toolId === 'xinics_dashboard' &&
      form.closest('#wrapper .tool_content_wrapper')?.querySelector('iframe#tool_content')
      ? doc.getElementById('mobile-header') : null;
    if (next === header) return;
    stop();
    if (!next) return;
    header = next;
    observer = new ResizeObserver(update);
    observer.observe(header, { box: 'border-box' });
    update();
  }

  signal.addEventListener('abort', stop, { once: true });
  sync();
  return sync;
}
