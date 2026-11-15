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
  update,
  actions,
  state,
  courses,
  saved,
}: {
  noteId: string;
  anchor: HTMLButtonElement;
  contentArea: HTMLElement;
  offsetX: number | null;
  close: () => void;
  cache: EditDraft | undefined;
  update: (value: EditDraft) => void;
  actions: EditActions;
  state: EditState | undefined;
  courses: { id: string; name: string }[];
  saved: () => void;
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
        if (!cache) update({ base: note, draft: editDraft(note) });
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
  }, [noteId, actions]);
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
  const disabled =
    !loaded ||
    !cache ||
    state?.saving ||
    state?.uncertain ||
    invalid ||
    unavailableCourse ||
    !patch ||
    !Object.keys(patch).length;
  return (
    <TaskPopover
      anchor={anchor}
      contentArea={contentArea}
      offsetX={offsetX}
      id={id}
      headingId={heading}
      title="개인 할 일 수정"
      close={close}
      footerAction={
        <button
          className="planner-submit"
          type="submit"
          form={form}
          disabled={!!disabled}
        >
          {state?.saving ? "저장 중" : "저장"}
        </button>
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
          try {
            const result = await actions.save(cache.base, patch);
            if (result.status === "saved") saved();
          } catch {
            setMessage(
              "저장하지 못했습니다. 입력과 현재 저장 상태를 확인해 주세요.",
            );
          } finally {
            guard.current = false;
          }
        }}
      >
        {loaded && cache ? (
          <PlannerFields
            draft={cache.draft}
            update={(draft) => update({ ...cache, draft })}
            courses={options}
            disabled={!!state?.saving}
            dateRequired={
              cache.base.due.kind === "known" || cache.draft.date !== ""
            }
            courseLocked={cache.base.courseLocked}
          />
        ) : (
          <p role="status">{message || "원본을 불러오는 중입니다."}</p>
        )}
        {loaded && message && <p role="alert">{message}</p>}
        {state?.message && <p role="status">{state.message}</p>}
        {unavailableCourse && (
          <p role="alert">현재 선택 학기의 과목이나 공통을 선택해 주세요.</p>
        )}
        {state?.uncertain && (
          <button
            type="button"
            disabled={state.saving}
            onClick={async () => {
              const result = await actions.recheck(noteId);
              if (result.status === "saved") saved();
            }}
          >
            수정 결과 다시 확인
          </button>
        )}
      </form>
    </TaskPopover>
  );
}
