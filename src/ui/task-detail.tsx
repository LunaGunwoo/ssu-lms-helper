import type { DeleteActions } from "../lms/planner-delete";
import { PlannerEditor, type EditDraft } from "./planner-editor";
import type { EditActions, EditState } from "../lms/planner-edit";
import { useEffect, useId, useMemo, useState } from "react";
import { RefreshCw, Pencil, Trash2 } from "lucide-react";
import { TaskPopover } from "./task-popover";
import { LmsRequestError } from "../lms/client";
import { assignmentBody } from "./detail-content";
import {
  formatTime,
  type DetailLoader,
  type TaskDetail,
  type TaskRow,
} from "./model";
import "./task-detail.css";

type Result =
  | { status: "loading" }
  | { status: "ready"; detail: TaskDetail }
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
  updateEdit,
  deleteActions,
  deleteState,
  mutationBusy = false,
  courses = [],
}: {
  deleteActions?: DeleteActions;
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
  updateEdit?: (value: EditDraft | undefined) => void;
  courses?: { id: string; name: string }[];
}) {
  const headingId = useId();
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleteError, setDeleteError] = useState(false);
  const [editing, setEditing] = useState(false);
  const [result, setResult] = useState<Result>({ status: "loading" });
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    if (row.type !== "과제") return;
    const controller = new AbortController();
    setResult({ status: "loading" });
    void (async () => {
      try {
        if (!loadDetail) throw new Error("DETAIL_UNAVAILABLE");
        const detail = await loadDetail(row, controller.signal);
        if (!controller.signal.aborted) setResult({ status: "ready", detail });
      } catch (error) {
        if (!controller.signal.aborted)
          setResult({
            status: "failed",
            message:
              error instanceof LmsRequestError && error.status === 403
                ? "이 과제에 접근할 수 없습니다."
                : error instanceof LmsRequestError && error.status === 404
                  ? "이 과제를 찾을 수 없습니다."
                  : "세부 정보를 불러오지 못했습니다.",
          });
      }
    })();
    return () => controller.abort();
  }, [row.key, row.type, loadDetail, retry]);
  const detail: TaskDetail | undefined =
    row.type === "개인"
      ? {
          title: row.title,
          due: row.due,
          body: { kind: "text", value: row.details },
        }
      : result.status === "ready"
        ? result.detail
        : undefined;
  const html = useMemo(
    () =>
      detail?.body.kind === "html"
        ? assignmentBody(detail.body.value, row.href!)
        : "",
    [detail?.body.kind, detail?.body.value, row.href],
  );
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
        noteId={row.key.slice(8)}
        anchor={anchor}
        contentArea={contentArea}
        offsetX={offsetX}
        close={close}
        cache={editCache}
        update={updateEdit}
        actions={editActions}
        state={editState}
        courses={courses}
        saved={() => {
          updateEdit(undefined);
          setEditing(false);
        }}
      />
    );
  return (
    <TaskPopover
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
      headerAction={
        row.type === "개인" ? (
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
      {confirmDelete && deleteActions ? (
        <div className="task-detail-content">
          <p>정말로 삭제 하시겠습니까?</p>
          <div className="task-detail-actions">
            <button
              type="button"
              className="task-confirm-delete"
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
            <button
              type="button"
              className="task-confirm-cancel"
              disabled={deleteState?.saving}
              onClick={() => setConfirmDelete(false)}
            >
              취소
            </button>
          </div>
          {(deleteError || deleteState?.message) && (
            <p role="status">
              {deleteState?.message ||
                "삭제하지 못했습니다. 다시 시도해 주세요."}
            </p>
          )}
        </div>
      ) : (
        <div className="task-detail-content">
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
            <div className="task-detail-body">
              {detail ? (
                detail.restricted ? (
                  <p role="status">
                    현재 접근이 제한된 과제입니다. 원본 과제 페이지에서 확인해
                    주세요.
                  </p>
                ) : detail.body.kind === "text" ? (
                  <p className="task-detail-text">
                    {detail.body.value || "등록된 내용이 없습니다."}
                  </p>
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
            </div>
          </div>
        </div>
      )}
    </TaskPopover>
  );
}
