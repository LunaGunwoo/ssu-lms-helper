// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { TodoPanel } from "../src/ui/panel";
import type { EditActions, EditableNote, EditResult } from "../src/lms/planner-edit";
import { LmsRequestError } from "../src/lms/client";
import {
  emptySection,
  type DetailLoader,
  type PanelState,
  type TaskDetail,
  type TaskRow,
} from "../src/ui/model";

vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
let root: Root;
let container: HTMLDivElement;
let referenceX = 100;
let referenceY = 100;
let contentX = 40;
let contentWidth = 800;
let resizeContent = () => {};
let disconnectContent = vi.fn();
const assignment: TaskRow = {
  key: "assignment:1:2",
  courseId: "1",
  termId: "10",
  courseName: "Fixture course",
  title: "Fixture task",
  type: "과제",
  due: { kind: "none" },
  href: "https://canvas.ssu.ac.kr/courses/1/assignments/2",
  note: "",
};
const note: TaskRow = {
  key: "planner:1",
  courseName: "공통",
  title: "Fixture note",
  type: "개인",
  markedComplete: false,
  details: "<script>Plain text</script>\nSecond line",
  due: { kind: "none" },
  note: "",
};
const state: PanelState = {
  busy: false,
  message: "",
  assignments: { status: "confirmed", rows: [assignment] },
  videos: emptySection("confirmed"),
  planner: { status: "confirmed", rows: [note] },
  personal: { status: "saved", pending: 0, records: [] },
};
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(private callback: ResizeObserverCallback) {}
      observe(element: Element) {
        if (element.classList.contains("task-list")) {
          resizeContent = () =>
            this.callback([], this as unknown as ResizeObserver);
          disconnectContent = this.disconnect;
        }
      }
      unobserve() {}
      disconnect = vi.fn();
    },
  );
  referenceX = 100;
  referenceY = 100;
  contentX = 40;
  contentWidth = 800;
  resizeContent = () => {};
  const rect = (x: number, y: number, width: number, height: number) => ({
    x,
    y,
    left: x,
    top: y,
    right: x + width,
    bottom: y + height,
    width,
    height,
    toJSON() {},
  });
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
    function (this: HTMLElement) {
      if (this === document.documentElement || this === document.body)
        return rect(0, 0, 1200, 900);
      if (this.classList.contains("task-list"))
        return rect(contentX, 80, contentWidth, 700);
      return this.classList.contains("task-detail")
        ? rect(0, 0, parseFloat(this.style.width) || 500, 300)
        : rect(referenceX, referenceY, 200, 30);
    },
  );
  vi.spyOn(HTMLElement.prototype, "getClientRects").mockImplementation(
    function (this: HTMLElement) {
      return [this.getBoundingClientRect()] as unknown as DOMRectList;
    },
  );
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(1200);
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(900);
  vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockImplementation(
    function (this: HTMLElement) {
      return this.classList.contains("task-detail")
        ? parseFloat(this.style.width) || 500
        : 200;
    },
  );
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(
    function (this: HTMLElement) {
      return this.classList.contains("task-detail") ? 300 : 30;
    },
  );
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = "";
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
const click = async (element: Element) => {
  await act(async () => {
    (element as HTMLElement).focus();
    (element as HTMLElement).click();
  });
};
const trigger = (key: string) =>
  [...container.querySelectorAll<HTMLButtonElement>(".task-trigger")].find(
    (button) => button.textContent?.includes(key),
  )!;
