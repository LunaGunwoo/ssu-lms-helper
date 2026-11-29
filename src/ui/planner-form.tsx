import { useId, useRef, useState } from "react";
import { TaskPopover } from "./task-popover";
import { PlannerMemoEditor } from "./planner-memo-editor";
import { PLANNER_TITLE_LIMIT } from "../lms/planner";
import {
  koreaInput,
  koreaToday,
  type CreationState,
  type PlannerNoteInput,
} from "../lms/planner-create";
export type PlannerDraft = {
  title: string;
  date: string;
  courseId: string;
  details: string;
  memoStorage?: "canvas" | "file";
};
export const newPlannerDraft = (): PlannerDraft => ({
  title: "",
  date: koreaToday(),
  courseId: "",
  details: "",
});
export type CreateActions = {
  submit: (input: PlannerNoteInput, retry?: boolean) => Promise<boolean>;
  recheck: () => Promise<void>;
  clearMemoRecovery?: (id: string) => Promise<void>;
};
export function PlannerForm({
  anchor,
  contentArea,
  close,
  draft,
  update,
  courses,
  state,
  actions,
  saved,
}: {
  anchor: HTMLButtonElement;
  contentArea: HTMLElement;
  close: () => void;
  draft: PlannerDraft;
  update: (draft: PlannerDraft) => void;
  courses: { id: string; name: string }[];
  state: CreationState;
  actions: CreateActions;
  saved: () => void;
}) {
  const id = useId(),
    heading = useId(),
    formId = useId();
  const guard = useRef(false);
  const [error, setError] = useState("");
  const [fullscreen, setFullscreen] = useState(false);
  const missingCourse =
    !!draft.courseId && !courses.some((c) => c.id === draft.courseId);
  const overLength = draft.title.trim().length > PLANNER_TITLE_LIMIT;
  return (
    <TaskPopover
      fullscreen={fullscreen}
      onFullscreenChange={setFullscreen}
      anchor={anchor}
      contentArea={contentArea}
      offsetX={null}
      id={id}
      headingId={heading}
      title="개인 할 일 추가"
      close={close}
      footerAction={
        <button
          className="planner-submit"
          form={formId}
          type="submit"
          disabled={
            !state.ready ||
            state.saving ||
            missingCourse ||
            overLength ||
            (state.unresolved.length > 0 &&
              (!state.reviewed || state.unresolved.some((r) => r.noteId)))
          }
        >
          {state.saving
            ? "저장 중"
            : state.unresolved.length
              ? "새로 추가"
              : "추가"}
        </button>
      }
      inputFocus
    >
      <form
        id={formId}
        className="planner-form"
        onSubmit={async (event) => {
          event.preventDefault();
          if (guard.current || state.saving || missingCourse || overLength) return;
          guard.current = true;
          setError("");
          try {
            if (
              await actions.submit(
                {
                  title: draft.title,
                  details: draft.details,
                  todoDate: koreaInput(draft.date),
                  courseId: draft.courseId || null,
                  ...(draft.memoStorage === "file" ? { memoStorage: "file" as const } : {}),
                },
                state.unresolved.length > 0,
              )
            )
              saved();
          } catch {
            setError("제목과 예정 일시를 확인해 주세요.");
          } finally {
            guard.current = false;
          }
        }}
      >
        <PlannerFields
          draft={draft}
          update={update}
          courses={courses}
          disabled={state.saving}
        />
        {missingCourse && (
          <p role="alert">현재 학기의 과목이나 공통을 다시 선택해 주세요.</p>
        )}
        {error && <p role="alert">{error}</p>}
        {state.message && <p role="status">{state.message}</p>}
        {state.unresolved.length > 0 && (
          <button
            type="button"
            disabled={state.saving}
            onClick={() => {
              void actions.recheck();
            }}
          >
            목록 다시 확인
          </button>
        )}
      </form>
    </TaskPopover>
  );
}

function FieldLength({ id, length, limit }: { id: string; length: number; limit: number }) {
  const excess = length - limit;
  return <small id={id} className="planner-field-length" data-over-limit={excess > 0 || undefined}>
    {length.toLocaleString("ko-KR")} / {limit.toLocaleString("ko-KR")}
    {excess > 0 && ` (${excess.toLocaleString("ko-KR")}자 초과)`}
  </small>;
}

export function PlannerFields({
  draft,
  update,
  courses,
  disabled,
  dateRequired = true,
  courseLocked = false,
}: {
  draft: PlannerDraft;
  update: (draft: PlannerDraft) => void;
  courses: { id: string; name: string }[];
  disabled: boolean;
  dateRequired?: boolean;
  courseLocked?: boolean;
}) {
  const titleId = useId();
  const memoId = useId();
  const fileMemo = draft.memoStorage === "file";
  const titleLength = draft.title.trim().length;
  const missingCourse =
    !!draft.courseId && !courses.some((c) => c.id === draft.courseId);
  return (
    <fieldset disabled={disabled}>
      <label>
        <span className="planner-field-heading">
          <span id={titleId}>제목</span>
          <FieldLength id={titleId + "-count"} length={titleLength} limit={PLANNER_TITLE_LIMIT} />
        </span>
        <input
          required
          aria-labelledby={titleId}
          aria-describedby={titleId + "-count"}
          aria-invalid={titleLength > PLANNER_TITLE_LIMIT}
          value={draft.title}
          onChange={(e) => update({ ...draft, title: e.target.value })}
        />
      </label>
      <label>
        예정 일시 (한국 시간)
        <input
          required={dateRequired}
          type="datetime-local"
          step="60"
          value={draft.date}
          onChange={(e) => update({ ...draft, date: e.target.value })}
        />
      </label>
      <label>
        과목
        <select
          disabled={courseLocked}
          value={draft.courseId}
          onChange={(e) => update({ ...draft, courseId: e.target.value })}
        >
          <option value="">공통</option>
          {missingCourse && (
            <option value={draft.courseId}>
              선택한 과목을 다시 확인해 주세요.
            </option>
          )}
          {courses.map((c) => (
            <option value={c.id} key={c.id}>
              {c.name}
            </option>
          ))}
        </select>
      </label>
      <div className="planner-memo">
        <div className="planner-field-heading">
          <label htmlFor={memoId}>메모</label>
          <div className="planner-memo-storage">
            {fileMemo && (
              <small id={memoId + "-storage-hint"}>
                캘린더에 할 일이 표시되며 메모는 내 파일 용량을 사용합니다.
              </small>
            )}
            <select
              aria-label="메모 저장 위치"
              aria-describedby={fileMemo ? memoId + "-storage-hint" : undefined}
              value={draft.memoStorage ?? "canvas"}
              onChange={e => update({ ...draft, memoStorage: e.target.value === "file" ? "file" : "canvas" })}
            >
              <option value="canvas">Canvas 메모</option>
              <option value="file">개인 파일 (.md)</option>
            </select>
          </div>
        </div>
        <PlannerMemoEditor id={memoId} details={draft.details}
          disabled={disabled} update={details => update({ ...draft, details })} />
      </div>
    </fieldset>
  );
}
