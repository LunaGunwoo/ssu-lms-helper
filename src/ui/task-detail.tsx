import type { RestoreActions, RestoreState } from '../lms/planner-restore';
import type { PurgeAction } from "../lms/trash";
import type { DeleteActions } from "../lms/planner-delete";
import { PlannerEditor, type EditDraft } from "./planner-editor";
import type { EditActions, EditState } from "../lms/planner-edit";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { FileUp, Files, HardDrive, RefreshCw, Pencil, Trash2 } from "lucide-react";
import {
  autoUpdate, flip, offset, shift, useClientPoint, useFloating, useFocus,
  useHover, useInteractions,
} from "@floating-ui/react";
import { TaskPopover } from "./task-popover";
import { LmsRequestError } from "../lms/client";
import { assignmentBody } from "./detail-content";
import { readPlannerMemo, toggleMemoTask } from "../lms/planner-memo";
import { memoFileReference } from "../lms/planner-file";
import { MemoMarkdown } from "./memo-markdown";
import {
  formatTime,
  type DetailLoader,
  type TaskDetail,
  type TaskRow,
} from "./model";
import "./task-detail.css";

type Result =
  | { status: "loading" }
  | { status: "ready"; detail: TaskDetail; key: string }
  | { status: "failed"; message: string };