it.each([false, true])("confirms deletion in the footer of the personal detail (processed=%s)", async (processed) => {
  const remove = vi.fn(async () => true),
    recheck = vi.fn(async () => false);
  await act(async () =>
    root.render(
      <TodoPanel
        state={processed ? { ...state, planner: { status: "confirmed", rows: [{ ...note, markedComplete: true }] } } : state}
        refresh={() => {}}
        deleteActions={{ remove, recheck }}
      />,
    ),
  );
  if (processed) await click(container.querySelectorAll('[role="tab"]')[1]!);
  await click(trigger(note.title));
  if (processed) {
    await click(container.querySelector('[aria-label="전체화면"]')!);
    expect(container.querySelector('[role="dialog"]')?.hasAttribute("data-fullscreen")).toBe(true);
  }
  const footer = () => container.querySelector(".task-detail-footer")!;
  const openDelete = () => container.querySelector('.task-detail-heading [aria-label="개인 할 일 삭제"]')!;
  expect(footer()).toBeNull();
  await click(openDelete());
  expect(footer().closest(".task-detail-scroll")).toBeNull();
  expect(container.querySelector('[role="dialog"]')?.textContent).toContain(
    "이 할 일을 삭제함으로 옮길까요?",
  );
  expect([...footer().querySelectorAll("button")].map(button => button.textContent)).toEqual(["취소", "삭제"]);
  await click(footer().querySelector(".task-cancel")!);
  expect(remove).not.toHaveBeenCalled();
  expect(footer()).toBeNull();
  await click(openDelete());
  await click(footer().querySelector(".planner-submit-danger")!);
  expect(remove).toHaveBeenCalledExactlyOnceWith("1");
  expect(container.querySelector('[role="dialog"]')).toBeNull();
});
it("retains a personal note draft on close, discards it on cancel, and applies only a saved edit", async () => {
  const original: EditableNote = {
    id: "1",
    userId: "42",
    title: note.title,
    details: "Memo",
    courseId: null,
    due: { kind: "known", at: "2026-11-15T14:59:31Z" },
    workflowState: "active",
    courseLocked: false,
  };
  let latest: PanelState = { ...state, plannerAccount: "fixture" };
  const save = vi.fn<EditActions["save"]>(async (_base, patch) => {
    const changed = { ...original, title: patch.title! };
    latest = {
      ...latest,
      planner: {
        status: "confirmed",
        rows: [{ ...note, title: changed.title }],
      },
    };
    render();
    return { status: "saved", note: changed };
  });
  const read = vi.fn<EditActions["read"]>(async () => original);
  const clearFeedback = vi.fn(() => {
    latest = { ...latest, edits: {} };
    render();
  });
  const actions: EditActions = {
    read,
    save,
    recheck: vi.fn(),
    clearFeedback,
    saveMemoTask: vi.fn(),
  };
  const render = () =>
    root.render(
      <TodoPanel state={latest} refresh={() => {}} editActions={actions} />,
    );
  await act(async () => render());
  await click(trigger(note.title));
  await click(container.querySelector('[aria-label="전체화면"]')!);
  await click(container.querySelector('[aria-label="개인 할 일 수정"]')!);
  const fullscreenToggle = container.querySelector('[aria-label="전체화면 해제"]')!;
  expect(fullscreenToggle).not.toBeNull();
  expect(document.documentElement.style.overflowY).toBe("hidden");
  const titleInput = () => container.querySelector<HTMLInputElement>("form input")!;
  const changeTitle = (value: string) => act(async () => {
    const input = titleInput();
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect(titleInput().value).toBe(note.title);
  expect(
    container.querySelector(".task-detail-footer .planner-submit"),
  ).not.toBeNull();
  expect(
    container.querySelector(".planner-submit")?.closest(".task-detail-scroll"),
  ).toBeNull();
  expect(container.querySelector("form")?.textContent).not.toContain(
    "최신 내용 다시 불러오기",
  );
  expect(
    (container.querySelector(".planner-submit") as HTMLButtonElement).disabled,
  ).toBe(true);
  const unchangedHint = container.querySelector('[role="tooltip"]')!;
  expect(unchangedHint.textContent?.trim()).toBe("변경 사항이 없습니다.");
  expect(container.querySelector(".planner-save-action")?.getAttribute("aria-describedby")).toBe(unchangedHint.id);
  const memoInput = () => container.querySelector<HTMLTextAreaElement>("form textarea")!;
  await act(async () => {
    const input = memoInput();
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(input, "Unsaved memo draft");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await click(fullscreenToggle);
  expect(memoInput().value).toBe("Unsaved memo draft");
  expect(read).toHaveBeenCalledOnce();
  expect(container.querySelector(".planner-save-hint")).toBeNull();
  const failureMessage = "메모를 저장하지 못했습니다. 다시 시도하거나 ‘개인 파일 (.md)’로 바꿔 저장해 보세요.";
  save.mockImplementationOnce(async () => {
    latest = { ...latest, edits: { "1": { saving: false, uncertain: false, message: failureMessage } } };
    render();
    return { status: "failed" };
  });
  await click(container.querySelector(".planner-submit")!);
  expect(save).toHaveBeenCalledExactlyOnceWith(original, { details: "Unsaved memo draft" });
  expect(memoInput().value).toBe("Unsaved memo draft");
  expect(container.querySelector("form")?.textContent).toContain(failureMessage);
  await changeTitle("Discard this draft");
  await click(container.querySelector('[aria-label="상세 닫기"]')!);
  let finishRead!: (note: EditableNote) => void;
  read.mockImplementationOnce(() => new Promise((resolve) => { finishRead = resolve; }));
  await click(trigger(note.title));
  expect(container.querySelector('[role="dialog"] h3')?.textContent).toBe("개인 할 일 수정");
  expect(titleInput().value).toBe("Discard this draft");
  expect(memoInput().value).toBe("Unsaved memo draft");
  const submit = container.querySelector<HTMLButtonElement>(".planner-submit")!;
  expect(submit.disabled).toBe(true);
  expect(container.querySelector(".planner-save-hint")).toBeNull();
  expect(container.textContent).not.toContain("편집 중인 메모를 저장한 뒤 체크할 수 있습니다.");
  await act(async () => finishRead(original));
  expect(submit.disabled).toBe(false);
  const cancel = container.querySelector<HTMLButtonElement>(".task-detail-footer .task-cancel")!;
  expect(cancel.textContent).toBe("취소");
  expect(cancel.type).toBe("button");
  await click(container.querySelector('[aria-label="전체화면"]')!);
  await click(cancel);
  expect(container.querySelector('[aria-label="전체화면 해제"]')).not.toBeNull();
  expect(document.documentElement.style.overflowY).toBe("hidden");
  expect(save).toHaveBeenCalledOnce();
  expect(clearFeedback).toHaveBeenCalledExactlyOnceWith("1");
  expect(container.querySelector("form")).toBeNull();
  expect(container.querySelector('[role="dialog"] h3')?.textContent).toBe(note.title);
  expect(container.querySelector('[role="dialog"]')?.textContent).not.toContain(failureMessage);
  await click(container.querySelector('[aria-label="상세 닫기"]')!);
  await click(trigger(note.title));
  expect(container.querySelector("form")).toBeNull();
  await click(container.querySelector('[aria-label="개인 할 일 수정"]')!);
  expect(titleInput().value).toBe(note.title);
  expect(memoInput().value).toBe(original.details);
  expect(container.querySelector("form")?.textContent).not.toContain(failureMessage);
  await changeTitle("Edited");
  await click(container.querySelector('[aria-label="전체화면"]')!);
  await click(container.querySelector(".planner-submit")!);
  expect(container.querySelector('[aria-label="전체화면 해제"]')).not.toBeNull();
  expect(save).toHaveBeenCalledTimes(2);
  expect(save).toHaveBeenLastCalledWith(original, { title: "Edited" });
  expect(container.querySelector("form")).toBeNull();
  expect(container.querySelector('[role="dialog"]')?.textContent).toContain(
    "Edited",
  );
  expect(
    container.querySelector('[aria-label="개인 할 일 수정"]'),
  ).not.toBeNull();
  await click(container.querySelector('[aria-label="상세 닫기"]')!);
  await click(trigger("Edited"));
  expect(container.querySelector("form")).toBeNull();
});
it("opens the recovered creation memo in the existing note editor and discards it on cancel", async () => {
  const recovery = "**Original input**\n";
  const original: EditableNote = {
    id: "1", userId: "42", title: note.title, courseId: null, details: "Server contents",
    due: { kind: "none" }, workflowState: "active", courseLocked: false,
  };
  const creation = { ready: true, saving: false, unresolved: [], reviewed: false, message: "" };
  const read = vi.fn<EditActions["read"]>(async () => original);
  const save = vi.fn<EditActions["save"]>();
  const clearMemoRecovery = vi.fn(async () => render({}));
  const render = (memoRecovery: Record<string, string>) => root.render(
    <TodoPanel
      state={{ ...state, plannerAccount: "fixture", creation: { ...creation, memoRecovery } }}
      refresh={() => {}}
      createActions={{ submit: vi.fn(), recheck: vi.fn(), clearMemoRecovery }}
      editActions={{ read, save, recheck: vi.fn(), clearFeedback: vi.fn() }}
    />,
  );
  await act(async () => render({ "1": recovery }));
  await click(trigger(note.title));
  expect(container.querySelector<HTMLTextAreaElement>("form textarea")?.value).toBe(recovery);
  await click(container.querySelector(".task-detail-footer .task-cancel")!);
  expect(clearMemoRecovery).toHaveBeenCalledExactlyOnceWith("1");
  expect(save).not.toHaveBeenCalled();
  expect(container.querySelector("form")).toBeNull();
});

it("opens the creation form, preserves its draft across dismissal, and submits Korea time once", async () => {
  const submit = vi.fn(async () => true),
    recheck = vi.fn();
  const latest = {
    ...state,
    plannerAccount: "fixture",
    availableCourses: [{ id: "1", name: "Fixture course" }],
    creation: {
      ready: true,
      saving: false,
      unresolved: [],
      reviewed: false,
      message: "",
    },
  };
  await act(async () =>
    root.render(
      <TodoPanel
        state={latest}
        refresh={() => {}}
        createActions={{ submit, recheck }}
      />,
    ),
  );
  await click(container.querySelector('[aria-label="개인 할 일 추가"]')!);
  const input = container.querySelector("form input") as HTMLInputElement;
  expect(document.activeElement).toBe(input);
  const set = (element: HTMLInputElement, value: string) => {
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )!.set!.call(element, value);
    element.dispatchEvent(new Event("input", { bubbles: true }));
  };
  await act(async () => set(input, "Fixture created note"));
  const fullscreenToggle = container.querySelector('[aria-label="전체화면"]')!;
  await click(fullscreenToggle);
  expect(fullscreenToggle.getAttribute("aria-label")).toBe("전체화면 해제");
  await act(async () =>
    fullscreenToggle.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })),
  );
  expect(fullscreenToggle.getAttribute("aria-label")).toBe("전체화면");
  expect(container.querySelector("form input")).toBe(input);
  expect(input.value).toBe("Fixture created note");
  await click(container.querySelector('[aria-label="상세 닫기"]')!);
  await click(container.querySelector('[aria-label="개인 할 일 추가"]')!);
  expect(
    (container.querySelector("form input") as HTMLInputElement).value,
  ).toBe("Fixture created note");
  await act(async () =>
    set(
      container.querySelector('[type="datetime-local"]')!,
      "2026-11-15T23:59",
    ),
  );
  const submitButton = container.querySelector<HTMLButtonElement>(
    '.task-detail-footer button[type="submit"]',
  )!;
  expect(submitButton.form).toBe(container.querySelector("form"));
  expect(submitButton.closest(".task-detail-scroll")).toBeNull();
  expect(container.querySelectorAll(".planner-submit")).toHaveLength(1);
  expect(
    container.querySelector('.task-detail-heading button[type="submit"]'),
  ).toBeNull();
  await click(container.querySelector('[aria-label="전체화면"]')!);
  expect(document.documentElement.style.overflowY).toBe("hidden");
  await act(async () => {
    submitButton.click();
    submitButton.click();
  });
  expect(submit).toHaveBeenCalledExactlyOnceWith(
    {
      title: "Fixture created note",
      details: "",
      courseId: null,
      todoDate: "2026-11-15T14:59:00.000Z",
    },
    false,
  );
  expect(container.querySelector("form")).toBeNull();
  expect(document.documentElement.style.overflowY).toBe("");
});

