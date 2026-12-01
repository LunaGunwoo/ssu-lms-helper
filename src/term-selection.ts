export type TermSelection = {
  status: 'SELECTED' | 'NONE' | 'PENDING' | 'UNAVAILABLE' | 'INVALID';
  ids: string[];
};

export function readTermSelection(doc: Document): TermSelection {
  const wrap = doc.querySelector('.xndb-header .xndb-header-selected_term-wrap');
  if (!wrap) return { status: 'PENDING', ids: [] };
  const ids = Array.from(wrap.querySelectorAll('.xndb-header-selected_term-button'), button => button.getAttribute('value') ?? '');
  if (ids.some(id => !/^[1-9]\d*$/.test(id))) return { status: 'INVALID', ids: [] };
  return { status: ids.length ? 'SELECTED' : 'NONE', ids: [...new Set(ids)].sort() };
}

export function observeTermSelection(
  doc: Document,
  onChange: (selection: TermSelection) => void,
  signal: AbortSignal,
): () => void {
  if (signal.aborted) return () => {};
  let stopped = false;
  let previous = '';
  let header: Element | null | undefined;
  let debounce: ReturnType<typeof setTimeout> | undefined;
  let missing: ReturnType<typeof setTimeout> | undefined;
  let unavailable = false;
  const publish = (selection: TermSelection) => {
    const key = `${selection.status}:${selection.ids.join(',')}`;
    if (key === previous) return;
    previous = key;
    onChange(selection);
  };
  const update = () => {
    if (stopped || signal.aborted) return;
    const selection = readTermSelection(doc);
    if (selection.status === 'PENDING') {
      if (missing === undefined && !unavailable) missing = setTimeout(() => {
        missing = undefined;
        unavailable = true;
        update();
      }, 10_000);
      publish(unavailable ? { status: 'UNAVAILABLE', ids: [] } : selection);
    } else {
      clearTimeout(missing);
      missing = undefined;
      unavailable = false;
      publish(selection);
    }
  };
  const bind = () => {
    const current = doc.querySelector('.xndb-header');
    if (current === header) return;
    observer.disconnect();
    header = current;
    if (header) {
      observer.observe(header, { childList: true, subtree: true, attributes: true, attributeFilter: ['class', 'value'] });
      if (header.parentNode) observer.observe(header.parentNode, { childList: true });
    } else {
      observer.observe(doc, { childList: true, subtree: true });
    }
  };
  const observer = new MutationObserver(() => {
    if (stopped || signal.aborted) return;
    bind();
    clearTimeout(debounce);
    debounce = setTimeout(() => {
      debounce = undefined;
      update();
    }, 300);
  });
  const stop = () => {
    stopped = true;
    observer.disconnect();
    clearTimeout(debounce);
    clearTimeout(missing);
    signal.removeEventListener('abort', stop);
  };
  signal.addEventListener('abort', stop, { once: true });
  bind();
  update();
  return stop;
}
