vi.mock('../src/lms/shared-read', async original => ({...await original(),createAcademicReader:vi.fn(),setAcademicReader:vi.fn()}));
vi.mock('../src/lms/planner-restore', () => ({startPlannerRestore: vi.fn(() => ({restore:vi.fn(), recheck:vi.fn(), connect:vi.fn(), retry:vi.fn()}))}));
vi.mock("../src/lms/trash", () => ({
  startTrash: vi.fn(() => ({ refresh: vi.fn(), setRestoring:vi.fn(),removeRestored:vi.fn(),acceptDeleted:vi.fn() })),
}));
import { createPanel } from "../src/ui/panel";
vi.mock("../src/lms/planner-delete", () => ({
  startPlannerDeletion: vi.fn(() => ({
    remove: vi.fn(async () => false),
    recheck: vi.fn(async () => false),
  })),
}));
vi.mock("../src/lms/planner-edit", async (original) => ({
  ...(await original<typeof import("../src/lms/planner-edit")>()),
  startPlannerEditing: vi.fn(() => ({
    read: vi.fn(),
    save: vi.fn(),
    recheck: vi.fn(),
  })),
}));
vi.mock("../src/lms/planner-create", async (original) => ({
  ...(await original<typeof import("../src/lms/planner-create")>()),
  startPlannerCreation: vi.fn(() => ({
    submit: vi.fn(async () => false),
    recheck: vi.fn(async () => {}),
  })),
}));
const videoRuntime = vi.hoisted(() => ({ sendMessage: vi.fn() }));
vi.mock("wxt/browser", () => ({ browser: { runtime: videoRuntime } }));
vi.mock("../src/personal/session", () => ({
  startPersonalSession: vi.fn(() => ({
    sync: vi.fn(),
    set: vi.fn(),
    setAndWait: vi.fn(async () => ({ status: "saved" })),
  })),
}));
vi.mock("../src/ui/panel", () => ({
  createPanel: vi.fn(async () => ({
    mount: vi.fn(),
    remove: vi.fn(),
    update: vi.fn(),
    connected: () => true,
  })),
}));
// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ContentScriptContext } from "wxt/utils/content-script-context";
import { isDashboard, waitForDashboard } from "../src/dashboard";
import { reportReady } from "../src/messaging/report-ready";
import { getCurrentUser, reportCurrentUser } from "../src/lms/current-user";
import { reportTermScope } from "../src/lms/terms";
import { reportPendingVideos } from "../src/lms/pending-videos";
import { reportPlannerNotes } from "../src/lms/planner";
import { startPlannerSession } from "../src/lms/planner-session";
import { startPersonalSession } from "../src/personal/session";
import type { TaskRow, TaskDetail } from "../src/ui/model";
vi.mock("../src/lms/planner-session", () => ({
  startPlannerSession: vi.fn((user, signal, publish) => {
    void reportPlannerNotes(user, signal, publish).then((allowed) => {
      if (!allowed && !signal.aborted)
        publish({
          status: "failed",
          items: [],
          checkedAt: Date.now(),
          fatal: true,
        });
    });
    return { refresh: vi.fn(), set: vi.fn() };
  }),
}));
import * as coursesApi from "../src/lms/courses";
import * as assignmentsApi from "../src/lms/assignments";
import * as modulesApi from "../src/lms/modules";
import { LmsRequestError } from "../src/lms/client";
import page from "../entrypoints/lms.content";
import { initializeDebugLogging } from "../src/debug-settings";

vi.mock("wxt/utils/define-content-script", () => ({
  defineContentScript: (definition: unknown) => definition,
}));
vi.mock("../src/debug-settings", () => ({
  initializeDebugLogging: vi.fn(async () => {}),
}));
vi.mock("../src/messaging/report-ready", () => ({
  reportReady: vi.fn(async () => {}),
}));
vi.mock("../src/lms/current-user", () => ({
  reportCurrentUser: vi.fn(async () => ({
    id: "42",
    loginId: "fixture-login",
  })),
  getCurrentUser: vi.fn(async () => ({ id: "42", loginId: "fixture-login" })),
}));
vi.mock("../src/lms/terms", () => ({ reportTermScope: vi.fn(async () => {}) }));
vi.mock("../src/lms/pending-videos", () => ({
  reportPendingVideos: vi.fn(async () => true),
}));
vi.mock("../src/lms/planner", () => ({
  reportPlannerNotes: vi.fn(async () => true),
}));

// 대시보드 공통 구조: 헤더는 main의 바깥에 있으며, 학기 선택은 비어 있을 수 있다.
const dashboard =
  '<header class="xndb-header"></header><main class="xn-main-section"><p></p><div class="xn-head-total-student"></div><div></div></main>';
const shell =
  '<iframe id="tool_content" srcdoc="<header class=xndb-header></header><main class=xn-main-section></main>"></iframe>';
let controller: AbortController;

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  videoRuntime.sendMessage.mockReset().mockResolvedValue({ ok: true });
  vi.spyOn(console, "table").mockImplementation(() => {});
  vi.mocked(reportPendingVideos).mockReset().mockResolvedValue(true);
  vi.mocked(reportPlannerNotes).mockReset().mockResolvedValue(true);
  vi.mocked(getCurrentUser)
    .mockReset()
    .mockResolvedValue({ id: "42", loginId: "fixture-login" });
  vi.stubGlobal("location", new URL("https://canvas.ssu.ac.kr/"));
  document.body.innerHTML = "";
  controller = new AbortController();
});