export function TaskDetailPopover({
  row,
  anchor,
  contentArea,
  offsetX,
  id,
  close,
  loadDetail,
  editActions,
  editState,
  editCache,
  recoveredMemo,
  clearMemoRecovery,
  updateEdit,
  deleteActions,
  restoreActions, restoreState,
  purgeArchive,
  deleteState,
  mutationBusy = false,
  courses = [],
}: {
  deleteActions?: DeleteActions;
  restoreActions?: RestoreActions | undefined;
  restoreState?: RestoreState | undefined;
  purgeArchive?: PurgeAction | undefined;
  deleteState?: EditState | undefined;
  mutationBusy?: boolean;
  row: TaskRow;
  anchor: HTMLButtonElement;
  contentArea: HTMLElement;
  offsetX: number | null;
  id: string;
  close: () => void;
  loadDetail?: DetailLoader;
  editActions?: EditActions;
  editState?: EditState | undefined;
  editCache?: EditDraft | undefined;
  recoveredMemo?: string | undefined;
  clearMemoRecovery?: ((id: string) => Promise<void>) | undefined;
  updateEdit?: (value: EditDraft | undefined) => void;
  courses?: { id: string; name: string }[];
}) {
  const headingId = useId();
  const [fullscreen, setFullscreen] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleteError, setDeleteError] = useState(false);
  const [confirmPurge, setConfirmPurge] = useState(false);
  const [purging, setPurging] = useState(false);
  const purgeId = row.archiveVersion === 3 && purgeArchive ? row.archiveMutationId : undefined;
  const hasFooterActions = !!restoreActions || !!purgeId;
  const restoring = row.restoring || restoreState?.saving || restoreState?.uncertain;
  const [editing, setEditing] = useState(() => editCache !== undefined || recoveredMemo !== undefined);
  const [result, setResult] = useState<Result>({ status: "loading" });
  const [retry, setRetry] = useState(0);
  const fileDetails = row.type === "개인" && memoFileReference(row.details) ? row.details : undefined;
  const detailKey = row.archiveMutationId ?? fileDetails ?? row.key;
  useEffect(() => {
    if (row.type !== "과제" && !row.archiveMutationId && !fileDetails) return;
    const controller = new AbortController();
    setResult({ status: "loading" });
    void (async () => {
      try {
        if (!loadDetail) throw new Error("DETAIL_UNAVAILABLE");
        const detail = await loadDetail(row, controller.signal);
        if (!controller.signal.aborted) setResult({ status: "ready", detail, key: detailKey });
      } catch (error) {
        if (!controller.signal.aborted)
          setResult({
            status: "failed",
            message:
              row.type === "과제" && error instanceof LmsRequestError && error.status === 403
                ? "이 과제에 접근할 수 없습니다."
                : row.type === "과제" && error instanceof LmsRequestError && error.status === 404
                  ? "이 과제를 찾을 수 없습니다."
                  : fileDetails && error instanceof LmsRequestError && error.status === 404
                    ? "내 파일에서 메모를 찾을 수 없습니다."
                    : "세부 정보를 불러오지 못했습니다.",
          });
      }
    })();
    return () => controller.abort();
  }, [row.key, row.type, row.archiveMutationId, fileDetails, detailKey, loadDetail, retry]);
  const detail: TaskDetail | undefined =
    row.type === "개인" && !row.archiveMutationId && !fileDetails
      ? {
          title: row.title,
          due: row.due,
          body: { kind: "text", value: row.details },
        }
      : result.status === "ready" && result.key === detailKey
        ? result.detail
        : undefined;
  const html = useMemo(
    () =>
      detail?.body.kind === "html"
        ? assignmentBody(detail.body.value, row.href!)
        : "",
    [detail?.body.kind, detail?.body.value, row.href],
  );
  const memo = row.type === "개인" && detail && !detail.restricted && detail.body.kind === "text"
    ? detail.body.value
    : undefined;
  const memoFileUsage = detail?.memoFileUsage;
  const showFileFooter = memoFileUsage && !confirmDelete && !confirmPurge;
  const date = detail?.due ?? row.due;
  const dateText =
    date.kind === "known"
      ? formatTime(date.at)
      : date.kind === "none"
        ? "지정되지 않음"
        : "확인 필요";
  if (editing && row.type === "개인" && editActions && updateEdit)
    return (
      <PlannerEditor
        fullscreen={fullscreen}
        onFullscreenChange={setFullscreen}
        noteId={row.key.slice(8)}
        anchor={anchor}
        contentArea={contentArea}
        offsetX={offsetX}
        close={close}
        cache={editCache}
        recoveredMemo={recoveredMemo}
        update={updateEdit}
        actions={editActions}
        state={editState}
        courses={courses}
        finishEditing={async () => {
          if (recoveredMemo !== undefined) await clearMemoRecovery?.(row.key.slice(8));
          editActions.clearFeedback(row.key.slice(8));
          updateEdit(undefined);
          setEditing(false);
        }}
      />
    );
  return (
    <TaskPopover
      fullscreen={fullscreen}
      onFullscreenChange={setFullscreen}
      anchor={anchor}
      contentArea={contentArea}
      offsetX={offsetX}
      id={id}
      headingId={headingId}
      title={
        row.type === "과제" ? (
          <a href={row.href} target="_blank" rel="noopener noreferrer">
            {detail?.title ?? row.title}
          </a>
        ) : (
          row.title
        )
      }
      close={close}
      footerAction={confirmPurge && purgeArchive && purgeId ? (
        <div className="task-detail-actions">
          <button type="button" className="task-cancel" disabled={purging} onClick={() => setConfirmPurge(false)}>
            취소
          </button>
          <button
            type="button"
            className="planner-submit planner-submit-danger"
            disabled={purging || restoring}
            onClick={async () => {
              setDeleteError(false);
              setPurging(true);
              try {
                const result = await purgeArchive(row.key.slice(8), purgeId);
                if (result === "failed") setDeleteError(true);
                else close();
              } catch {
                setDeleteError(true);
              } finally {
                setPurging(false);
              }
            }}
          >
            {purging ? "영구 삭제 중" : "영구 삭제"}
          </button>
        </div>
      ) : confirmDelete && deleteActions ? (
        <div className="task-detail-actions">
          <button
            type="button"
            className="task-cancel"
            disabled={deleteState?.saving}
            onClick={() => setConfirmDelete(false)}
          >
            취소
          </button>
          <button
            type="button"
            className="planner-submit planner-submit-danger"
            disabled={mutationBusy}
            onClick={async () => {
              setDeleteError(false);
              try {
                if (await deleteActions.remove(row.key.slice(8))) {
                  updateEdit?.(undefined);
                  close();
                }
              } catch {
                setDeleteError(true);
              }
            }}
          >
            삭제
          </button>
        </div>
      ) : showFileFooter || hasFooterActions ? (
        <>
          {showFileFooter && <MemoFileFooter usage={memoFileUsage} />}
          {hasFooterActions && (
            <div className="task-detail-actions">
              {restoreActions && (
                <button
                  type="button"
                  className="planner-submit"
                  disabled={restoring || row.due.kind !== "known"}
                  onClick={() => void restoreActions.restore(row.key.slice(8))}
                >
                  {restoreState?.saving ? "복원 중" : "복원"}
                </button>
              )}
              {purgeId && (
                <button
                  type="button"
                  className="planner-submit planner-submit-danger-outline"
                  disabled={restoring}
                  onClick={() => { setDeleteError(false); setConfirmPurge(true); }}
                >
                  영구 삭제
                </button>
              )}
            </div>
          )}
        </>
      ) : undefined}
      headerAction={
        row.type === "개인" && (deleteActions || editActions) ? (
          <>
            {deleteActions && (
              <button
                type="button"
                className="task-detail-retry"
                aria-label="개인 할 일 삭제"
                title="삭제"
                disabled={mutationBusy}
                onClick={() => setConfirmDelete(true)}
              >
                <Trash2 size={16} />
              </button>
            )}
            {editActions && (
              <button
                type="button"
                className="task-detail-retry"
                aria-label="개인 할 일 수정"
                title="수정"
                disabled={mutationBusy || confirmDelete}
                onClick={() => setEditing(true)}
              >
                <Pencil size={16} />
              </button>
            )}
          </>
        ) : undefined
      }
    >
      {confirmPurge && purgeArchive && purgeId ? (
        <div className="task-detail-content">
          <p>이 할 일을 영구 삭제할까요? 할 일과 메모를 복원할 수 없게 됩니다.</p>
          {deleteError && <p role="status">영구 삭제를 시작하지 못했습니다. 새로고침 후 다시 확인해 주세요.</p>}
        </div>
      ) : confirmDelete && deleteActions ? (
        <div className="task-detail-content">
          <p>이 할 일을 삭제함으로 옮길까요?</p>
          {(deleteError || deleteState?.message) && (
            <p role="status">
              {deleteState?.message ||
                "삭제하지 못했습니다. 다시 시도해 주세요."}
            </p>
          )}
        </div>
      ) : (
        <div className="task-detail-content">
          {restoreActions && row.restoring && !restoreState && <p role="status">다른 화면에서 복원 중이거나 결과 확인이 필요합니다. 복원을 시작한 화면에서 확인해 주세요.</p>}
          {restoreActions && restoreState?.uncertain && (
            <RestoreRecovery entity={row.key.slice(8)} state={restoreState} actions={restoreActions} />
          )}
          {restoreActions && row.due.kind !== "known" && <p role="status">날짜 없는 할 일의 복원은 아직 지원하지 않습니다.</p>}
          <p className="task-detail-date">
            {row.type === "개인" ? "예정 일시" : "마감"}: {dateText}
            {date.kind === "known" ? " (한국 시간)" : ""}
          </p>
          {row.expiresAt && (
            <p className="task-detail-date">
              삭제 기한: {formatTime(row.expiresAt)} (한국 시간)
            </p>
          )}
          <div className="task-detail-course">
            <span>과목</span>
            {row.courseId ? (
              <a
                href={`https://canvas.ssu.ac.kr/courses/${row.courseId}`}
                target="_blank"
                rel="noopener noreferrer"
              >
                {row.courseName}
              </a>
            ) : (
              <span>{row.courseName}</span>
            )}
          </div>
          <div className="task-detail-description">
            <span>세부 정보</span>
            {memo !== undefined ? (
              <PersonalMemo details={memo} fileDetails={fileDetails} isFileMemo={!!memoFileUsage} noteId={row.key.slice(8)}
                actions={restoreActions ? undefined : editActions} state={editState}
                locked={mutationBusy} />
            ) : <div className="task-detail-body">
              {detail ? (
                detail.restricted ? (
                  <p role="status">
                    현재 접근이 제한된 과제입니다. 원본 과제 페이지에서 확인해
                    주세요.
                  </p>
                ) : detail.body.kind === "text" ? (
                  <p className="task-detail-text">{detail.body.value || "등록된 내용이 없습니다."}</p>
                ) : html ? (
                  <div dangerouslySetInnerHTML={{ __html: html }} />
                ) : (
                  <p>등록된 내용이 없습니다.</p>
                )
              ) : result.status === "failed" ? (
                <div role="alert">
                  {result.message}
                  <button
                    type="button"
                    className="task-detail-retry"
                    aria-label="세부 정보 다시 불러오기"
                    title="다시 불러오기"
                    onClick={() => setRetry((value) => value + 1)}
                  >
                    <RefreshCw size={16} />
                  </button>
                </div>
              ) : (
                <p role="status">세부 정보를 불러오는 중입니다.</p>
              )}
            </div>}
          </div>
        </div>
      )}
    </TaskPopover>
  );
}

