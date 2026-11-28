import type { RestoreActions, RestoreState } from '../lms/planner-restore';
import type { DeleteActions } from "../lms/planner-delete";
import { PlannerEditor, type EditDraft } from "./planner-editor";
import type { EditActions, EditState } from "../lms/planner-edit";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { RefreshCw, Pencil, Trash2 } from "lucide-react";
import { TaskPopover } from "./task-popover";
import { LmsRequestError } from "../lms/client";
import { assignmentBody } from "./detail-content";
import { readPlannerMemo, toggleMemoTask } from "../lms/planner-memo";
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
  recoveredMemo,
  clearMemoRecovery,
  updateEdit,
  deleteActions,
  restoreActions, restoreState,
  deleteState,
  mutationBusy = false,
  courses = [],
}: {
  deleteActions?: DeleteActions;
  restoreActions?: RestoreActions | undefined;
  restoreState?: RestoreState | undefined;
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
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleteError, setDeleteError] = useState(false);
  const [editing, setEditing] = useState(() => editCache !== undefined || recoveredMemo !== undefined);
  const [result, setResult] = useState<Result>({ status: "loading" });
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    if (row.type !== "과제" && !row.archiveMutationId) return;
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
              row.type === "과제" && error instanceof LmsRequestError && error.status === 403
                ? "이 과제에 접근할 수 없습니다."
                : row.type === "과제" && error instanceof LmsRequestError && error.status === 404
                  ? "이 과제를 찾을 수 없습니다."
                  : "세부 정보를 불러오지 못했습니다.",
          });
      }
    })();
    return () => controller.abort();
  }, [row.key, row.type, row.archiveMutationId, loadDetail, retry]);
  const detail: TaskDetail | undefined =
    row.type === "개인" && !row.archiveMutationId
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
  const memo = row.type === "개인" && detail && !detail.restricted && detail.body.kind === "text"
    ? detail.body.value
    : undefined;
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
        recoveredMemo={recoveredMemo}
        update={updateEdit}
        actions={editActions}
        state={editState}
        courses={courses}
        finishEditing={async () => {
          if (recoveredMemo !== undefined) await clearMemoRecovery?.(row.key.slice(8));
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
      footerAction={restoreActions ? <button className="planner-submit" disabled={row.restoring || restoreState?.saving || restoreState?.uncertain || row.due.kind !== "known"} onClick={() => void restoreActions.restore(row.key.slice(8))}>{restoreState?.saving ? "복원 중" : "복원"}</button> : undefined}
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
              className="task-cancel"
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
              <PersonalMemo details={memo} noteId={row.key.slice(8)}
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

function PersonalMemo({ details, noteId, actions, state, locked }: {
  details: string;
  noteId: string;
  actions: EditActions | undefined;
  state: EditState | undefined;
  locked: boolean;
}) {
  const guard = useRef(false);
  const [pending, setPending] = useState<string>();
  const [error, setError] = useState(false);
  const body = readPlannerMemo(details);
  const save = actions?.saveMemoTask;
  const disabled = locked || pending !== undefined || state?.saving || state?.uncertain;
  const message = pending !== undefined ? "체크리스트 저장 중" : state?.message ||
    (error ? "체크를 저장하지 못했습니다. 다시 시도해 주세요." : "");
  return <div className="task-detail-memo">
    {save && message && <p className="task-detail-memo-status" role="status">
      {message}
      {state?.uncertain && <button type="button" disabled={state.saving}
        onClick={() => void actions.recheck(noteId)}>저장 결과 다시 확인</button>}
    </p>}
    <div className="task-detail-body">
      <MemoMarkdown body={pending ?? body} tasksDisabled={disabled} onTaskChange={save ? async (offset, checked) => {
        if (guard.current || disabled) return;
        const next = toggleMemoTask(body, offset, checked);
        if (next === body) return;
        guard.current = true;
        setPending(next);
        setError(false);
        try { setError((await save(noteId, details, offset, checked)).status === "failed"); }
        catch { setError(true); }
        finally { guard.current = false; setPending(undefined); }
      } : undefined} />
    </div>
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