it("opens an untagged personal memo through the Markdown renderer without another API request", async () => {
  const loadDetail = vi.fn();
  await act(async () =>
    root.render(
      <TodoPanel state={state} refresh={() => {}} loadDetail={loadDetail} />,
    ),
  );
  await click(trigger(note.title));
  const dialog = container.querySelector('[role="dialog"]')!;
  expect(dialog).not.toBeNull();
  expect(dialog.closest(".task-list")).toBeNull();
  expect((dialog as HTMLElement).style.position).toBe("fixed");
  expect(dialog.querySelector(".task-detail-body .wmde-markdown")?.textContent).toBe("Second line");
  expect(dialog.querySelector("script")).toBeNull();
  expect(dialog.textContent).toContain("예정 일시");
  expect(loadDetail).not.toHaveBeenCalled();
  expect(trigger(note.title).getAttribute("aria-expanded")).toBe("true");
  await click(dialog.querySelector('[aria-label="상세 닫기"]')!);
  expect(container.querySelector('[role="dialog"]')).toBeNull();
});

it("keeps checklist saving and recovery feedback in the memo footer", async () => {
  const details = "- [ ] Checklist item";
  const savedDetails = "- [x] Checklist item";
  const saveResult = Promise.withResolvers<EditResult>();
  const uncertainResult = Promise.withResolvers<EditResult>();
  const savedNote: EditableNote = {
    id: "1", userId: "42", title: note.title, details: savedDetails,
    due: note.due, courseId: null, workflowState: "active", courseLocked: false,
  };
  const saveMemoTask = vi.fn<NonNullable<EditActions["saveMemoTask"]>>()
    .mockReturnValueOnce(saveResult.promise)
    .mockResolvedValueOnce({ status: "failed" })
    .mockReturnValueOnce(uncertainResult.promise);
  const recheck = vi.fn<EditActions["recheck"]>().mockResolvedValue({ status: "saved", note: savedNote });
  const actions: EditActions = { read: vi.fn(), save: vi.fn(), clearFeedback: vi.fn(), saveMemoTask, recheck };
  const render = (body: string, edits: NonNullable<PanelState["edits"]> = {}) => root.render(
    <TodoPanel state={{ ...state, planner: { status: "confirmed", rows: [{ ...note, details: body }] }, edits }}
      refresh={() => {}} editActions={actions} />,
  );
  await act(async () => render(details));
  await click(trigger(note.title));

  const memo = container.querySelector(".task-detail-memo")!;
  const body = memo.querySelector(".task-detail-body")!;
  const footer = memo.querySelector(".task-detail-memo-footer")!;
  const status = footer.querySelector('[role="status"]')!;
  const checkbox = () => body.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
  expect(body.nextElementSibling).toBe(footer);
  expect(status.textContent).toBe("");
  await click(checkbox());
  expect(saveMemoTask).toHaveBeenLastCalledWith("1", details, 3, true, undefined);
  expect(checkbox().checked).toBe(true);
  expect(checkbox().disabled).toBe(true);
  expect(status.textContent).toBe("체크리스트 저장 중");

  await act(async () => {
    render(savedDetails);
    saveResult.resolve({ status: "saved", note: savedNote });
  });
  expect(status.textContent).toBe("");
  expect(checkbox().disabled).toBe(false);
  await click(checkbox());
  expect(saveMemoTask).toHaveBeenLastCalledWith("1", savedDetails, 3, false, undefined);
  expect(checkbox().checked).toBe(true);
  expect(status.textContent).toContain("체크를 저장하지 못했습니다");

  await click(checkbox());
  await act(async () => {
    render(savedDetails, { "1": { saving: false, uncertain: true, message: "수정 결과 확인 필요", source: "checklist" } });
    uncertainResult.resolve({ status: "uncertain" });
  });
  expect(status.textContent).toBe("수정 결과 확인 필요");
  expect(checkbox().disabled).toBe(true);
  const button = footer.querySelector("button")!;
  expect(button.textContent).toBe("저장 결과 다시 확인");
  await click(button);
  expect(recheck).toHaveBeenCalledExactlyOnceWith("1");
  await act(async () => render(savedDetails));
  expect(memo.lastElementChild).toBe(footer);
  expect(status.textContent).toBe("");
  expect(footer.querySelector("button")).toBeNull();
  expect(checkbox().disabled).toBe(false);
});