function formatBytes(bytes: number, exact = false): string {
  const units = ["B", "KB", "MB", "GB", "TB"];
  const index = bytes > 0 ? Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1) : 0;
  const value = bytes / 1024 ** index;
  const display = `${value.toLocaleString("ko-KR", { maximumFractionDigits: 1 })} ${units[index]}`;
  return exact && Number(value.toFixed(1)) !== value ? `${display} (${bytes.toLocaleString("ko-KR")} B)` : display;
}

function useFileTooltip(open: boolean, setOpen: (open: boolean) => void, visibleOnly = false) {
  const [pointerX, setPointerX] = useState<number | null>(null);
  const { refs, floatingStyles, context, isPositioned } = useFloating({
    open,
    onOpenChange(next, event, reason) {
      setOpen(next);
      if (next && reason === "hover" && event && "clientX" in event && typeof event.clientX === "number") {
        setPointerX(event.clientX);
      } else {
        setPointerX(null);
        refs.setPositionReference(refs.domReference.current);
      }
    },
    placement: "top",
    strategy: "fixed",
    middleware: [offset(6), flip({ padding: 6 }), shift({ padding: 6 })],
    whileElementsMounted: autoUpdate,
  });
  const hover = useHover(context, { mouseOnly: true });
  const focus = useFocus(context, { visibleOnly });
  const clientPoint = useClientPoint(context, { axis: "x", x: pointerX, enabled: pointerX !== null });
  const { getReferenceProps } = useInteractions([hover, focus, clientPoint]);
  return {
    open,
    followsPointer: pointerX !== null,
    anchor: {
      ...getReferenceProps({
        onMouseMove(event) {
          if (!open) return;
          if (pointerX === null) context.onOpenChange(true, event.nativeEvent, "hover");
          else setPointerX(event.clientX);
        },
      }),
      ref: refs.setReference,
    },
    tooltip: {
      ref: refs.setFloating,
      style: { ...floatingStyles, visibility: isPositioned ? "visible" as const : "hidden" as const },
    },
  };
}

