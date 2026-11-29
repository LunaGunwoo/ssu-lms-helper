import { useEffect, useId, useRef, useState } from "react";
import { TaskPopover } from "./task-popover";
import { PlannerFields, type PlannerDraft } from "./planner-form";
import {
  deriveNotePatch,
  editDraft,
  type EditActions,
  type EditableNote,
  type EditState,
  type PlannerNotePatch,
} from "../lms/planner-edit";
export type EditDraft = { base: EditableNote; draft: PlannerDraft };
export function PlannerEditor({
  noteId,
  anchor,
  contentArea,
  offsetX,
  close,
  cache,
  recoveredMemo,
  update,
  actions,
  state,
  courses,
  finishEditing,
  fullscreen,
  onFullscreenChange,
}: {
  noteId: string;
  anchor: HTMLButtonElement;
  contentArea: HTMLElement;
  offsetX: number | null;
  close: () => void;
  cache: EditDraft | undefined;
  recoveredMemo?: string | undefined;
  update: (value: EditDraft) => void;
  actions: EditActions;
  state: EditState | undefined;
  courses: { id: string; name: string }[];
  finishEditing: () => Promise<void>;
  fullscreen: boolean;
  onFullscreenChange: (fullscreen: boolean) => void;
}) {
  const id = useId(),
    heading = useId(),
    form = useId();
  const [loaded, setLoaded] = useState(false),
    [message, setMessage] = useState("");
  const guard = useRef(false);
  useEffect(() => {
    const controller = new AbortController();
    setLoaded(false);
    setMessage("");
    void actions.read(noteId, controller.signal).then(
      (note) => {
        if (controller.signal.aborted) return;
        if (!cache) {
          const draft = editDraft(note);
          update({ base: note, draft: { ...draft, details: recoveredMemo ?? draft.details } });
        }
        else if (cache.draft.details === editDraft(cache.base).details &&
          (cache.draft.memoStorage ?? "canvas") === (editDraft(cache.base).memoStorage ?? "canvas") &&
          (cache.base.details !== note.details || cache.base.memoBody !== note.memoBody)) {
          const latest = editDraft(note);
          const { memoBody: _, ...base } = cache.base;
          update({
            base: { ...base, details: note.details, ...(note.memoBody === undefined ? {} : { memoBody: note.memoBody }) },
            draft: { ...cache.draft, details: latest.details, memoStorage: latest.memoStorage ?? "canvas" },
          });
        }
        setLoaded(true);
      },
      () => {
        if (!controller.signal.aborted)
          setMessage(
            "원본을 불러오지 못했습니다. 삭제 또는 접근 권한을 확인해 주세요.",
          );
      },
    );
    return () => controller.abort();
  }, [noteId, actions, recoveredMemo]);
  let patch: PlannerNotePatch | undefined,
    invalid = false;
  try {
    patch = cache && deriveNotePatch(cache.base, cache.draft);
  } catch {
    invalid = true;
  }
  const unavailableCourse =
    !!cache?.draft.courseId &&
    cache.draft.courseId !== (cache.base.courseId ?? "") &&
    !courses.some((c) => c.id === cache.draft.courseId);
  const options =
    cache?.base.courseId && !courses.some((c) => c.id === cache.base.courseId)
      ? [
          {
            id: cache.base.courseId,
            name: `현재 연결 과목 ${cache.base.courseId}`,
          },
          ...courses,
        ]
      : courses;
  const readyToSave = loaded && cache !== undefined && !state?.saving &&
    !state?.uncertain && !invalid && !unavailableCourse && patch !== undefined;
  const hasChanges = !!patch && Object.keys(patch).length > 0;
  const disabled = !readyToSave || !hasChanges;
  const unchanged = readyToSave && !hasChanges;
  const unchangedHint = `${form}-unchanged`;
  const finish = async () => {
    try {
      await finishEditing();
    } catch {
      setMessage("복구 초안을 정리하지 못했습니다. 다시 시도해 주세요.");
    }
  };
  return (
    <TaskPopover
      fullscreen={fullscreen}
      onFullscreenChange={onFullscreenChange}
      anchor={anchor}
      contentArea={contentArea}
      offsetX={offsetX}
      id={id}
      headingId={heading}
      title="개인 할 일 수정"
      close={close}
      footerAction={
        <>
          <button
            className="task-cancel"
            type="button"
            disabled={state?.saving || state?.uncertain}
            onClick={() => {
              if (!guard.current) void finish();
            }}
          >
            취소
          </button>
          <span
            className="planner-save-action"
            tabIndex={unchanged ? 0 : undefined}
            role={unchanged ? "group" : undefined}
            aria-label={unchanged ? "저장" : undefined}
            aria-describedby={unchanged ? unchangedHint : undefined}
          >
            <button className="planner-submit" type="submit" form={form} disabled={disabled}>
              {state?.saving ? "저장 중" : "저장"}
            </button>
            {unchanged && (
              <span id={unchangedHint} className="planner-save-hint" role="tooltip">
                변경 사항이 없습니다.
              </span>
            )}
          </span>
        </>
      }
      inputFocus
    >
      <form
        id={form}
        className="planner-form"
        onSubmit={async (event) => {
          event.preventDefault();
          if (guard.current || disabled || !cache || !patch) return;
          guard.current = true;
          setMessage("");
          try {
            const result = await actions.save(cache.base, patch);
            if (result.status === "saved") await finish();
          } catch {
            setMessage(
              "저장하지 못했습니다. 입력과 현재 저장 상태를 확인해 주세요.",
            );
          } finally {
            guard.current = false;
          }
        }}
      >
        {cache ? (
          <PlannerFields
            draft={cache.draft}
            update={(draft) => update({ ...cache, draft })}
            courses={options}
            disabled={!loaded || !!state?.saving}
            dateRequired={
              cache.base.due.kind === "known" || cache.draft.date !== ""
            }
            courseLocked={cache.base.courseLocked}
          />
        ) : (
          <p role="status">{message || "원본을 불러오는 중입니다."}</p>
        )}
        {cache && message && <p role="alert">{message}</p>}
        {state?.message && (state.uncertain || state.source !== "checklist") && (
          <p role="status">{state.message}</p>
        )}
        {unavailableCourse && (
          <p role="alert">현재 선택 학기의 과목이나 공통을 선택해 주세요.</p>
        )}
        {state?.uncertain && (
          <button
            type="button"
            disabled={state.saving}
            onClick={async () => {
              const result = await actions.recheck(noteId);
              if (result.status === "saved") await finish();
            }}
          >
            수정 결과 다시 확인
          </button>
        )}
      </form>
    </TaskPopover>
  );
}
