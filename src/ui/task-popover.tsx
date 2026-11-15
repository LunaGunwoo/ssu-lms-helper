import { useEffect, useLayoutEffect, useRef, type ReactNode } from "react";
import {
  arrow,
  autoUpdate,
  FloatingArrow,
  FloatingFocusManager,
  hide,
  offset,
  size,
  useDismiss,
  useFloating,
  useInteractions,
  useRole,
} from "@floating-ui/react";
import "./task-detail.css";
export function TaskPopover({
  anchor,
  contentArea,
  offsetX,
  id,
  headingId,
  title,
  close,
  children,
  headerAction,
  footerAction,
  inputFocus = false,
}: {
  anchor: HTMLButtonElement;
  contentArea: HTMLElement;
  offsetX: number | null;
  id: string;
  headingId: string;
  title: ReactNode;
  close: () => void;
  children: ReactNode;
  headerAction?: ReactNode;
  footerAction?: ReactNode;
  inputFocus?: boolean;
}) {
  const arrowRef = useRef<SVGSVGElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const { refs, floatingStyles, context, middlewareData, x, y } = useFloating({
    open: true,
    onOpenChange: (open) => {
      if (!open) close();
    },
    elements: { reference: anchor },
    strategy: "fixed",
    placement: "bottom",
    transform: false,
    whileElementsMounted(reference, floating, update) {
      const stop = autoUpdate(reference, floating, update);
      const observer = new ResizeObserver(update);
      observer.observe(contentArea);
      return () => {
        observer.disconnect();
        stop();
      };
    },
    middleware: [
      offset(10),
      {
        name: "panelAlign",
        fn() {
          const bounds = contentArea.getBoundingClientRect();
          return { x: bounds.left, data: { width: bounds.width } };
        },
      },
      size({
        padding: 8,
        apply({ availableHeight, elements, middlewareData }) {
          elements.floating.style.width = `${Math.max(0, middlewareData.panelAlign.width)}px`;
          elements.floating.style.maxHeight = `${Math.max(0, availableHeight)}px`;
        },
      }),
      arrow({ element: arrowRef }),
      {
        name: "clickArrow",
        fn({ rects, x, elements }) {
          const point = Math.max(
            0,
            Math.min(
              rects.reference.width,
              offsetX ?? rects.reference.width / 2,
            ),
          );
          const inset = Math.min(20, rects.floating.width / 2);
          const tip = Math.max(
            inset,
            Math.min(
              rects.floating.width - inset,
              rects.reference.x + point - x,
            ),
          );
          return { data: { x: tip - 7 - elements.floating.clientLeft } };
        },
      },
      hide({ strategy: "referenceHidden" }),
    ],
  });
  const { getFloatingProps } = useInteractions([
    useDismiss(context),
    useRole(context, { role: "dialog" }),
  ]);
  useEffect(() => {
    if (middlewareData.hide?.referenceHidden || !anchor.isConnected) close();
  }, [anchor, close, middlewareData.hide?.referenceHidden]);

  useLayoutEffect(() => {
    const target = inputFocus
      ? refs.floating.current?.querySelector<HTMLInputElement>("input")
      : closeRef.current;
    target?.focus({ preventScroll: true });
  }, []);
  return (
    <FloatingFocusManager
      context={context}
      modal={false}
      initialFocus={refs.floating}
      closeOnFocusOut={false}
      restoreFocus
      returnFocus
    >
      <div
        ref={refs.setFloating}
        data-placement={context.placement}
        {...getFloatingProps({
          id,
          className: "task-detail",
          style: { ...floatingStyles, left: x ?? 0, top: y ?? 0 },
          "aria-labelledby": headingId,
        })}
      >
        <FloatingArrow
          ref={arrowRef}
          context={context}
          width={14}
          style={{ left: middlewareData.clickArrow?.x }}
          fill="white"
          stroke="#b0afaf"
          strokeWidth={1}
        />
        <div className="task-detail-scroll">
          <div className="task-detail-heading">
            <h3 id={headingId}>{title}</h3>
            <div className="task-detail-actions">
              {headerAction}
              <button
                ref={closeRef}
                type="button"
                className="task-detail-close"
                aria-label="상세 닫기"
                onClick={close}
              >
                ×
              </button>
            </div>
          </div>
          {children}
        </div>
        {footerAction && (
          <div className="task-detail-footer">{footerAction}</div>
        )}
      </div>
    </FloatingFocusManager>
  );
}