function MemoFileFooter({ usage }: { usage: NonNullable<TaskDetail["memoFileUsage"]> }) {
  const [activeTip, setActiveTip] = useState<"manage" | "usage" | null>(null);
  const [hoveredSegment, setHoveredSegment] = useState(0);
  const changeTip = (target: "manage" | "usage", open: boolean) => {
    setActiveTip(current => open ? target : current === target ? null : current);
  };
  const manageTip = useFileTooltip(activeTip === "manage", open => changeTip("manage", open));
  const usageTip = useFileTooltip(activeTip === "usage", open => changeTip("usage", open), true);
  const { bytes, quota: snapshot } = usage;
  const quota = snapshot && snapshot.quota > 0 ? snapshot : null;
  const used = quota?.quota_used ?? 0;
  const visibleUsed = quota ? Math.min(used, quota.quota) : 0;
  const remaining = quota ? quota.quota - visibleUsed : 0;
  const scale = quota ? Math.max(quota.quota, used) : 1;
  const otherBytes = quota && bytes <= used ? used - bytes : null;
  const memo = {
    key: "memo", label: "현재 할 일", bytes,
    description: "이 할 일의 실제 파일 크기", Icon: FileUp,
  };
  const usedSegments = otherBytes === null
    ? [{ key: "used", label: "전체 사용량", bytes: used, description: "Canvas 할당량에 집계된 사용량", Icon: Files }]
    : [memo, { key: "other", label: "나머지 파일", bytes: otherBytes, description: "내 파일의 다른 항목이 사용하는 용량", Icon: Files }];
  const segments = [
    ...usedSegments,
    { key: "free", label: "남은 공간", bytes: remaining, description: "추가로 저장할 수 있는 용량", Icon: HardDrive },
  ].filter(part => part.bytes > 0);
  const segment = (quota && usageTip.followsPointer ? segments[hoveredSegment] : undefined) ?? memo;
  const quotaLabel = quota ? `${formatBytes(used)} / ${formatBytes(quota.quota)}` : "용량 확인 불가";
  const amounts = [
    `현재 할 일 ${formatBytes(bytes, true)}`,
    ...(otherBytes === null ? [] : [`나머지 파일 ${formatBytes(otherBytes, true)}`]),
    ...(quota ? [
      `남은 공간 ${formatBytes(remaining, true)}`,
      `내 파일 ${formatBytes(used, true)} / ${formatBytes(quota.quota, true)}`,
    ] : ["용량 확인 불가"]),
  ];
  const description = amounts.join(" · ");
  return (
    <div className="task-file-footer">
      <a
        {...manageTip.anchor}
        className="task-file-manage"
        href="https://canvas.ssu.ac.kr/files"
        target="_blank"
        rel="noopener noreferrer"
        aria-label="내 파일 열기"
      >
        <HardDrive size={14} aria-hidden="true" />
      </a>
      <span className="task-file-quota" aria-hidden="true">{quotaLabel}</span>
      {manageTip.open && (
        <div {...manageTip.tooltip} className="task-file-tooltip" aria-hidden="true">내 파일 열기</div>
      )}
      <div className="task-file-usage">
        <div
          {...usageTip.anchor}
          className="task-file-meter"
          data-unavailable={!quota || undefined}
          tabIndex={0}
          role={quota ? "meter" : "img"}
          aria-label={quota ? "내 파일 사용량" : description}
          aria-valuemin={quota ? 0 : undefined}
          aria-valuemax={quota?.quota}
          aria-valuenow={quota ? visibleUsed : undefined}
          aria-valuetext={quota ? description : undefined}
        >
          {quota && segments.map((part, index) => (
            <span
              key={part.key}
              className={`task-file-meter-${part.key}`}
              style={{ flexGrow: part.bytes / scale }}
              onMouseEnter={() => setHoveredSegment(index)}
            />
          ))}
        </div>
      </div>
      {usageTip.open && (
        <div {...usageTip.tooltip} className="task-file-tooltip task-file-usage-card" aria-hidden="true">
          <div className="task-file-usage-segment">
            <segment.Icon size={14} aria-hidden="true" />
            <span>{segment.label}</span>
            <strong>{formatBytes(segment.bytes)}</strong>
          </div>
          <p>{segment.description}</p>
          {quota && otherBytes === null && segment !== memo && (
            <p>현재 할 일 {formatBytes(bytes)}</p>
          )}
        </div>
      )}
    </div>
  );
}