it("keeps assignment loading, failure, retry and structured content distinct, with original links inside", async () => {
  let finish!: (detail: TaskDetail) => void;
  const loadDetail = vi
    .fn<DetailLoader>()
    .mockRejectedValueOnce(new LmsRequestError("REQUEST_FAILED", 403))
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
  await act(async () =>
    root.render(
      <TodoPanel state={state} refresh={() => {}} loadDetail={loadDetail} />,
    ),
  );
  await click(trigger(assignment.title));
  expect(container.querySelector('[role="dialog"]')?.textContent).toContain(
    "이 과제에 접근할 수 없습니다.",
  );
  await click(
    container.querySelector('[aria-label="세부 정보 다시 불러오기"]')!,
  );
  expect(container.querySelector('[role="dialog"]')?.textContent).toContain(
    "불러오는 중",
  );
  await act(async () =>
    finish({
      title: "Fresh fixture title",
      due: { kind: "none" },
      body: {
        kind: "html",
        value:
          '<table><tr><td>Cell</td></tr></table><a href="/files/3?wrap=1">Attachment</a><img src="/files/4/preview">',
      },
    }),
  );
  const dialog = container.querySelector('[role="dialog"]')!;
  expect(dialog.querySelector("td")?.textContent).toBe("Cell");
  expect(dialog.querySelector("h3 a")?.getAttribute("href")).toBe(
    assignment.href,
  );
  expect([...dialog.querySelectorAll("a")].map((link) => link.href)).toContain(
    "https://canvas.ssu.ac.kr/files/3?wrap=1",
  );
  expect(
    [...dialog.querySelectorAll("a")].every(
      (link) => link.target === "_blank" && link.rel === "noopener noreferrer",
    ),
  ).toBe(true);
  expect(loadDetail).toHaveBeenCalledTimes(2);
});
it("expands the same detail, restores its popover, and returns focus on close", async () => {
  await act(async () => root.unmount());
  const host = document.createElement("div");
  document.body.append(host);
  const shadow = host.attachShadow({ mode: "open" });
  shadow.append(container);
  root = createRoot(container);

  const loadDetail = vi.fn<DetailLoader>().mockResolvedValue({
    title: assignment.title,
    due: assignment.due,
    body: { kind: "text", value: "Loaded detail" },
  });
  await act(async () =>
    root.render(<TodoPanel state={state} refresh={() => {}} loadDetail={loadDetail} />),
  );
  const opener = trigger(assignment.title);
  await click(opener);
  const dialog = container.querySelector<HTMLElement>('[role="dialog"]')!;
  await vi.waitFor(() => expect(dialog.style.left).toBe("40px"));
  const toggle = dialog.querySelector('[aria-label="전체화면"]')!;

  await click(toggle);
  expect(dialog.hasAttribute("data-fullscreen")).toBe(true);
  expect(document.documentElement.style.overflowY).toBe("hidden");
  expect(dialog.getAttribute("aria-modal")).toBe("true");
  expect(toggle.getAttribute("aria-label")).toBe("전체화면 해제");
  expect(shadow.activeElement).toBe(toggle);
  expect(dialog.textContent).toContain("Loaded detail");

  await click(toggle);
  expect(dialog.hasAttribute("data-fullscreen")).toBe(false);
  expect(document.documentElement.style.overflowY).toBe("");
  expect(dialog.style.left).toBe("40px");
  await click(toggle);
  await act(async () =>
    toggle.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true, composed: true }),
    ),
  );
  expect(container.querySelector('[role="dialog"]')).toBe(dialog);
  expect(toggle.getAttribute("aria-label")).toBe("전체화면");
  expect(loadDetail).toHaveBeenCalledOnce();

  await click(toggle);
  await click(dialog.querySelector('[aria-label="상세 닫기"]')!);
  expect(container.querySelector('[role="dialog"]')).toBeNull();
  await vi.waitFor(() => expect(shadow.activeElement).toBe(opener));
  await click(opener);
  expect(container.querySelector('[aria-label="전체화면"]')).not.toBeNull();
});

