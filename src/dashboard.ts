export function isDashboard(doc: Document): boolean {
  return doc.querySelector('.xndb-header') !== null &&
    doc.querySelector('.xn-main-section') !== null;
}

export function waitForDashboard(
  doc: Document,
  onReady: () => void,
  signal: AbortSignal,
): () => void {
  if (signal.aborted) return () => {};
  if (isDashboard(doc)) {
    onReady();
    return () => {};
  }

  let stopped = false;
  const stop = () => {
    stopped = true;
    observer.disconnect();
    clearTimeout(timeout);
    signal.removeEventListener('abort', stop);
  };
  const observer = new MutationObserver(() => {
    if (stopped || !isDashboard(doc)) return;
    stop();
    onReady();
  });
  const timeout = setTimeout(stop, 10_000);
  signal.addEventListener('abort', stop, { once: true });
  observer.observe(doc, { childList: true, subtree: true, attributes: true, attributeFilter: ['class'] });
  return stop;
}
