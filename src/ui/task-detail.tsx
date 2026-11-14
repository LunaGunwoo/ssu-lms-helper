import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { arrow, autoUpdate, FloatingArrow, FloatingFocusManager, hide, offset, size, useDismiss, useFloating, useInteractions, useRole } from '@floating-ui/react';
import { LmsRequestError } from '../lms/client';
import { assignmentBody } from './detail-content';
import { formatTime, type DetailLoader, type TaskDetail, type TaskRow } from './model';
import './task-detail.css';

type Result = { status: 'loading' } | { status: 'ready'; detail: TaskDetail } | { status: 'failed'; message: string };
export function TaskDetailPopover({ row, anchor, contentArea, offsetX, id, close, loadDetail }: {
  row: TaskRow; anchor: HTMLButtonElement; contentArea: HTMLElement; offsetX: number | null; id: string; close: () => void; loadDetail?: DetailLoader;
}) {
  const headingId = useId();
  const arrowRef = useRef<SVGSVGElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const { refs, floatingStyles, context, middlewareData, x, y } = useFloating({
    open: true, onOpenChange: open => { if (!open) close(); }, elements: { reference: anchor }, strategy: 'fixed', placement: 'bottom', transform: false,
    whileElementsMounted(reference, floating, update) {
      const stop = autoUpdate(reference, floating, update);
      const observer = new ResizeObserver(update); observer.observe(contentArea);
      return () => { observer.disconnect(); stop(); };
    },
    middleware: [offset(10), { name: 'panelAlign', fn() {
      const bounds = contentArea.getBoundingClientRect();
      return { x: bounds.left, data: { width: bounds.width } };
    } }, size({ padding: 8, apply({ availableHeight, elements, middlewareData }) {
        elements.floating.style.width = `${Math.max(0, middlewareData.panelAlign.width)}px`;
        elements.floating.style.maxHeight = `${Math.max(0, availableHeight)}px`;
      } }), arrow({ element: arrowRef }), { name: 'clickArrow', fn({ rects, x, elements }) {
        const point = Math.max(0, Math.min(rects.reference.width, offsetX ?? rects.reference.width / 2));
        const inset = Math.min(20, rects.floating.width / 2);
        const tip = Math.max(inset, Math.min(rects.floating.width - inset, rects.reference.x + point - x));
        return { data: { x: tip - 7 - elements.floating.clientLeft } };
      } }, hide({ strategy: 'referenceHidden' })],
  });
  const { getFloatingProps } = useInteractions([useDismiss(context), useRole(context, { role: 'dialog' })]);
  useEffect(() => { if (middlewareData.hide?.referenceHidden || !anchor.isConnected) close(); }, [anchor, close, middlewareData.hide?.referenceHidden]);
  const [result, setResult] = useState<Result>({ status: 'loading' });
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    if (row.type !== '과제') return;
    const controller = new AbortController();
    setResult({ status: 'loading' });
    void (async () => {
      try {
        if (!loadDetail) throw new Error('DETAIL_UNAVAILABLE');
        const detail = await loadDetail(row, controller.signal);
        if (!controller.signal.aborted) setResult({ status: 'ready', detail });
      } catch (error) {
        if (!controller.signal.aborted) setResult({ status: 'failed', message: error instanceof LmsRequestError && error.status === 403 ? '이 과제에 접근할 수 없습니다.' : error instanceof LmsRequestError && error.status === 404 ? '이 과제를 찾을 수 없습니다.' : '세부 정보를 불러오지 못했습니다.' });
      }
    })();
    return () => controller.abort();
  }, [row.key, row.type, loadDetail, retry]);
  const detail: TaskDetail | undefined = row.type === '개인' ? { title: row.title, due: row.due, body: { kind: 'text', value: row.details } } : result.status === 'ready' ? result.detail : undefined;
  const html = useMemo(() => detail?.body.kind === 'html' ? assignmentBody(detail.body.value, row.href!) : '', [detail?.body.kind, detail?.body.value, row.href]);
  useLayoutEffect(() => { closeRef.current?.focus({ preventScroll: true }); }, []);
  const date = detail?.due ?? row.due;
  const dateText = date.kind === 'known' ? formatTime(date.at) : date.kind === 'none' ? '지정되지 않음' : '확인 필요';
  return <FloatingFocusManager context={context} modal={false} initialFocus={refs.floating} closeOnFocusOut={false} restoreFocus returnFocus>
    <div ref={refs.setFloating} data-placement={context.placement} {...getFloatingProps({ id, className: 'task-detail', style: { ...floatingStyles, left: x ?? 0, top: y ?? 0 }, 'aria-labelledby': headingId })}>
      <FloatingArrow ref={arrowRef} context={context} width={14} style={{ left: middlewareData.clickArrow?.x }} fill="white" stroke="#b0afaf" strokeWidth={1} />
      <div className="task-detail-scroll">
        <div className="task-detail-heading"><button ref={closeRef} type="button" className="task-detail-close" aria-label="상세 닫기" onClick={close}>×</button>
          <h3 id={headingId}>{row.type === '과제' ? <a href={row.href} target="_blank" rel="noopener noreferrer">{detail?.title ?? row.title}</a> : row.title}</h3>
        </div>
        <div className="task-detail-content">
          <p className="task-detail-date">{row.type === '개인' ? '예정 일시' : '마감'}: {dateText}{date.kind === 'known' ? ' (한국 시간)' : ''}</p>
          <div className="task-detail-course"><span>과목</span>{row.courseId ? <a href={`https://canvas.ssu.ac.kr/courses/${row.courseId}`} target="_blank" rel="noopener noreferrer">{row.courseName}</a> : <span>{row.courseName}</span>}</div>
          <div className="task-detail-description"><span>세부 정보</span><div className="task-detail-body">
            {detail ? detail.restricted ? <p role="status">현재 접근이 제한된 과제입니다. 원본 과제 페이지에서 확인해 주세요.</p> : detail.body.kind === 'text' ? <p className="task-detail-text">{detail.body.value || '등록된 내용이 없습니다.'}</p> : html ? <div dangerouslySetInnerHTML={{ __html: html }} /> : <p>등록된 내용이 없습니다.</p> : result.status === 'failed' ? <div role="alert">{result.message}<button type="button" className="task-detail-retry" aria-label="세부 정보 다시 불러오기" title="다시 불러오기" onClick={() => setRetry(value => value + 1)}><RefreshCw size={16} /></button></div> : <p role="status">세부 정보를 불러오는 중입니다.</p>}
          </div></div>
        </div>
      </div>
    </div>
  </FloatingFocusManager>;
}