it("cancels requests on item changes and ignores a late result, then closes on source removal", async () => {
  const second = {
    ...assignment,
    key: "assignment:1:3",
    title: "Other fixture",
    href: "https://canvas.ssu.ac.kr/courses/1/assignments/3",
  };
  const calls: { signal: AbortSignal; finish: (detail: TaskDetail) => void }[] =
    [];
  const loadDetail: DetailLoader = (_row, signal) =>
    new Promise((resolve) => calls.push({ signal, finish: resolve }));
  const latest = {
    ...state,
    assignments: { status: "confirmed" as const, rows: [assignment, second] },
  };
  await act(async () =>
    root.render(
      <TodoPanel state={latest} refresh={() => {}} loadDetail={loadDetail} />,
    ),
  );
  await click(trigger(assignment.title));
  await click(trigger(second.title));
  expect(calls[0]!.signal.aborted).toBe(true);
  await act(async () =>
    calls[0]!.finish({
      title: "Late result",
      due: { kind: "none" },
      body: { kind: "text", value: "OLD BODY" },
    }),
  );
  expect(container.querySelector('[role="dialog"]')?.textContent).not.toContain(
    "OLD BODY",
  );
  await act(async () =>
    calls[1]!.finish({
      title: second.title,
      due: { kind: "none" },
      body: { kind: "text", value: "New body" },
    }),
  );
  expect(container.querySelector('[role="dialog"]')?.textContent).toContain(
    "New body",
  );
  await act(async () =>
    root.render(
      <TodoPanel
        state={{ ...latest, assignments: emptySection("confirmed") }}
        refresh={() => {}}
        loadDetail={loadDetail}
      />,
    ),
  );
  expect(container.querySelector('[role="dialog"]')).toBeNull();
  expect(calls[1]!.signal.aborted).toBe(true);
});
it("does not open from a checkbox, and closes with Escape or an outside press", async () => {
  const change = vi.fn();
  await act(async () =>
    root.render(<TodoPanel state={state} refresh={() => {}} change={change} />),
  );
  await click(container.querySelector("input")!);
  expect(change).toHaveBeenCalledOnce();
  expect(container.querySelector('[role="dialog"]')).toBeNull();
  await click(trigger(note.title));
  await act(async () =>
    container
      .querySelector('[aria-label="상세 닫기"]')!
      .dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
      ),
  );
  expect(container.querySelector('[role="dialog"]')).toBeNull();
  await click(trigger(note.title));
  await act(async () =>
    document.body.dispatchEvent(
      new PointerEvent("pointerdown", { bubbles: true, composed: true }),
    ),
  );
  expect(container.querySelector('[role="dialog"]')).toBeNull();
});
it("preserves focus handling and live memo updates inside a ShadowRoot", async () => {
  await act(async () => root.unmount());
  const host = document.createElement("div");
  document.body.append(host);
  const shadow = host.attachShadow({ mode: "open" });
  shadow.append(container);
  root = createRoot(container);
  await act(async () =>
    root.render(<TodoPanel state={state} refresh={() => {}} />),
  );
  const focus = vi.spyOn(HTMLElement.prototype, "focus");
  const opener = trigger(note.title);
  await click(opener);
  await vi.waitFor(() =>
    expect(shadow.activeElement).toBe(
      container.querySelector('[aria-label="상세 닫기"]'),
    ),
  );
  expect(
    focus.mock.calls.some(
      (args, index) =>
        focus.mock.contexts[index] === shadow.activeElement &&
        args[0]?.preventScroll,
    ),
  ).toBe(true);
  await act(async () =>
    root.render(
      <TodoPanel
        state={{
          ...state,
          planner: {
            status: "confirmed",
            rows: [{ ...note, details: "Updated memo" }],
          },
        }}
        refresh={() => {}}
      />,
    ),
  );
  expect(container.querySelector('[role="dialog"]')?.textContent).toContain(
    "Updated memo",
  );
  await click(container.querySelector('[aria-label="상세 닫기"]')!);
  await vi.waitFor(() => expect(shadow.activeElement).toBe(opener));
});

it("points at the original click while keeping the dialog aligned to the panel, with a keyboard midpoint fallback", async () => {
  await act(async () =>
    root.render(<TodoPanel state={state} refresh={() => {}} />),
  );
  const open = async (clientX: number, detail = 1) => {
    await act(async () => {
      const opener = trigger(note.title);
      opener.focus();
      opener.dispatchEvent(
        new MouseEvent("click", {
          clientX,
          detail,
          bubbles: true,
          composed: true,
        }),
      );
    });
    await vi.waitFor(() =>
      expect(
        container.querySelector<SVGElement>(".task-detail > svg")?.style.left,
      ).toMatch(/px$/),
    );
    const dialog = container.querySelector<HTMLElement>(".task-detail")!;
    return {
      arrow: parseFloat(dialog.querySelector<SVGElement>("svg")!.style.left),
      left: dialog.style.left,
      placement: dialog.dataset.placement,
    };
  };
  const left = await open(120);
  expect(left.placement).toBe("bottom");
  await act(async () =>
    trigger(note.title).dispatchEvent(
      new MouseEvent("mousemove", { clientX: 270, bubbles: true }),
    ),
  );
  expect(
    parseFloat(
      container.querySelector<SVGElement>(".task-detail > svg")!.style.left,
    ),
  ).toBe(left.arrow);
  await click(container.querySelector('[aria-label="상세 닫기"]')!);
  const right = await open(280);
  expect(right.arrow - left.arrow).toBeCloseTo(160);
  expect(right.left).toBe(left.left);
  await click(container.querySelector('[aria-label="상세 닫기"]')!);
  const keyboard = await open(0, 0);
  expect(keyboard.arrow - left.arrow).toBeCloseTo(80);
});

