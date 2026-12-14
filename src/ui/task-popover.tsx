import { useEffect, useLayoutEffect, useRef, type ReactNode } from "react";
import { Maximize2, Minimize2 } from "lucide-react";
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
  storageUsage,
  footerAction,
  inputFocus = false,
  fullscreen,
  onFullscreenChange,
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
  storageUsage?: ReactNode;
  footerAction?: ReactNode;
  inputFocus?: boolean;
  fullscreen: boolean;
  onFullscreenChange: (fullscreen: boolean) => void;
}) {
  const arrowRef = useRef<SVGSVGElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const fullscreenLabel = fullscreen ? "전체화면 해제" : "전체화면";
  const ownerDocument = anchor.ownerDocument;
  const { refs, floatingStyles, context, middlewareData, x, y } = useFloating({
    open: true,
    onOpenChange: (open, _event, reason) => {
      if (open) return;
      if (fullscreen && reason === "escape-key") onFullscreenChange(false);
      else close();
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
    useDismiss(context, { outsidePress: !fullscreen }),
    useRole(context, { role: "dialog" }),
  ]);
  useEffect(() => {
    if (!anchor.isConnected || (!fullscreen && middlewareData.hide?.referenceHidden)) close();
  }, [anchor, close, fullscreen, middlewareData.hide?.referenceHidden]);

  useLayoutEffect(() => {
    if (!fullscreen) return;
    const { style } = ownerDocument.documentElement;
    const view = ownerDocument.defaultView;
    const left = view?.scrollX ?? 0;
    const top = view?.scrollY ?? 0;
    const lockedStyles = {
      "overflow-x": "hidden",
      "overflow-y": "hidden",
      "scrollbar-gutter": "auto",
    };
    const previous = Object.entries(lockedStyles).map(([property, value]) => {
      const original = style.getPropertyValue(property);
      const priority = style.getPropertyPriority(property);
      style.setProperty(property, value, "important");
      return { property, original, priority };
    });
    return () => {
      for (const { property, original, priority } of previous) {
        style.setProperty(property, original, priority);
      }
      if (view && (view.scrollX !== left || view.scrollY !== top)) {
        view.scrollTo({ left, top, behavior: "instant" });
      }
    };
  }, [fullscreen, ownerDocument]);

  useLayoutEffect(() => {
    const target = inputFocus
      ? refs.floating.current?.querySelector<HTMLInputElement>("input")
      : closeRef.current;
    target?.focus({ preventScroll: true });
  }, []);
  return (
    <FloatingFocusManager
      context={context}
      modal={fullscreen}
      outsideElementsInert={fullscreen}
      initialFocus={refs.floating}
      closeOnFocusOut={false}
      restoreFocus
      returnFocus
    >
      <div
        ref={refs.setFloating}
        data-placement={context.placement}
        data-fullscreen={fullscreen || undefined}
        {...getFloatingProps({
          id,
          className: "task-detail",
          style: fullscreen ? undefined : { ...floatingStyles, left: x ?? 0, top: y ?? 0 },
          "aria-labelledby": headingId,
          "aria-modal": fullscreen || undefined,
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
                type="button"
                className="task-detail-retry"
                aria-label={fullscreenLabel}
                title={fullscreenLabel}
                onClick={() => onFullscreenChange(!fullscreen)}
              >
                {fullscreen ? <Minimize2 size={16} aria-hidden /> : <Maximize2 size={16} aria-hidden />}
              </button>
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
        {storageUsage}
        {footerAction && (
          <div className="task-detail-footer">{footerAction}</div>
        )}
      </div>
    </FloatingFocusManager>
  );
}