afterEach(() => {
  controller.abort();
  document.body.innerHTML = "";
  vi.restoreAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function startPage() {
  const ctx = {
    signal: controller.signal,
    get isInvalid() {
      return controller.signal.aborted;
    },
    addEventListener(
      target: EventTarget,
      type: string,
      listener: EventListener,
    ) {
      target.addEventListener(type, listener, { signal: controller.signal });
    },
  } as unknown as ContentScriptContext;
  page.main(ctx);
}

it("does not mount or collect after a delayed UI creation is invalidated", async () => {
  const ui = {
    mount: vi.fn(),
    remove: vi.fn(),
    update: vi.fn(),
    connected: () => true,
  };
  let resolve!: (value: typeof ui) => void;
  vi.mocked(createPanel).mockImplementationOnce(
    () =>
      new Promise((done) => {
        resolve = done;
      }),
  );
  document.body.innerHTML = dashboard;
  startPage();
  await vi.advanceTimersByTimeAsync(0);
  controller.abort();
  resolve(ui);
  await vi.advanceTimersByTimeAsync(0);
  expect(ui.mount).not.toHaveBeenCalled();
  expect(reportCurrentUser).not.toHaveBeenCalled();
});

describe("common dashboard DOM", () => {
  it("recognizes a header outside main without requiring a selected term", () => {
    document.body.innerHTML = dashboard;
    expect(isDashboard(document)).toBe(true);
    const ready = vi.fn();
    waitForDashboard(document, ready, controller.signal);
    expect(ready).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each([
    "",
    '<main class="xn-main-section"></main>',
    '<header class="xndb-header"></header>',
    '<div class="xndb-header-selected_term-button"></div>',
  ])("ignores partial markers and outer shells: %s", (html) => {
    document.body.innerHTML = html;
    expect(isDashboard(document)).toBe(false);
  });

  it("accepts DOM just before the deadline and releases resources after the first match", async () => {
    const disconnect = vi.spyOn(MutationObserver.prototype, "disconnect");
    const removeListener = vi.spyOn(controller.signal, "removeEventListener");
    const ready = vi.fn();
    const stop = waitForDashboard(document, ready, controller.signal);
    document.body.innerHTML = '<header class="xndb-header"></header>';
    await vi.advanceTimersByTimeAsync(9_999);
    expect(ready).not.toHaveBeenCalled();
    expect(disconnect).not.toHaveBeenCalled();
    document.body.insertAdjacentHTML(
      "beforeend",
      '<main class="xn-main-section"></main>',
    );
    await vi.advanceTimersByTimeAsync(0);
    expect(ready).toHaveBeenCalledOnce();
    expect(disconnect).toHaveBeenCalled();
    expect(removeListener).toHaveBeenCalledWith("abort", stop);
    document.body.append(document.createElement("div"));
    await vi.advanceTimersByTimeAsync(0);
    expect(ready).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("stops waiting after ten seconds without starting late", async () => {
    const disconnect = vi.spyOn(MutationObserver.prototype, "disconnect");
    const ready = vi.fn();
    waitForDashboard(document, ready, controller.signal);
    await vi.advanceTimersByTimeAsync(9_999);
    expect(disconnect).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(disconnect).toHaveBeenCalled();
    document.body.innerHTML = dashboard;
    await vi.advanceTimersByTimeAsync(0);
    expect(ready).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("detects markers assigned as classes after elements are inserted", async () => {
    document.body.innerHTML = "<header></header><main></main>";
    const ready = vi.fn();
    waitForDashboard(document, ready, controller.signal);
    document.querySelector("header")?.classList.add("xndb-header");
    document.querySelector("main")?.classList.add("xn-main-section");
    await vi.advanceTimersByTimeAsync(0);
    expect(ready).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("cleans up pending observation when the context is invalidated", async () => {
    const disconnect = vi.spyOn(MutationObserver.prototype, "disconnect");
    const ready = vi.fn();
    waitForDashboard(document, ready, controller.signal);
    controller.abort();
    expect(disconnect).toHaveBeenCalled();
    document.body.innerHTML = dashboard;
    await vi.advanceTimersByTimeAsync(0);
    expect(ready).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("does not initialize an already invalid context", () => {
    document.body.innerHTML = dashboard;
    controller.abort();
    const ready = vi.fn();
    waitForDashboard(document, ready, controller.signal);
    expect(ready).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("supports explicit, repeated cleanup", async () => {
    const disconnect = vi.spyOn(MutationObserver.prototype, "disconnect");
    const ready = vi.fn();
    const stop = waitForDashboard(document, ready, controller.signal);
    stop();
    stop();
    expect(disconnect).toHaveBeenCalled();
    document.body.innerHTML = dashboard;
    await vi.advanceTimersByTimeAsync(0);
    expect(ready).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("shared page entrypoint", () => {
  const videoRow: TaskRow = {
    key: 'video:["1","0","0","101",true]',
    courseId: "1",
    termId: "10",
    courseName: "Fixture course",
    title: "Fixture video",
    type: "동영상",
    due: { kind: "none" },
    href: "",
    note: "",
  };
  const videoResult: modulesApi.VideoResult = {
    items: [
      {
        id: "101",
        courseId: "1",
        title: "Fixture video",
        due: { kind: "none" },
        unlock: { kind: "none" },
        published: true,
        accessAllowed: true,
        completed: false,
        completionDeterminable: true,
        attendanceStatus: "none",
        mediaType: "movie",
        moduleItemIds: ["1001"],
      },
    ],
    invalidItems: 0,
    unsupportedItems: 0,
    unknownItems: 0,
  };
  const startVideoPage = async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(coursesApi, "reportCourses").mockResolvedValue([
      {
        id: "1",
        termId: "10",
        name: "Fixture course",
        ended: false,
        usePureCanvas: true,
      },
    ]);
    vi.spyOn(assignmentsApi, "reportAssignments").mockResolvedValue(null);
    document.body.innerHTML =
      '<div id="root" data-module_builder_tool_id="90"></div><header class="xndb-header"><div class="xndb-header-selected_term-wrap"><button class="xndb-header-selected_term-button" value="10"></button></div></header><main class="xn-main-section"></main>';
    startPage();
    await vi.advanceTimersByTimeAsync(0);
    const scope = vi.mocked(reportTermScope).mock.calls.at(-1)![3]!;
    scope({ status: "CONFIRMED", ids: ["10"] });
    await vi.advanceTimersByTimeAsync(0);
    return {
      open: vi.mocked(createPanel).mock.calls.at(-1)![4]!,
      ui: await vi.mocked(createPanel).mock.results.at(-1)!.value,
      scope,
    };
  };
  it("looks up a video only on click, blocks duplicate clicks, and reuses the result", async () => {
    let finish!: (value: modulesApi.VideoResult) => void;
    const read = vi.spyOn(modulesApi, "getVideos").mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const { open, ui } = await startVideoPage();
    expect(read).not.toHaveBeenCalled();
    open(videoRow);
    open(videoRow);
    expect(
      ui.update.mock.calls.at(-1)![0].videoNavigation?.[videoRow.key],
    ).toEqual({ status: "loading" });
    expect(read).toHaveBeenCalledOnce();
    expect(videoRuntime.sendMessage).not.toHaveBeenCalled();
    finish(videoResult);
    await vi.advanceTimersByTimeAsync(0);
    expect(videoRuntime.sendMessage).toHaveBeenCalledExactlyOnceWith({
      type: "OPEN_VIDEO",
      courseId: "1",
      moduleItemId: "1001",
      toolId: "90",
    });
    open(videoRow);
    await vi.advanceTimersByTimeAsync(0);
    expect(read).toHaveBeenCalledOnce();
    expect(videoRuntime.sendMessage).toHaveBeenCalledTimes(2);
    expect(getCurrentUser).toHaveBeenCalledTimes(2);
  });
  it("offers a learning-list fallback on lookup failure and a direct link on tab failure, allowing explicit retries", async () => {
    const read = vi
      .spyOn(modulesApi, "getVideos")
      .mockRejectedValueOnce(new LmsRequestError("REQUEST_FAILED"))
      .mockResolvedValue(videoResult);
    const { open, ui } = await startVideoPage();
    open(videoRow);
    await vi.advanceTimersByTimeAsync(0);
    expect(videoRuntime.sendMessage).not.toHaveBeenCalled();
    expect(
      ui.update.mock.calls.at(-1)![0].videoNavigation?.[videoRow.key],
    ).toMatchObject({
      status: "failed",
      href: "https://canvas.ssu.ac.kr/courses/1/external_tools/90",
      linkLabel: "주차 학습 목록 열기",
    });
    videoRuntime.sendMessage.mockResolvedValueOnce({ ok: false });
    open(videoRow);
    await vi.advanceTimersByTimeAsync(0);
    expect(
      ui.update.mock.calls.at(-1)![0].videoNavigation?.[videoRow.key],
    ).toMatchObject({
      status: "failed",
      href: expect.stringContaining("/courses/1/modules/items/1001?"),
      linkLabel: "영상 열기",
    });
    open(videoRow);
    await vi.advanceTimersByTimeAsync(0);
    expect(read).toHaveBeenCalledTimes(2);
    expect(videoRuntime.sendMessage).toHaveBeenCalledTimes(2);
    expect(
      ui.update.mock.calls.at(-1)![0].videoNavigation?.[videoRow.key],
    ).toBeUndefined();
  });
  it.each(["scope", "refresh", "exit"] as const)(
    "does not open or publish a delayed video after %s",
    async (scenario) => {
      let finish!: (value: modulesApi.VideoResult) => void;
      const read = vi.spyOn(modulesApi, "getVideos").mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finish = resolve;
          }),
      );
      const { open, ui, scope } = await startVideoPage();
      open(videoRow);
      const signal = read.mock.calls[0]![1];
      if (scenario === "scope") scope({ status: "NONE", ids: [] });
      else if (scenario === "refresh")
        vi.mocked(createPanel).mock.calls.at(-1)![1]();
      else controller.abort();
      await vi.advanceTimersByTimeAsync(0);
      expect(signal.aborted).toBe(true);
      const paints = ui.update.mock.calls.length;
      finish(videoResult);
      await vi.advanceTimersByTimeAsync(0);
      expect(videoRuntime.sendMessage).not.toHaveBeenCalled();
      expect(ui.update).toHaveBeenCalledTimes(paints);
    },
  );
  it("terminates the session rather than opening a link after an account change", async () => {
    vi.spyOn(modulesApi, "getVideos").mockResolvedValue(videoResult);
    const { open, ui } = await startVideoPage();
    vi.mocked(getCurrentUser).mockResolvedValueOnce({
      id: "43",
      loginId: "other",
    });
    open(videoRow);
    await vi.advanceTimersByTimeAsync(0);
    expect(videoRuntime.sendMessage).not.toHaveBeenCalled();
    expect(ui.update.mock.calls.at(-1)![0].message).toContain("사용자 정보");
    expect(ui.update.mock.calls.at(-1)![0].videoNavigation).toBeUndefined();
  });
  it("checks the live term DOM before opening, including the term-selection debounce window", async () => {
    let finish!: (value: modulesApi.VideoResult) => void;
    vi.spyOn(modulesApi, "getVideos").mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const { open } = await startVideoPage();
    open(videoRow);
    document
      .querySelector(".xndb-header-selected_term-button")!
      .setAttribute("value", "11");
    finish(videoResult);
    await vi.advanceTimersByTimeAsync(0);
    expect(videoRuntime.sendMessage).not.toHaveBeenCalled();
  });
  it("binds detail reads to the current account and isolates an inaccessible assignment", async () => {
    const detail = {
      title: "Fixture",
      due: { kind: "none" },
      restricted: false,
      body: { kind: "html", value: "<p>Fixture body</p>" },
    } satisfies TaskDetail;
    const read = vi
      .spyOn(assignmentsApi, "getAssignmentDetail")
      .mockResolvedValueOnce(detail)
      .mockRejectedValueOnce(new LmsRequestError("REQUEST_FAILED", 403))
      .mockRejectedValueOnce(new LmsRequestError("ACCOUNT_CHANGED"));
    vi.spyOn(console, "warn").mockImplementation(() => {});
    document.body.innerHTML = dashboard;
    startPage();
    await vi.advanceTimersByTimeAsync(0);
    const load = vi.mocked(createPanel).mock.calls.at(-1)![3]!;
    const row: TaskRow = {
      key: "assignment:1:2",
      courseId: "1",
      courseName: "Fixture",
      title: "Fixture task",
      type: "과제",
      due: { kind: "none" },
      href: "https://canvas.ssu.ac.kr/courses/1/assignments/2",
      note: "",
    };
    expect(await load(row, new AbortController().signal)).toEqual(detail);
    expect(read).toHaveBeenLastCalledWith(
      { id: "42", loginId: "fixture-login" },
      "1",
      "2",
      expect.any(AbortSignal),
    );
    await expect(load(row, new AbortController().signal)).rejects.toMatchObject(
      { status: 403 },
    );
    const ui = await vi.mocked(createPanel).mock.results.at(-1)!.value;
    expect(ui.update.mock.calls.at(-1)![0].message).not.toContain(
      "사용자 정보",
    );
    await expect(load(row, new AbortController().signal)).rejects.toMatchObject(
      { code: "ACCOUNT_CHANGED" },
    );
    expect(ui.update.mock.calls.at(-1)![0]).toMatchObject({
      busy: false,
      message: expect.stringContaining("사용자 정보"),
      planner: { status: "idle", rows: [] },
    });
  });
  it("waits for debug settings before initial collection and ignores settings resolved after exit", async () => {
    let release!: () => void;
    vi.mocked(initializeDebugLogging).mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          release = resolve;
        }),
    );
    document.body.innerHTML = dashboard;
    startPage();
    await vi.advanceTimersByTimeAsync(0);
    expect(reportCurrentUser).not.toHaveBeenCalled();
    expect(reportReady).not.toHaveBeenCalled();
    controller.abort();
    release();
    await vi.advanceTimersByTimeAsync(0);
    expect(reportCurrentUser).not.toHaveBeenCalled();
  });
  it("starts planner independently of terms and restarts it only on manual refresh", async () => {
    const signals: AbortSignal[] = [];
    vi.mocked(reportPlannerNotes).mockImplementation(async (_user, signal) => {
      signals.push(signal);
      return true;
    });
    document.body.innerHTML = dashboard;
    startPage();
    await vi.advanceTimersByTimeAsync(0);
    expect(reportPlannerNotes).toHaveBeenCalledExactlyOnceWith(
      { id: "42", loginId: "fixture-login" },
      expect.any(AbortSignal),
      expect.any(Function),
    );
    const scopeChanged = vi.mocked(reportTermScope).mock.calls.at(-1)![3];
    scopeChanged!({ status: "NONE", ids: [] });
    await vi.advanceTimersByTimeAsync(0);
    expect(reportPlannerNotes).toHaveBeenCalledOnce();
    const refresh = vi.mocked(createPanel).mock.calls.at(-1)![1];
    refresh();
    await vi.advanceTimersByTimeAsync(0);
    expect(reportPlannerNotes).toHaveBeenCalledTimes(2);
    expect(signals[0]!.aborted).toBe(true);
    expect(signals[1]!.aborted).toBe(false);
    controller.abort();
    expect(signals[1]!.aborted).toBe(true);
  });

  it("does not await planner before starting term collection and stops on account failure", async () => {
    let complete!: (value: boolean) => void;
    vi.mocked(reportPlannerNotes).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          complete = resolve;
        }),
    );
    document.body.innerHTML = dashboard;
    startPage();
    await vi.advanceTimersByTimeAsync(0);
    expect(reportTermScope).toHaveBeenCalledOnce();
    const signal = vi.mocked(reportPlannerNotes).mock.calls.at(-1)![1];
    complete(false);
    await vi.advanceTimersByTimeAsync(0);
    expect(signal.aborted).toBe(true);
    const ui = await vi.mocked(createPanel).mock.results.at(-1)!.value;
    expect(ui.update).toHaveBeenLastCalledWith(
      expect.objectContaining({
        busy: false,
        message: expect.stringContaining("사용자 정보"),
        planner: { status: "idle", rows: [] },
      }),
    );
  });

  it("ignores an old planner failure after manual refresh starts a new session", async () => {
    let complete!: (value: boolean) => void;
    vi.mocked(reportPlannerNotes).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          complete = resolve;
        }),
    );
    document.body.innerHTML = dashboard;
    startPage();
    await vi.advanceTimersByTimeAsync(0);
    vi.mocked(reportTermScope).mock.calls.at(-1)![3]!({
      status: "NONE",
      ids: [],
    });
    vi.mocked(createPanel).mock.calls.at(-1)![1]();
    await vi.advanceTimersByTimeAsync(0);
    const signal = vi.mocked(reportPlannerNotes).mock.calls.at(-1)![1];
    const ui = await vi.mocked(createPanel).mock.results.at(-1)!.value;
    const paints = ui.update.mock.calls.length;
    vi.mocked(reportPlannerNotes).mock.calls[0]![2]!({
      status: "failed",
      items: [],
      checkedAt: Date.now(),
      fatal: true,
    });
    complete(false);
    await vi.advanceTimersByTimeAsync(0);
    expect(signal.aborted).toBe(false);
    expect(ui.update).toHaveBeenCalledTimes(paints);
  });

  it("keeps personal rows on term changes and adds delayed course names without extra planner requests", async () => {
    let resolveCourses!: (courses: coursesApi.Course[]) => void;
    vi.spyOn(coursesApi, "reportCourses").mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveCourses = resolve;
        }),
    );
    vi.spyOn(assignmentsApi, "reportAssignments").mockResolvedValue(null);
    document.body.innerHTML =
      '<header class="xndb-header"><div class="xndb-header-selected_term-wrap"><button class="xndb-header-selected_term-button" value="10"></button></div></header><main class="xn-main-section"></main>';
    const lmsRoot = document.createElement("div");
    lmsRoot.id = "root";
    lmsRoot.setAttribute("data-course_builder_tool_id", "70");
    lmsRoot.setAttribute("data-module_builder_tool_id", "90");
    document.body.append(lmsRoot);
    startPage();
    await vi.advanceTimersByTimeAsync(0);
    const ui = await vi.mocked(createPanel).mock.results.at(-1)!.value;
    const publish = vi.mocked(reportPlannerNotes).mock.calls.at(-1)![2]!;
    publish({
      status: "confirmed",
      checkedAt: Date.now(),
      items: [
        {
          id: "1",
          userId: "42",
          courseId: "101",
          title: "Fixture personal",
          details: "Hidden details",
          due: { kind: "none" },
          workflowState: "active",
          markedComplete: false,
          override: null,
        },
      ],
    });
    const scopeChanged = vi.mocked(reportTermScope).mock.calls.at(-1)![3]!;
    scopeChanged({ status: "CONFIRMED", ids: ["10"] });
    expect(ui.update).toHaveBeenLastCalledWith(
      expect.objectContaining({
        planner: expect.objectContaining({
          rows: [
            expect.objectContaining({
              courseName: "과목 101 (과목명 확인 필요)",
            }),
          ],
        }),
      }),
    );
    resolveCourses([
      {
        id: "101",
        termId: "10",
        name: "Resolved fixture course",
        ended: false,
        usePureCanvas: true,
      },
    ]);
    await vi.advanceTimersByTimeAsync(0);
    expect(ui.update).toHaveBeenLastCalledWith(
      expect.objectContaining({
        busy: false,
        planner: expect.objectContaining({
          rows: [
            expect.objectContaining({ courseName: "Resolved fixture course" }),
          ],
        }),
      }),
    );
    expect(ui.update.mock.calls.at(-1)![0].videoLinks).toEqual({
      courses: new Map([["101", true]]),
      courseBuilderToolId: "70",
      moduleBuilderToolId: "90",
    });
    scopeChanged({ status: "NONE", ids: [] });
    expect(ui.update).toHaveBeenLastCalledWith(
      expect.objectContaining({
        termIds: [],
        planner: expect.objectContaining({
          rows: [expect.objectContaining({ key: "planner:1" })],
        }),
      }),
    );
    expect(reportPlannerNotes).toHaveBeenCalledOnce();
    expect(coursesApi.reportCourses).toHaveBeenCalledOnce();
  });

  it("clears old personal rows on refresh and on fatal account failure, but isolates ordinary read failures", async () => {
    document.body.innerHTML = dashboard;
    startPage();
    await vi.advanceTimersByTimeAsync(0);
    const ui = await vi.mocked(createPanel).mock.results.at(-1)!.value;
    const old = vi.mocked(reportPlannerNotes).mock.calls.at(-1)!;
    const items = [
      {
        id: "1",
        userId: "42",
        courseId: null,
        title: "Old fixture personal",
        details: "",
        due: { kind: "none" as const },
        workflowState: "active" as const,
        markedComplete: false,
        override: null,
      },
    ];
    old[2]!({ status: "confirmed", items, checkedAt: Date.now() });
    vi.mocked(reportTermScope).mock.calls.at(-1)![3]!({
      status: "NONE",
      ids: [],
    });
    vi.mocked(createPanel).mock.calls.at(-1)![1]();
    await vi.advanceTimersByTimeAsync(0);
    expect(old[1].aborted).toBe(true);
    expect(ui.update).toHaveBeenLastCalledWith(
      expect.objectContaining({ planner: { status: "loading", rows: [] } }),
    );
    const current = vi.mocked(reportPlannerNotes).mock.calls.at(-1)!;
    current[2]!({ status: "failed", items: [], checkedAt: Date.now() });
    expect(current[1].aborted).toBe(false);
    expect(ui.update).toHaveBeenLastCalledWith(
      expect.objectContaining({
        planner: expect.objectContaining({ status: "failed" }),
      }),
    );
    current[2]!({ status: "confirmed", items, checkedAt: Date.now() });
    current[2]!({
      status: "failed",
      items: [],
      checkedAt: Date.now(),
      fatal: true,
    });
    expect(current[1].aborted).toBe(true);
    expect(ui.update).toHaveBeenLastCalledWith(
      expect.objectContaining({
        busy: false,
        planner: { status: "idle", rows: [] },
      }),
    );
  });

  it("routes both storage paths through shared checks and refuses refresh until the saving note settles", async () => {
    document.body.innerHTML = dashboard;
    startPage();
    await vi.advanceTimersByTimeAsync(0);
    vi.mocked(reportTermScope).mock.calls.at(-1)![3]!({
      status: "NONE",
      ids: [],
    });
    const publish = vi.mocked(reportPlannerNotes).mock.calls.at(-1)![2]!;
    publish({
      status: "confirmed",
      checkedAt: Date.now(),
      items: [
        {
          id: "1",
          userId: "42",
          courseId: null,
          title: "Fixture note",
          details: "",
          due: { kind: "none" },
          workflowState: "active",
          markedComplete: false,
          override: null,
        },
      ],
    });
    const ui = await vi.mocked(createPanel).mock.results.at(-1)!.value;
    const backend = vi.mocked(startPlannerSession).mock.results.at(-1)!.value;
    let finish!: () => void;
    vi.mocked(backend.set).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = () => resolve({ status: "saved" });
        }),
    );
    const note = ui.update.mock.calls.at(-1)![0].planner!.rows[0]!;
    const change = vi.mocked(createPanel).mock.calls.at(-1)![2]!;
    change(note, true);
    change(note, false);
    expect(backend.set).toHaveBeenCalledExactlyOnceWith("1", true);
    expect(ui.update).toHaveBeenLastCalledWith(
      expect.objectContaining({
        checks: {
          [note.key]: expect.objectContaining({
            checked: true,
            status: "saving",
          }),
        },
      }),
    );
    const refresh = vi.mocked(createPanel).mock.calls.at(-1)![1];
    refresh();
    expect(reportCurrentUser).toHaveBeenCalledOnce();
    const source: TaskRow = {
      key: "assignment:1:2",
      courseId: "1",
      termId: "10",
      courseName: "Fixture",
      title: "Fixture source",
      type: "과제",
      due: { kind: "none" },
      href: "https://canvas.ssu.ac.kr/courses/1/assignments/2",
      note: "",
    };
    change(source, true);
    await vi.advanceTimersByTimeAsync(0);
    const personal = vi.mocked(startPersonalSession).mock.results.at(-1)!.value;
    expect(personal.setAndWait).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        value: "handled",
        snapshot: expect.objectContaining({ key: source.key }),
      }),
    );
    finish();
    await vi.advanceTimersByTimeAsync(0);
    refresh();
    await vi.advanceTimersByTimeAsync(0);
    expect(reportCurrentUser).toHaveBeenCalledTimes(2);
  });

  it("initializes a dashboard on a new Canvas path once per document", async () => {
    vi.stubGlobal(
      "location",
      new URL("https://canvas.ssu.ac.kr/new-dashboard-path"),
    );
    vi.mocked(reportReady).mockImplementationOnce(() => new Promise(() => {}));
    document.body.innerHTML = dashboard;
    startPage();
    window.dispatchEvent(new Event("wxt:locationchange"));
    document.body.innerHTML = dashboard;
    await vi.advanceTimersByTimeAsync(0);
    expect(reportReady).toHaveBeenCalledExactlyOnceWith();
    expect(reportCurrentUser).toHaveBeenCalledExactlyOnceWith(
      expect.any(AbortSignal),
    );
    expect(reportTermScope).toHaveBeenCalledExactlyOnceWith(
      { id: "42", loginId: "fixture-login" },
      document,
      expect.any(AbortSignal),
      expect.any(Function),
    );
  });

  it("collects the latest confirmed terms and cancels obsolete requests across selection and context changes", async () => {
    const actual =
      await vi.importActual<typeof import("../src/lms/terms")>(
        "../src/lms/terms",
      );
    vi.mocked(reportTermScope).mockImplementationOnce(actual.reportTermScope);
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(document, "cookie", "get").mockReturnValue(
      "xn_api_token=fixture-token",
    );
    const requests: {
      ids: string[];
      signal: AbortSignal;
      complete: (data: unknown) => void;
    }[] = [];
    const response = (data: unknown, url: string) =>
      Object.defineProperty(new Response(JSON.stringify(data)), "url", {
        value: url,
      });
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async (input, init) => {
        const url = new URL(String(input));
        if (url.pathname.endsWith("/terms"))
          return response(
            {
              enrollment_terms: [
                { id: 10, name: "Term A" },
                { id: 20, name: "Term B" },
              ],
            },
            url.href,
          );
        if (
          url.pathname.endsWith("/assignments") ||
          url.pathname === "/api/v1/courses"
        )
          return response([], url.href);
        return new Promise((resolve) => {
          requests.push({
            ids: url.searchParams.getAll("term_ids[]"),
            signal: init!.signal!,
            complete: (data) => resolve(response(data, url.href)),
          });
        });
      });
    const render = (ids: string[] | null) => {
      document.body.innerHTML = `<header class="xndb-header">${
        ids === null
          ? ""
          : `<div class="xndb-header-selected_term-wrap">${ids
              .map(
                (id) =>
                  `<button class="xndb-header-selected_term-button" value="${id}"></button>`,
              )
              .join("")}</div>`
      }</header><main class="xn-main-section"></main>`;
    };
    const course = (termId: number) => [
      { id: 101, term_id: termId, name: "Private course", ended: false },
    ];
    const courseLogs = () =>
      info.mock.calls.filter((call) => call[1] === "COURSES");

    render(["20", "10", "20"]);
    startPage();
    await vi.advanceTimersByTimeAsync(0);
    expect(requests[0]?.ids).toEqual(["10", "20"]);
    render(["10", "20"]);
    await vi.advanceTimersByTimeAsync(300);
    expect(requests).toHaveLength(1);
    render(["20"]);
    await vi.advanceTimersByTimeAsync(299);
    expect(requests).toHaveLength(1);
    expect(requests[0]?.signal.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(requests[0]?.signal.aborted).toBe(true);
    expect(requests[1]?.ids).toEqual(["20"]);
    requests[0]!.complete(course(10));
    await vi.advanceTimersByTimeAsync(0);
    expect(courseLogs()).toEqual([]);
    expect(warn).not.toHaveBeenCalled();
    requests[1]!.complete(course(20));
    await vi.advanceTimersByTimeAsync(0);
    expect(courseLogs()).toEqual([
      ["[ssu-lms-helper]", "COURSES", "CONFIRMED", { count: 1 }],
    ]);

    render(["10"]);
    await vi.advanceTimersByTimeAsync(300);
    render([]);
    await vi.advanceTimersByTimeAsync(300);
    expect(requests[2]?.signal.aborted).toBe(true);
    expect(requests).toHaveLength(3);
    requests[2]!.complete(course(10));
    await vi.advanceTimersByTimeAsync(0);
    render(["20"]);
    await vi.advanceTimersByTimeAsync(300);
    render(null);
    await vi.advanceTimersByTimeAsync(300);
    expect(requests[3]?.signal.aborted).toBe(true);
    requests[3]!.complete(course(20));
    render(["10", "99"]);
    await vi.advanceTimersByTimeAsync(300);
    render(["bad"]);
    await vi.advanceTimersByTimeAsync(300);
    expect(requests).toHaveLength(4);
    render(["10"]);
    await vi.advanceTimersByTimeAsync(300);
    controller.abort();
    expect(requests[4]?.signal.aborted).toBe(true);
    requests[4]!.complete(course(10));
    render(["20"]);
    await vi.advanceTimersByTimeAsync(300);
    expect(requests).toHaveLength(5);
    expect(courseLogs()).toHaveLength(1);
    expect(warn.mock.calls.filter((call) => call[1] === "COURSES")).toEqual([]);
    expect(
      fetchMock.mock.calls.filter((call) =>
        String(call[0]).includes("/terms?"),
      ),
    ).toHaveLength(1);
    expect(reportCurrentUser).toHaveBeenCalledOnce();
    expect(getCurrentUser).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("does not start terms lookup when current user lookup fails", async () => {
    vi.mocked(reportCurrentUser).mockResolvedValueOnce(null);
    document.body.innerHTML = dashboard;
    startPage();
    await vi.advanceTimersByTimeAsync(0);
    expect(reportTermScope).not.toHaveBeenCalled();
  });

  it.each([
    "success",
    "todo_failure",
    "account_changed",
    "profile_failure",
    "cancelled",
  ] as const)(
    "collects assignments independently while validating pending videos: %s",
    async (scenario) => {
      const terms =
        await vi.importActual<typeof import("../src/lms/terms")>(
          "../src/lms/terms",
        );
      const pendingVideos = await vi.importActual<
        typeof import("../src/lms/pending-videos")
      >("../src/lms/pending-videos");
      vi.mocked(reportTermScope).mockImplementationOnce(terms.reportTermScope);
      vi.mocked(reportPendingVideos).mockImplementationOnce(
        pendingVideos.reportPendingVideos,
      );
      const info = vi.spyOn(console, "info").mockImplementation(() => {});
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      vi.spyOn(document, "cookie", "get").mockReturnValue(
        "xn_api_token=fixture-token",
      );
      let complete!: (user: { id: string; loginId: string }) => void;
      let fail!: (error: Error) => void;
      vi.mocked(getCurrentUser).mockImplementationOnce(
        () =>
          new Promise((resolve, reject) => {
            complete = resolve;
            fail = reject;
          }),
      );
      const response = (data: unknown, url: string, status = 200) =>
        Object.defineProperty(
          new Response(JSON.stringify(data), { status }),
          "url",
          { value: url },
        );
      const fetchMock = vi
        .spyOn(globalThis, "fetch")
        .mockImplementation(async (input) => {
          const url = new URL(String(input));
          if (url.pathname.endsWith("/terms"))
            return response(
              { enrollment_terms: [{ id: 10, name: "Term" }] },
              url.href,
            );
          if (url.pathname.endsWith("/learn_activities/courses"))
            return response(
              [{ id: 101, term_id: 10, name: "Course", ended: false }],
              url.href,
            );
          if (url.pathname.endsWith("/to_dos"))
            return response(
              { to_dos: [{ course_id: 101, todo_list: [] }] },
              url.href,
              scenario === "todo_failure" ? 503 : 200,
            );
          return response([], url.href);
        });
      const assignments = () =>
        fetchMock.mock.calls.filter((call) =>
          String(call[0]).includes("/assignments?"),
        );
      document.body.innerHTML =
        '<header class="xndb-header"><div class="xndb-header-selected_term-wrap"><button class="xndb-header-selected_term-button" value="10"></button></div></header><main class="xn-main-section"></main>';
      startPage();
      await vi.advanceTimersByTimeAsync(0);
      expect(getCurrentUser).toHaveBeenCalledTimes(2);
      expect(assignments()).toHaveLength(1);
      expect(
        info.mock.calls.filter((call) => call[1] === "PENDING_VIDEOS"),
      ).toEqual([]);
      if (scenario === "cancelled") controller.abort();
      if (scenario === "profile_failure") fail(new Error("Private failure"));
      else
        complete({
          id: scenario === "account_changed" ? "43" : "42",
          loginId: "fixture-login",
        });
      await vi.advanceTimersByTimeAsync(0);
      const allowed = scenario === "success" || scenario === "todo_failure";
      expect(assignments()).toHaveLength(1);
      expect(getCurrentUser).toHaveBeenCalledTimes(2);
      const warnings = warn.mock.calls.filter(
        (call) => call[1] === "PENDING_VIDEOS",
      );
      expect(warnings).toEqual(
        scenario === "todo_failure" || scenario === "profile_failure"
          ? [["[ssu-lms-helper]", "PENDING_VIDEOS", "REQUEST_FAILED"]]
          : scenario === "account_changed"
            ? [["[ssu-lms-helper]", "PENDING_VIDEOS", "ACCOUNT_CHANGED"]]
            : [],
      );
    },
  );

  it("cancels old pending videos without blocking either scope assignment collection", async () => {
    const terms =
      await vi.importActual<typeof import("../src/lms/terms")>(
        "../src/lms/terms",
      );
    const pendingVideos = await vi.importActual<
      typeof import("../src/lms/pending-videos")
    >("../src/lms/pending-videos");
    vi.mocked(reportTermScope).mockImplementationOnce(terms.reportTermScope);
    vi.mocked(reportPendingVideos).mockImplementation(
      pendingVideos.reportPendingVideos,
    );
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(document, "cookie", "get").mockReturnValue(
      "xn_api_token=fixture-token",
    );
    const pending: { signal: AbortSignal; complete: () => void }[] = [];
    const response = (data: unknown, url: string) =>
      Object.defineProperty(new Response(JSON.stringify(data)), "url", {
        value: url,
      });
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async (input, init) => {
        const url = new URL(String(input));
        if (url.pathname.endsWith("/terms"))
          return response(
            {
              enrollment_terms: [
                { id: 10, name: "A" },
                { id: 20, name: "B" },
              ],
            },
            url.href,
          );
        const term = url.searchParams.get("term_ids[]");
        const courseId = term === "10" ? 101 : 201;
        if (url.pathname.endsWith("/learn_activities/courses"))
          return response(
            [{ id: courseId, term_id: term, name: "Course", ended: false }],
            url.href,
          );
        if (url.pathname.endsWith("/to_dos"))
          return new Promise((resolve) =>
            pending.push({
              signal: init!.signal!,
              complete: () =>
                resolve(
                  response(
                    {
                      to_dos: [
                        {
                          course_id: courseId,
                          todo_list: [
                            {
                              component_type: "commons",
                              commons_type: "movie",
                              component_id: 1,
                              title: "Fixture video",
                              due_date: null,
                            },
                          ],
                        },
                      ],
                    },
                    url.href,
                  ),
                ),
            }),
          );
        return response([], url.href);
      });
    const render = (id: string) => {
      document.body.innerHTML = `<header class="xndb-header"><div class="xndb-header-selected_term-wrap"><button class="xndb-header-selected_term-button" value="${id}"></button></div></header><main class="xn-main-section"></main>`;
    };
    render("10");
    startPage();
    await vi.advanceTimersByTimeAsync(0);
    expect(pending).toHaveLength(1);
    render("20");
    await vi.advanceTimersByTimeAsync(300);
    expect(pending[0]?.signal.aborted).toBe(true);
    expect(pending).toHaveLength(2);
    pending[0]!.complete();
    await vi.advanceTimersByTimeAsync(0);
    expect(getCurrentUser).toHaveBeenCalledTimes(2);
    expect(console.table).not.toHaveBeenCalled();
    expect(
      fetchMock.mock.calls.filter((call) =>
        String(call[0]).includes("/assignments?"),
      ),
    ).toHaveLength(2);
    pending[1]!.complete();
    await vi.advanceTimersByTimeAsync(0);
    expect(
      fetchMock.mock.calls
        .filter((call) => String(call[0]).includes("/assignments?"))
        .map((call) => new URL(String(call[0])).pathname),
    ).toEqual(["/api/v1/courses/101/assignments", "/api/v1/courses/201/assignments"]);
    expect(
      info.mock.calls.filter((call) => call[1] === "PENDING_VIDEOS"),
    ).toEqual([
      [
        "[ssu-lms-helper]",
        "PENDING_VIDEOS",
        "CONFIRMED",
        { count: 1, invalidItems: 0, unsupportedItems: 0 },
      ],
    ]);
    expect(console.table).toHaveBeenCalledExactlyOnceWith([
      {
        courseName: "Course",
        title: "Fixture video",
        due: "마감 없음",
      },
    ]);
    expect(
      warn.mock.calls.filter((call) => call[1] === "PENDING_VIDEOS"),
    ).toEqual([]);
  });

  it("cancels assignment pages and queued courses when the term scope changes or disappears", async () => {
    const actual =
      await vi.importActual<typeof import("../src/lms/terms")>(
        "../src/lms/terms",
      );
    vi.mocked(reportTermScope).mockImplementationOnce(actual.reportTermScope);
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(document, "cookie", "get").mockReturnValue(
      "xn_api_token=fixture-token",
    );
    const requests: { signal: AbortSignal; complete: () => void }[] = [];
    const response = (data: unknown, url: string) =>
      Object.defineProperty(new Response(JSON.stringify(data)), "url", {
        value: url,
      });
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async (input, init) => {
        const url = new URL(String(input));
        if (url.pathname.endsWith("/terms"))
          return response(
            {
              enrollment_terms: [
                { id: 10, name: "Term A" },
                { id: 20, name: "Term B" },
              ],
            },
            url.href,
          );
        if (url.pathname === "/api/v1/courses") return response([], url.href);
        if (url.pathname.endsWith("/courses")) {
          const termId = url.searchParams.get("term_ids[]");
          return response(
            [
              ...(termId === "10" ? [101, 102, 103, 104, 105] : [201]).map(
                (id) => ({
                  id,
                  term_id: termId,
                  name: "Private course",
                  ended: false,
                }),
              ),
              { id: 999, term_id: termId, name: "Ended course", ended: true },
            ],
            url.href,
          );
        }
        expect(url.pathname).not.toBe("/api/v1/courses/999/assignments");
        return new Promise((resolve) =>
          requests.push({
            signal: init!.signal!,
            complete: () =>
              resolve(
                response(
                  [
                    {
                      id: 1,
                      course_id: url.pathname.split("/")[4],
                      name: "Private assignment",
                    },
                  ],
                  url.href,
                ),
              ),
          }),
        );
      });
    const render = (id: string | null) => {
      document.body.innerHTML = `<header class="xndb-header">${id === null ? "" : `<div class="xndb-header-selected_term-wrap"><button class="xndb-header-selected_term-button" value="${id}"></button></div>`}</header><main class="xn-main-section"></main>`;
    };
    const assignmentLogs = () =>
      info.mock.calls.filter((call) => call[1] === "ASSIGNMENTS");

    render("10");
    startPage();
    await vi.advanceTimersByTimeAsync(0);
    expect(requests).toHaveLength(3);
    render("20");
    await vi.advanceTimersByTimeAsync(299);
    expect(requests[0]?.signal.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(requests).toHaveLength(4);
    expect(
      requests.slice(0, 3).every((request) => request.signal.aborted),
    ).toBe(true);
    for (const request of requests.slice(0, 3)) request.complete();
    await vi.advanceTimersByTimeAsync(0);
    expect(assignmentLogs()).toEqual([]);
    expect(getCurrentUser).not.toHaveBeenCalled();
    expect(console.table).not.toHaveBeenCalled();
    requests[3]!.complete();
    await vi.advanceTimersByTimeAsync(0);
    expect(assignmentLogs()).toEqual([
      [
        "[ssu-lms-helper]",
        "ASSIGNMENTS",
        "CONFIRMED",
        {
          succeededCourses: 1,
          failedCourses: 0,
          restrictedCourses: 0,
          accessCheck: "AVAILABLE",
          count: 1,
          displayedCount: 1,
          invalidItems: 0,
          unsupportedItems: 0,
          hiddenItems: 0,
          unknownItems: 1,
        },
      ],
    ]);
    expect(getCurrentUser).toHaveBeenCalledOnce();

    expect(console.table).toHaveBeenCalledExactlyOnceWith([
      {
        courseName: "Private course",
        title: "Private assignment",
        unlock: "시작일 확인 필요",
        due: "마감 확인 필요",
        dueState: "unknown",
        lockedForUser: "확인 필요",
        "submission.workflowState": "확인 필요",
        "submission.submittedAt": "제출 시각 확인 필요",
        "submission.excused": "확인 필요",
        "submission.redoRequest": "확인 필요",
        officialState: "unknown",
      },
    ]);
    render("10");
    await vi.advanceTimersByTimeAsync(300);
    expect(requests).toHaveLength(7);
    render(null);
    await vi.advanceTimersByTimeAsync(300);
    for (const request of requests.slice(4)) {
      expect(request.signal.aborted).toBe(true);
      request.complete();
    }
    await vi.advanceTimersByTimeAsync(0);
    render("20");
    await vi.advanceTimersByTimeAsync(300);
    expect(requests).toHaveLength(8);
    controller.abort();
    expect(requests[7]?.signal.aborted).toBe(true);
    requests[7]!.complete();
    await vi.advanceTimersByTimeAsync(0);
    expect(assignmentLogs()).toHaveLength(1);
    expect(console.table).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls.filter((call) => call[1] === "ASSIGNMENTS")).toEqual(
      [],
    );
    expect(
      fetchMock.mock.calls.filter((call) =>
        String(call[0]).includes("/terms?"),
      ),
    ).toHaveLength(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("ignores a late user result after invalidation", async () => {
    let resolveUser!: (user: { id: string; loginId: string }) => void;
    vi.mocked(reportCurrentUser).mockReturnValueOnce(
      new Promise((resolve) => {
        resolveUser = resolve;
      }),
    );
    document.body.innerHTML = dashboard;
    startPage();
    controller.abort();
    resolveUser({ id: "42", loginId: "fixture-login" });
    await vi.advanceTimersByTimeAsync(0);
    expect(reportTermScope).not.toHaveBeenCalled();
  });

  it("does not initialize an outer Canvas shell containing dashboard DOM in an iframe", async () => {
    document.body.innerHTML = shell;
    const frameDocument = document.querySelector("iframe")?.contentDocument;
    expect(frameDocument?.querySelector(".xndb-header")).toBeTruthy();
    expect(frameDocument?.querySelector(".xn-main-section")).toBeTruthy();
    startPage();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(reportReady).not.toHaveBeenCalled();
    expect(reportCurrentUser).not.toHaveBeenCalled();
  });

  it("restarts detection on location change after a timeout", async () => {
    startPage();
    await vi.advanceTimersByTimeAsync(10_000);
    window.dispatchEvent(new Event("wxt:locationchange"));
    document.body.innerHTML = dashboard;
    await vi.advanceTimersByTimeAsync(0);
    expect(reportReady).toHaveBeenCalledExactlyOnceWith();
    expect(reportCurrentUser).toHaveBeenCalledExactlyOnceWith(
      expect.any(AbortSignal),
    );
    expect(vi.getTimerCount()).toBe(0);
  });

  it("replaces pending detection when locations change repeatedly", async () => {
    startPage();
    await vi.advanceTimersByTimeAsync(0);
    window.dispatchEvent(new Event("wxt:locationchange"));
    window.dispatchEvent(new Event("wxt:locationchange"));
    expect(vi.getTimerCount()).toBe(1);
    document.body.innerHTML = dashboard;
    await vi.advanceTimersByTimeAsync(0);
    expect(reportReady).toHaveBeenCalledExactlyOnceWith();
    expect(reportCurrentUser).toHaveBeenCalledExactlyOnceWith(
      expect.any(AbortSignal),
    );
  });

  it("does not initialize on DOM or navigation changes after invalidation", async () => {
    startPage();
    controller.abort();
    document.body.innerHTML = dashboard;
    window.dispatchEvent(new Event("wxt:locationchange"));
    await vi.advanceTimersByTimeAsync(0);
    expect(reportReady).not.toHaveBeenCalled();
    expect(reportCurrentUser).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("ignores the outer LMS page even if dashboard DOM is present", () => {
    vi.stubGlobal("location", new URL("https://lms.ssu.ac.kr/mypage"));
    document.body.innerHTML = dashboard;
    startPage();
    expect(reportReady).not.toHaveBeenCalled();
    expect(reportCurrentUser).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("does not initialize on another origin even if the DOM is copied", () => {
    vi.stubGlobal("location", new URL("https://example.com/"));
    document.body.innerHTML = dashboard;
    startPage();
    expect(reportReady).not.toHaveBeenCalled();
    expect(reportCurrentUser).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("assignment unlock refresh", () => {
  const now = Date.parse("2026-10-20T16:00:00Z");
  const maxDelay = 2_147_483_647;

  async function setup(
    unlocks: number[],
    lockedForUser = false,
    due: string | null = null,
  ) {
    vi.setSystemTime(now);
    const terms =
      await vi.importActual<typeof import("../src/lms/terms")>(
        "../src/lms/terms",
      );
    vi.mocked(reportTermScope).mockImplementationOnce(terms.reportTermScope);
    vi.spyOn(document, "cookie", "get").mockReturnValue(
      "xn_api_token=fixture-token",
    );
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const response = (data: unknown, url: string, status = 200) =>
      Object.defineProperty(
        new Response(JSON.stringify(data), { status }),
        "url",
        { value: url },
      );
    const rows = (courseId = 101) =>
      unlocks.map((at, index) => ({
        id: index + 1,
        course_id: courseId,
        name: `Fixture ${index}`,
        due_at: due,
        unlock_at: new Date(at).toISOString(),
        updated_at: null,
        published: true,
        locked_for_user: lockedForUser,
        submission_types: ["online_upload"],
        submission: {
          workflow_state: "unsubmitted",
          submitted_at: null,
          excused: false,
          redo_request: false,
          assignment_visible: true,
        },
      }));
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async (input) => {
        const url = new URL(String(input));
        if (url.pathname.endsWith("/terms"))
          return response(
            {
              enrollment_terms: [
                { id: 10, name: "A" },
                { id: 20, name: "B" },
              ],
            },
            url.href,
          );
        if (url.pathname === "/api/v1/courses") return response([], url.href);
        if (url.pathname.endsWith("/learn_activities/courses")) {
          const term = url.searchParams.get("term_ids[]");
          return response(
            [
              {
                id: term === "10" ? 101 : 201,
                term_id: term,
                name: "Fixture course",
                ended: false,
              },
            ],
            url.href,
          );
        }
        if (url.pathname.endsWith("/assignments"))
          return response(rows(Number(url.pathname.split("/")[4])), url.href);
        throw new Error("Unexpected fixture URL");
      });
    const render = (id: string | null) => {
      document.body.innerHTML = `<header class="xndb-header">${id === null ? "" : `<div class="xndb-header-selected_term-wrap">${id ? `<button class="xndb-header-selected_term-button" value="${id}"></button>` : ""}</div>`}</header><main class="xn-main-section"></main>`;
    };
    render("10");
    startPage();
    await vi.advanceTimersByTimeAsync(0);
    const assignments = () =>
      fetchMock.mock.calls.filter((call) =>
        String(call[0]).includes("/assignments?"),
      );
    const courses = () =>
      fetchMock.mock.calls.filter((call) =>
        String(call[0]).includes("/learn_activities/courses?"),
      );
    const summary = () =>
      info.mock.calls.filter((call) => call[1] === "ASSIGNMENTS").at(-1)?.[3];
    return {
      info,
      warn,
      fetchMock,
      render,
      assignments,
      courses,
      summary,
      response,
      rows,
    };
  }

  it("recalculates due state only on collection, without a deadline timer or automatic output", async () => {
    const h = await setup([now], false, new Date(now + 1_000).toISOString());
    expect(console.table).toHaveBeenLastCalledWith([
      expect.objectContaining({ dueState: "upcoming" }),
    ]);
    const requests = h.fetchMock.mock.calls.length;
    await vi.advanceTimersByTimeAsync(2_000);
    expect(h.fetchMock).toHaveBeenCalledTimes(requests);
    expect(console.table).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
    h.render("20");
    await vi.advanceTimersByTimeAsync(300);
    expect(h.assignments()).toHaveLength(2);
    expect(console.table).toHaveBeenCalledTimes(2);
    expect(console.table).toHaveBeenLastCalledWith([
      expect.objectContaining({ dueState: "overdue" }),
    ]);
    expect(h.warn).not.toHaveBeenCalled();
  });

  it("publishes confirmed rows and refreshes once without duplicating term observers", async () => {
    const h = await setup([now]);
    const ui = await vi.mocked(createPanel).mock.results.at(-1)!.value;
    expect(ui.update).toHaveBeenLastCalledWith(
      expect.objectContaining({
        busy: false,
        assignments: expect.objectContaining({
          status: "confirmed",
          rows: expect.arrayContaining([
            expect.objectContaining({ type: "과제" }),
          ]),
        }),
      }),
    );
    const terms =
      await vi.importActual<typeof import("../src/lms/terms")>(
        "../src/lms/terms",
      );
    vi.mocked(reportTermScope).mockImplementationOnce(terms.reportTermScope);
    const refresh = vi.mocked(createPanel).mock.calls.at(-1)![1];
    refresh();
    refresh();
    await vi.advanceTimersByTimeAsync(0);
    expect(h.assignments()).toHaveLength(2);
    h.render("20");
    await vi.advanceTimersByTimeAsync(300);
    expect(h.assignments()).toHaveLength(3);
    expect(ui.update).toHaveBeenLastCalledWith(
      expect.objectContaining({ busy: false }),
    );
  });

  it("remounts the panel after an atomic container replacement without duplicating collection", async () => {
    const h = await setup([now]);
    const ui = await vi.mocked(createPanel).mock.results.at(-1)!.value;
    const main = document.querySelector(".xn-main-section")!;
    main.replaceWith(main.cloneNode(true));
    await vi.advanceTimersByTimeAsync(300);
    expect(ui.mount).toHaveBeenCalledTimes(2);
    expect(h.assignments()).toHaveLength(1);
    expect(vi.mocked(createPanel)).toHaveBeenCalledOnce();
  });

  it("retains a future video start through an earlier quiz or assignment refresh", async () => {
    vi.mocked(reportPendingVideos).mockImplementationOnce(async (_terms, _courses, _user, _signal, report, scope) => {
      scope!.unlocks.set("101", now + 2000);
      report?.({ status: "confirmed", checkedAt: now, items: [] });
      return true;
    });
    await setup([now + 1000]);
    await vi.advanceTimersByTimeAsync(1999);
    expect(reportPendingVideos).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(1);
    expect(reportPendingVideos).toHaveBeenCalledTimes(2);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("refreshes simultaneous starts once, then schedules the next start without repeating videos or terms", async () => {
    const h = await setup([now + 1_000, now + 1_000, now + 2_000]);
    expect(h.summary()).toMatchObject({ count: 3, displayedCount: 0 });
    expect(console.table).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(1);
    await vi.advanceTimersByTimeAsync(999);
    expect(h.assignments()).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(h.assignments()).toHaveLength(2);
    expect(h.courses()).toHaveLength(2);
    expect(h.summary()).toMatchObject({ count: 3, displayedCount: 2 });
    expect(getCurrentUser).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(h.assignments()).toHaveLength(3);
    expect(h.summary()).toMatchObject({ count: 3, displayedCount: 3 });
    expect(getCurrentUser).toHaveBeenCalledTimes(5);
    expect(reportPendingVideos).toHaveBeenCalledOnce();
    expect(
      h.fetchMock.mock.calls.filter((call) =>
        String(call[0]).includes("/terms?"),
      ),
    ).toHaveLength(1);
    expect(h.warn).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each([false, true])(
    "refreshes an initially locked item at its start and respects the new lock flag: locked=%s",
    async (stillLocked) => {
      const h = await setup([now + 1_000], true);
      expect(h.summary()).toMatchObject({ count: 1, displayedCount: 0 });
      expect(console.table).not.toHaveBeenCalled();
      expect(vi.getTimerCount()).toBe(1);
      const original = h.fetchMock.getMockImplementation()!;
      h.fetchMock.mockImplementation((input, init) =>
        String(input).includes("/assignments?")
          ? Promise.resolve(
              h.response(
                h
                  .rows()
                  .map((item) => ({ ...item, locked_for_user: stillLocked })),
                String(input),
              ),
            )
          : original(input, init),
      );
      await vi.advanceTimersByTimeAsync(999);
      expect(h.assignments()).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(h.courses()).toHaveLength(2);
      expect(h.assignments()).toHaveLength(2);
      expect(getCurrentUser).toHaveBeenCalledTimes(3);
      expect(h.summary()).toMatchObject({
        count: 1,
        displayedCount: stillLocked ? 0 : 1,
      });
      expect(console.table).toHaveBeenCalledTimes(stillLocked ? 0 : 1);
      if (!stillLocked)
        expect(vi.mocked(console.table).mock.calls[0]![0]).toEqual([
          expect.objectContaining({
            title: "Fixture 0",
            lockedForUser: "아니오",
            officialState: "incomplete",
          }),
        ]);
      expect(h.warn).not.toHaveBeenCalled();
      expect(vi.getTimerCount()).toBe(0);
      await vi.advanceTimersByTimeAsync(1_000);
      expect(h.assignments()).toHaveLength(2);
      expect(reportPendingVideos).toHaveBeenCalledOnce();
      expect(
        h.fetchMock.mock.calls.filter((call) =>
          String(call[0]).includes("/terms?"),
        ),
      ).toHaveLength(1);
    },
  );

  it("waits past the timer limit without requesting before the actual start", async () => {
    const h = await setup([now + maxDelay + 1_000]);
    await vi.advanceTimersByTimeAsync(maxDelay);
    expect(h.assignments()).toHaveLength(1);
    expect(getCurrentUser).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(1);
    await vi.advanceTimersByTimeAsync(999);
    expect(h.assignments()).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(h.assignments()).toHaveLength(2);
    expect(h.summary()).toMatchObject({ displayedCount: 1 });
    expect(vi.getTimerCount()).toBe(0);
  });

  it("rechecks the clock after a backwards adjustment and handles a delayed callback", async () => {
    const h = await setup([now + 1_000]);
    vi.setSystemTime(now - 5_000);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(h.assignments()).toHaveLength(1);
    expect(getCurrentUser).toHaveBeenCalledOnce();
    vi.setSystemTime(now + 5_000);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(h.assignments()).toHaveLength(2);
    expect(h.summary()).toMatchObject({ displayedCount: 1 });
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each(["none", "missing", "disposed"] as const)(
    "cancels the scheduled refresh when the scope becomes %s",
    async (scenario) => {
      const h = await setup([now + 1_000]);
      if (scenario === "disposed") controller.abort();
      else h.render(scenario === "missing" ? null : "");
      await vi.advanceTimersByTimeAsync(1_000);
      expect(h.assignments()).toHaveLength(1);
      expect(getCurrentUser).toHaveBeenCalledOnce();
      expect(console.table).not.toHaveBeenCalled();
      expect(h.warn).not.toHaveBeenCalled();
      expect(vi.getTimerCount()).toBe(scenario === "missing" ? 1 : 0);
      controller.abort();
      expect(vi.getTimerCount()).toBe(0);
    },
  );

  it("rejects the old selection even before the term debounce finishes", async () => {
    const h = await setup([now + 1_000]);
    await vi.advanceTimersByTimeAsync(999);
    h.render("20");
    await vi.advanceTimersByTimeAsync(1);
    expect(getCurrentUser).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(299);
    expect(
      h.assignments().map((call) => new URL(String(call[0])).pathname),
    ).toEqual([
      "/api/v1/courses/101/assignments",
      "/api/v1/courses/201/assignments",
    ]);
    expect(reportPendingVideos).toHaveBeenCalledTimes(2);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("does not refresh after the dashboard main disappears", async () => {
    const h = await setup([now + 1_000]);
    document.querySelector(".xn-main-section")!.remove();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(h.assignments()).toHaveLength(1);
    expect(getCurrentUser).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each(["id", "login", "auth", "request"] as const)(
    "stops before collecting courses if account revalidation fails: %s",
    async (scenario) => {
      const h = await setup([now + 1_000]);
      if (scenario === "id" || scenario === "login")
        vi.mocked(getCurrentUser).mockResolvedValueOnce({
          id: scenario === "id" ? "43" : "42",
          loginId: scenario === "login" ? "other-fixture" : "fixture-login",
        });
      else
        vi.mocked(getCurrentUser).mockRejectedValueOnce(
          new LmsRequestError(
            scenario === "auth" ? "AUTH_REQUIRED" : "REQUEST_FAILED",
          ),
        );
      await vi.advanceTimersByTimeAsync(1_000);
      expect(h.courses()).toHaveLength(1);
      expect(h.assignments()).toHaveLength(1);
      expect(h.warn).toHaveBeenCalledExactlyOnceWith(
        "[ssu-lms-helper]",
        "ASSIGNMENTS",
        scenario === "auth"
          ? "AUTH_REQUIRED"
          : scenario === "request"
            ? "REQUEST_FAILED"
            : "ACCOUNT_CHANGED",
      );
      expect(console.table).not.toHaveBeenCalled();
      expect(vi.getTimerCount()).toBe(0);
    },
  );

  it("discards a delayed automatic account check after invalidation", async () => {
    const h = await setup([now + 1_000]);
    let complete!: (user: { id: string; loginId: string }) => void;
    vi.mocked(getCurrentUser).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          complete = resolve;
        }),
    );
    await vi.advanceTimersByTimeAsync(1_000);
    controller.abort();
    complete({ id: "42", loginId: "fixture-login" });
    await vi.advanceTimersByTimeAsync(0);
    expect(h.courses()).toHaveLength(1);
    expect(h.assignments()).toHaveLength(1);
    expect(h.warn).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("discards a delayed automatic assignment result after deselection", async () => {
    const h = await setup([now + 1_000]);
    const original = h.fetchMock.getMockImplementation()!;
    let complete!: () => void;
    h.fetchMock.mockImplementation((input, init) =>
      String(input).includes("/assignments?")
        ? new Promise((resolve) => {
            complete = () => resolve(h.response(h.rows(), String(input)));
          })
        : original(input, init),
    );
    await vi.advanceTimersByTimeAsync(1_000);
    h.render("");
    await vi.advanceTimersByTimeAsync(300);
    complete();
    await vi.advanceTimersByTimeAsync(0);
    expect(h.assignments()).toHaveLength(2);
    expect(console.table).not.toHaveBeenCalled();
    expect(h.warn).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("uses fresh course end flags instead of querying an ended course", async () => {
    vi.mocked(reportPendingVideos).mockImplementationOnce(async (_terms, _courses, _user, _signal, report, scope) => {
      scope!.unlocks.set("101", now + 2_000);
      report?.({ status: "confirmed", checkedAt: now, items: [{
        courseId: "101", courseName: "Fixture course", title: "Video", mediaType: "movie",
        sectionId: "1", unitId: "2", componentId: "3", generatedFromLectureContent: false,
        due: { kind: "none" },
      }] });
      return true;
    });
    const h = await setup([now + 1_000]);
    const ui = await vi.mocked(createPanel).mock.results.at(-1)!.value;
    expect(ui.update.mock.calls.at(-1)![0].videos.rows).toHaveLength(1);
    h.fetchMock.mockResolvedValueOnce(
      h.response(
        [{ id: 101, term_id: 10, name: "Fixture course", ended: true }],
        "https://canvas.ssu.ac.kr/learningx/api/v1/learn_activities/courses",
      ),
    );
    await vi.advanceTimersByTimeAsync(1_000);
    expect(ui.update.mock.calls.at(-1)![0]).toMatchObject({
      availableCourses: [],
      videos: { rows: [] },
    });
    expect(h.courses()).toHaveLength(2);
    expect(h.assignments()).toHaveLength(1);
    expect(h.summary()).toMatchObject({ count: 0, displayedCount: 0 });
    expect(h.warn).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("reports an automatic course request failure without a retry loop or a false assignment success", async () => {
    const h = await setup([now + 1_000]);
    h.fetchMock.mockResolvedValueOnce(
      h.response(
        {},
        "https://canvas.ssu.ac.kr/learningx/api/v1/learn_activities/courses",
        503,
      ),
    );
    await vi.advanceTimersByTimeAsync(1_000);
    expect(h.assignments()).toHaveLength(1);
    expect(h.warn).toHaveBeenCalledExactlyOnceWith(
      "[ssu-lms-helper]",
      "COURSES",
      "REQUEST_FAILED",
    );
    expect(
      h.info.mock.calls.filter((call) => call[1] === "ASSIGNMENTS"),
    ).toHaveLength(1);
    expect(vi.getTimerCount()).toBe(0);
  });
});