it("stays below a lower row, limits height and keeps the click arrow inside the panel edge", async () => {
  referenceX = 0;
  referenceY = 650;
  await act(async () =>
    root.render(<TodoPanel state={state} refresh={() => {}} />),
  );
  await act(async () =>
    trigger(note.title).dispatchEvent(
      new MouseEvent("click", { clientX: 0, detail: 1, bubbles: true }),
    ),
  );
  await vi.waitFor(() =>
    expect(
      container.querySelector<HTMLElement>(".task-detail")?.style.top,
    ).toBe("690px"),
  );
  const dialog = container.querySelector<HTMLElement>(".task-detail")!;
  expect(dialog.dataset.placement).toBe("bottom");
  expect(parseFloat(dialog.style.maxHeight)).toBeGreaterThan(0);
  expect(parseFloat(dialog.style.maxHeight)).toBeLessThanOrEqual(202);
  const arrow = container.querySelector<SVGElement>(".task-detail > svg")!;
  expect(parseFloat(arrow.style.left)).toBeCloseTo(13);
});

it("follows the content area width and left padding boundary while open, then releases its observer", async () => {
  await act(async () =>
    root.render(<TodoPanel state={state} refresh={() => {}} />),
  );
  await click(trigger(note.title));
  const dialog = container.querySelector<HTMLElement>(".task-detail")!;
  await vi.waitFor(() => expect(dialog.style.width).toBe("800px"));
  expect(dialog.style.left).toBe("40px");
  expect(dialog.querySelector(".task-detail-scroll")).not.toBeNull();
  contentX = 56.25;
  contentWidth = 624.5;
  await act(async () => resizeContent());
  await vi.waitFor(() => expect(dialog.style.width).toBe("624.5px"));
  expect(dialog.style.left).toBe("56.25px");
  expect(dialog.dataset.placement).toBe("bottom");
  const disconnect = disconnectContent;
  const stoppedBeforeClose = disconnect.mock.calls.length;
  await click(dialog.querySelector('[aria-label="상세 닫기"]')!);
  expect(disconnect).toHaveBeenCalledTimes(stoppedBeforeClose + 1);
});

it("shows trash without completion or edit actions", async () => {
  const remove = vi.fn(),
    change = vi.fn();
  const expiresAt = new Date(Date.now() + 3 * 86400000).toISOString();
  const latest: PanelState = {
    ...state,
    trash: {
      status: "confirmed",
      pending: 0,
      items: [
        {
          id: "9",
          entityId: "planner:9",
          userId: "42",
          title: "Archived fixture",
          details: "Archived memo",
          courseId: null,
          markedComplete: true,
          due: { kind: "none" },
          deletedAt: new Date().toISOString(),
          expiresAt,
        },
      ],
    },
  };
  await act(async () =>
    root.render(
      <TodoPanel
        state={latest}
        refresh={() => {}}
        change={change}
        deleteActions={{ remove, recheck: vi.fn() }}
      />,
    ),
  );
  const tabs = container.querySelectorAll('[role="tab"]');
  await click(tabs[2]!);
  expect(container.querySelector('[role="tabpanel"] input')).toBeNull();
  expect(container.querySelector("th:last-child")?.textContent).toBe(
    "삭제까지 남은 기간",
  );
  expect(container.querySelector('[role="tabpanel"]')?.textContent).toContain(
    "3일 남음",
  );
  await click(trigger("Archived fixture"));
  expect(container.querySelector('[role="dialog"]')?.textContent).toContain(
    "Archived memo",
  );
  expect(container.querySelector('[aria-label="개인 할 일 수정"]')).toBeNull();
  expect(container.querySelector('[aria-label="개인 할 일 삭제"]')).toBeNull();
  expect(remove).not.toHaveBeenCalled();
});

it("restores a dated archived note from its footer without enabling check/edit/delete", async () => {
  const restore = vi.fn(), actions = {restore,recheck:vi.fn(),connect:vi.fn(),retry:vi.fn()};
  const latest:PanelState = {...state,trash:{status:"confirmed",pending:0,items:[{id:"9",entityId:"planner:9",userId:"42",title:"Restore fixture",details:"Memo",courseId:null,markedComplete:false,due:{kind:"known",at:"2026-11-20T00:00:31Z"},deletedAt:new Date().toISOString(),expiresAt:new Date(Date.now()+86400000).toISOString()}]}};
  await act(async()=>root.render(<TodoPanel state={latest} refresh={()=>{}} restoreActions={actions}/>));
  await click(container.querySelectorAll('[role="tab"]')[2]!);
  await click(trigger("Restore fixture"));
  const button = container.querySelector<HTMLButtonElement>('.task-detail-footer button')!;
  expect(button.textContent).toBe("복원");expect(button.disabled).toBe(false);
  await click(button);expect(restore).toHaveBeenCalledWith("planner:9");
  expect(container.querySelector('[role="tabpanel"] input')).toBeNull();

  const waiting: PanelState = {
    ...latest,
    restorations: {
      "planner:9": { saving: false, uncertain: true, message: "복원 결과 확인 필요 · 다시 확인해 주세요." },
    },
  };
  await act(async () => root.render(<TodoPanel state={waiting} refresh={() => {}} restoreActions={actions} />));
  const notice = container.querySelector('.notice[role="status"]')!;
  expect(notice.textContent).toContain("복원 결과 확인 필요");
  const recheck = notice.querySelector("button")!;
  expect(recheck.textContent).toBe("복원 결과 다시 확인");
  await click(recheck);
  expect(actions.recheck).toHaveBeenCalledExactlyOnceWith("planner:9");
});