function PersonalMemo({ details, fileDetails, isFileMemo, noteId, actions, state, locked }: {
  details: string;
  fileDetails: string | undefined;
  isFileMemo: boolean;
  noteId: string;
  actions: EditActions | undefined;
  state: EditState | undefined;
  locked: boolean;
}) {
  const guard = useRef(false);
  const [pending, setPending] = useState<string>();
  const [error, setError] = useState(false);
  const body = isFileMemo ? details : readPlannerMemo(details);
  const save = actions?.saveMemoTask;
  const disabled = locked || pending !== undefined || state?.saving || state?.uncertain;
  const message = pending !== undefined ? "체크리스트 저장 중" :
    ((state?.uncertain || state?.source === "checklist") && state.message) ||
    (error ? "체크를 저장하지 못했습니다. 다시 시도해 주세요." : "");
  return <div className="task-detail-memo">
    <div className="task-detail-body">
      <MemoMarkdown body={pending ?? body} tasksDisabled={disabled} onTaskChange={save ? async (offset, checked) => {
        if (guard.current || disabled) return;
        const next = toggleMemoTask(body, offset, checked);
        if (next === body) return;
        guard.current = true;
        setPending(next);
        setError(false);
        try { setError((await save(noteId, fileDetails ?? details, offset, checked, fileDetails ? body : undefined)).status === "failed"); }
        catch { setError(true); }
        finally { guard.current = false; setPending(undefined); }
      } : undefined} />
    </div>
    {save && <div className="task-detail-memo-footer">
      <span className="task-detail-memo-status" role="status">{message}</span>
      {message && state?.uncertain && <button type="button" disabled={state.saving}
        onClick={() => void actions.recheck(noteId)}>저장 결과 다시 확인</button>}
    </div>}
  </div>;
}

function RestoreRecovery({ entity, state, actions }: {
  entity: string;
  state: RestoreState;
  actions: RestoreActions;
}) {
  return (
    <div role="status">
      <p>{state.message}</p>
      <button disabled={state.saving} onClick={() => void actions.recheck(entity)}>
        복원 결과 다시 확인
      </button>
      {state.candidates?.map(note => (
        <p key={note.id}>
          <button disabled={state.saving} onClick={() => void actions.connect(entity, note.id)}>
            {note.title} · {note.due.kind === "known" ? formatTime(note.due.at) : "날짜 없음"}
            {" · "}{note.courseId ? `과목 ${note.courseId}` : "공통"}
            {" · "}{note.markedComplete ? "완료" : "미완료"}
          </button>
        </p>
      ))}
      {state.reviewed && (
        <button disabled={state.saving} onClick={() => {
          if (window.confirm("이미 복원된 항목이 없는지 확인했습니까? 새로 복원하면 중복될 수 있습니다.")) {
            void actions.retry(entity);
          }
        }}>
          해당 항목 없음 · 새로 복원
        </button>
      )}
    </div>
  );
}