it("reads a scoped archive on demand and requires explicit confirmation for permanent deletion", async () => {
  const archiveMutationId = "00000000-0000-4000-8000-000000000001";
  const item = {
    id: "9", entityId: "planner:9", userId: "42", title: "Scoped archive", details: null,
    courseId: null, markedComplete: false, due: { kind: "none" as const }, archiveMutationId, archiveVersion: 3 as const,
    deletedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 86400000).toISOString(),
  };
  const latest: PanelState = { ...state, trash: { status: "confirmed", pending: 0, items: [item] } };
  const loadDetail = vi.fn(async () => ({ title: item.title, due: item.due, body: { kind: "text" as const, value: "**Archived body**" } }));
  const purgeArchive = vi.fn(async () => "done" as const);
  await act(async () => root.render(<TodoPanel state={latest} refresh={() => {}} loadDetail={loadDetail} purgeArchive={purgeArchive} />));
  await click(container.querySelectorAll('[role="tab"]')[2]!);
  expect(loadDetail).not.toHaveBeenCalled();
  await click(trigger(item.title));
  expect(loadDetail).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ key: "archive:planner:9", archiveMutationId, archiveVersion: 3 }),
    expect.any(AbortSignal),
  );
  expect(container.querySelector('[role="dialog"] strong')?.textContent).toBe("Archived body");
  const purgeButton = () => [...container.querySelectorAll("button")].find(button => button.textContent === "영구 삭제")!;
  expect(purgeButton().matches(".task-detail-footer .planner-submit-danger-outline")).toBe(true);
  await click(purgeButton());
  expect(container.querySelector('[role="dialog"]')?.textContent).toContain("복원할 수 없게 됩니다");
  expect(purgeButton().matches(".task-detail-footer .planner-submit-danger")).toBe(true);
  expect(purgeArchive).not.toHaveBeenCalled();
  await click(container.querySelector(".task-cancel")!);
  expect(purgeArchive).not.toHaveBeenCalled();
  await click(purgeButton());
  await click(purgeButton());
  expect(purgeArchive).toHaveBeenCalledExactlyOnceWith("planner:9", archiveMutationId);
  expect(container.querySelector('[role="dialog"]')).toBeNull();
});

it.each([
  { archived: false, bytes: 12091, quota: { quota_used: 33075, quota: 500 * 1024 ** 2 }, summary: "32.3 KB / 500 MB" },
  { archived: true, bytes: 256, quota: { quota_used: 512, quota: 1024 }, summary: "512 B / 1 KB" },
  { archived: false, bytes: 256, quota: { quota_used: 256, quota: 1024 }, summary: "256 B / 1 KB" },
  { archived: false, bytes: 12075, quota: { quota_used: 0, quota: 500 * 1024 ** 2 }, summary: "0 B / 500 MB" },
  { archived: false, bytes: 256, quota: { quota_used: 128, quota: 1024 }, summary: "128 B / 1 KB" },
  { archived: false, bytes: 256, quota: null, summary: "용량 확인 불가" },
  { archived: false, bytes: 256, quota: { quota_used: 0, quota: 0 }, summary: "용량 확인 불가" },
  { archived: false, bytes: 256, quota: { quota_used: 1025, quota: 1024 }, summary: "1 KB / 1 KB" },
])("keeps file usage separate from footer actions ($archived, $bytes bytes, quota $quota)", async ({ archived, bytes, quota, summary }) => {
  const fileHref = "https://canvas.ssu.ac.kr/files/23/download";
  const fileNote = { ...note, details: `메모 파일: ${fileHref}#ssu-lms-helper-memo=5543deab-b940-4208-82b5-428bf33c1000` };
  const due = { kind: "known", at: "2026-11-20T00:00:00Z" } as const;
  const latest: PanelState = {
    ...state,
    planner: { status: "confirmed", rows: [fileNote] },
    trash: { status: "confirmed", pending: 0, items: [{
      id: "1", entityId: "planner:1", userId: "42", title: note.title, details: null,
      courseId: null, markedComplete: false, due,
      archiveMutationId: "00000000-0000-4000-8000-000000000001", archiveVersion: 3,
      deletedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 86400000).toISOString(),
    }] },
  };
  const loadDetail: DetailLoader = async () => ({
    title: note.title, due, body: { kind: "text", value: "# File Markdown" },
    memoFileUsage: { bytes, quota },
  });
  const purgeArchive = vi.fn(async () => "done" as const);
  const restore = vi.fn();
  const restoreActions = { restore, recheck: vi.fn(), connect: vi.fn(), retry: vi.fn() };
  const deleteActions = { remove: vi.fn(), recheck: vi.fn() };
  await act(async () => root.render(
    <TodoPanel state={latest} refresh={() => {}} loadDetail={loadDetail}
      {...(archived ? { restoreActions, purgeArchive } : { deleteActions })} />,
  ));
  if (archived) await click(container.querySelectorAll('[role="tab"]')[2]!);
  await click(trigger(note.title));
  const description = container.querySelector(".task-detail-description")!;
  expect(description.children).toHaveLength(2);
  expect(description.firstElementChild?.textContent).toBe("세부 정보");
  const cell = description.lastElementChild!;
  expect(cell.textContent).not.toContain("내 파일 열기");
  expect(cell.querySelector(".task-detail-body h1")?.textContent).toBe("File Markdown");
  const usageBar = container.querySelector(".storage-usage-bar")!;
  expect(usageBar.closest(".task-detail-scroll")).toBeNull();
  const manage = usageBar.querySelector("a")!;
  expect(manage.getAttribute("aria-label")).toBe("내 파일 열기");
  expect(manage.textContent?.trim()).toBe("");
  expect(manage.querySelector("svg")?.getAttribute("width")).toBe("14");
  expect(manage.href).toBe("https://canvas.ssu.ac.kr/files");
  expect(manage.target).toBe("_blank");
  expect(manage.nextElementSibling?.matches(".storage-usage-quota")).toBe(true);
  expect(manage.nextElementSibling?.textContent).toBe(summary);
  const meter = usageBar.querySelector<HTMLElement>(".storage-usage-meter")!;
  expect(meter.tabIndex).toBe(0);
  if (quota && quota.quota > 0) {
    expect(meter.getAttribute("role")).toBe("meter");
    expect(meter.getAttribute("aria-valuemax")).toBe(String(quota.quota));
    const used = Math.min(quota.quota_used, quota.quota);
    expect(meter.getAttribute("aria-valuenow")).toBe(String(used));
    const segments = [...meter.querySelectorAll("span")];
    const scale = Math.max(quota.quota, quota.quota_used);
    const hasBreakdown = quota.quota_used >= bytes;
    const expected = hasBreakdown
      ? { memo: bytes, other: quota.quota_used - bytes, free: quota.quota - used }
      : { used: quota.quota_used, free: quota.quota - used };
    expect(segments.map(el => [el.className, Number(el.style.flexGrow)])).toEqual(
      Object.entries(expected).filter(([, size]) => size > 0)
        .map(([key, size]) => [`storage-usage-meter-${key}`, size / scale]),
    );
    const valueText = meter.getAttribute("aria-valuetext");
    expect(valueText).toContain("남은 공간");
    if (quota.quota_used === bytes) expect(valueText).toContain("나머지 파일 0 B");
    if (!hasBreakdown) {
      expect(valueText).not.toContain("나머지 파일");
      const key = quota.quota_used === 0 ? "free" : "used";
      const part = meter.querySelector(`.storage-usage-meter-${key}`)!;
      await act(async () => {
        part.dispatchEvent(new MouseEvent("mouseover", { bubbles: true, clientX: 105 }));
        meter.dispatchEvent(new MouseEvent("mouseenter", { clientX: 105 }));
      });
      const card = usageBar.querySelector(".storage-usage-card")!;
      expect(card.querySelector("span")?.textContent).toBe(
        key === "free" ? "남은 공간" : "전체 사용량",
      );
      expect(card.lastElementChild?.textContent).toBe(
        quota.quota_used === 0 ? "현재 할 일 11.8 KB" : "현재 할 일 256 B",
      );
      await act(async () => meter.dispatchEvent(new MouseEvent("mouseleave")));
    }
    if (bytes === 12091) {
      expect(meter.getAttribute("aria-valuetext")).toContain("현재 할 일 11.8 KB (12,091 B)");
      expect(usageBar.querySelector(".storage-usage-tooltip")).toBeNull();
      await act(async () => manage.focus());
      expect(usageBar.querySelector(".storage-usage-tooltip")?.textContent).toBe("내 파일 열기");
      await act(async () => manage.blur());

      const card = () => usageBar.querySelector(".storage-usage-card");
      await act(async () => meter.parentElement!.dispatchEvent(new MouseEvent("mouseenter")));
      expect(card()).toBeNull();
      const other = meter.querySelector(".storage-usage-meter-other")!;
      const free = meter.querySelector(".storage-usage-meter-free")!;
      await act(async () => {
        other.dispatchEvent(new MouseEvent("mouseover", { bubbles: true, clientX: 105 }));
        meter.dispatchEvent(new MouseEvent("mouseenter", { clientX: 105 }));
      });
      expect(card()?.textContent).toContain("나머지 파일20.5 KB");
      expect(card()?.textContent).not.toContain("현재 할 일");
      await act(async () => other.dispatchEvent(new MouseEvent("mouseout", { bubbles: true, relatedTarget: free })));
      expect(card()?.textContent).toContain("남은 공간");
      expect(card()?.textContent).toContain("추가로 저장할 수 있는 용량");
      await act(async () => meter.dispatchEvent(new MouseEvent("mouseleave")));
      expect(card()).toBeNull();
    }
  } else {
    expect(meter.getAttribute("aria-label")).toContain("용량 확인 불가");
    expect(meter.hasAttribute("aria-valuenow")).toBe(false);
    expect(meter.children).toHaveLength(0);
  }
  await act(async () => meter.focus());
  expect(usageBar.querySelectorAll(".storage-usage-tooltip")).toHaveLength(1);
  const card = usageBar.querySelector(".storage-usage-card")!;
  expect(card.textContent).not.toContain(summary);
  const segment = card.querySelector(".storage-usage-segment");
  expect(segment?.querySelector("span")?.textContent).toBe("현재 할 일");
  expect(card.textContent).not.toContain("나머지 파일");
  expect(card.textContent).not.toContain("남은 공간");
  if (bytes === 12091) {
    expect(segment?.querySelector("strong")?.textContent).toBe("11.8 KB");
  }
  if (archived) {
    const footer = container.querySelector(".task-detail-footer")!;
    expect(usageBar.nextElementSibling).toBe(footer);
    await click(footer.querySelector(".planner-submit-danger-outline")!);
    expect(container.querySelector(".storage-usage-bar")).toBeNull();
    await click(footer.querySelector(".task-cancel")!);
    expect(purgeArchive).not.toHaveBeenCalled();
    expect(footer.previousElementSibling?.matches(".storage-usage-bar")).toBe(true);
    const button = footer.querySelector<HTMLButtonElement>(".task-detail-actions .planner-submit")!;
    expect(button.textContent).toBe("복원");
    await click(button);
    expect(restore).toHaveBeenCalledExactlyOnceWith("planner:1");
  } else {
    expect(container.querySelector(".task-detail-footer")).toBeNull();
    expect(container.querySelector('.task-detail-heading [aria-label="개인 할 일 삭제"]')).not.toBeNull();
  }
});
