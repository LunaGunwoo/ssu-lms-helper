import { afterEach, beforeEach, expect, it, vi } from "vitest";
const storage = vi.hoisted(() => ({
  get: vi.fn(),
  set: vi.fn(),
  remove: vi.fn(),
}));
vi.mock("wxt/browser", () => ({ browser: { storage: { local: storage } } }));
vi.mock("../src/lms/client", async (original) => ({
  ...(await original<typeof import("../src/lms/client")>()),
  getJsonPage: vi.fn(),
  requestTrashCollection: vi.fn(async () => null),
  requestPlannerArchive: vi.fn(),
  requestPlannerArchiveRecord: vi.fn(),
  requestPlannerDeletion: vi.fn(),
}));
vi.mock("../src/lms/current-user", () => ({ getCurrentUser: vi.fn() }));
vi.mock("../src/lms/planner", async (original) => ({
  ...(await original<typeof import("../src/lms/planner")>()),
  getPlannerNotes: vi.fn(),
  readNoteCompletion: vi.fn(),
}));
import {
  requestTrashCollection,
  getJsonPage,
  requestPlannerArchive,
  requestPlannerArchiveRecord,
  requestPlannerDeletion,
  LmsRequestError,
} from "../src/lms/client";
import { getCurrentUser } from "../src/lms/current-user";
import { getPlannerNotes, readNoteCompletion } from "../src/lms/planner";
import { startPlannerDeletion } from "../src/lms/planner-delete";
import type { EditState } from "../src/lms/planner-edit";
const user = { id: "42", loginId: "fixture" };
const wire = {
  id: "1",
  user_id: "42",
  title: "Fixture",
  details: "Memo",
  course_id: null,
  todo_date: "2026-11-15T14:59:31Z",
  workflow_state: "active",
};
const owner = { acquire: vi.fn(), release: vi.fn(), removeContent: vi.fn() },
  fatal = vi.fn();
let controller: AbortController,
  records: Record<string, unknown>,
  lifecycle: unknown,
  failPublish: boolean,
  archives: Map<string, unknown>,
  states: Record<string, EditState>,
  deleted: boolean;
const start = () =>
  startPlannerDeletion(
    user,
    controller.signal,
    (next) => {
      states = next;
    },
    owner,
    fatal,
  );
beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(requestTrashCollection).mockResolvedValue(null);
  controller = new AbortController();
  records = {};
  lifecycle = null;
  failPublish = false;
  archives = new Map();
  states = {};
  deleted = false;
  storage.get.mockImplementation(async () => ({ ...records }));
  storage.set.mockImplementation(async (data) => {
    Object.assign(records, data);
  });
  storage.remove.mockImplementation(async (key) => {
    delete records[key];
  });
  vi.mocked(getCurrentUser).mockResolvedValue(user);
  vi.mocked(getJsonPage).mockImplementation(async (path) => ({
    url: "https://canvas.ssu.ac.kr" + path,
    link: null,
    data: { ...wire, workflow_state: deleted ? "deleted" : "active" },
  }));
  vi.mocked(getPlannerNotes).mockResolvedValue({
    items: [
      {
        id: "1",
        userId: "42",
        title: "Fixture",
        details: "Memo",
        courseId: null,
        due: { kind: "known", at: wire.todo_date },
        workflowState: "active",
        markedComplete: true,
        override: { id: "2", dismissed: true },
      },
    ],
    invalidItems: 0,
    invalidOverrides: 0,
  });
  vi.mocked(readNoteCompletion).mockImplementation(async (user,id,signal) => {const result = await getPlannerNotes(user,signal); const item = result.items.find(n=>n.id===id); if (!item || item.markedComplete === null) throw new Error("missing"); return {...item,markedComplete:item.markedComplete};});
  vi.mocked(requestPlannerArchive).mockImplementation(async (_key, area, method, _signal, data) => {
    if (method === "PUT") {
      if (failPublish && (data as { value: string }).value === "deleted") throw new Error("offline");
      lifecycle = data;
    }
    if (area === "manual") return lifecycle ? { data: { lifecycle } } : null;
    return area === "lifecycle" && lifecycle ? { data: lifecycle } : null;
  });
  vi.mocked(requestPlannerArchiveRecord).mockImplementation(async (_area, _key, mutationId, method, _signal, data) => {
    if (method === "PUT") archives.set(mutationId, data);
    const stored = archives.get(mutationId);
    if (method === "DELETE") archives.delete(mutationId);
    return stored ? { data: stored } : null;
  });
  vi.mocked(requestPlannerDeletion).mockImplementation(async () => {
    deleted = true;
    return { ...wire, workflow_state: "deleted" };
  });
});
afterEach(() => controller.abort());
it("archives fresh content and completion before deleting, then confirms lifecycle", async () => {
  expect(await start().remove("1")).toBe(true);
  const calls = vi.mocked(requestPlannerArchive).mock.calls;
  expect(calls.filter((c) => c[2] === "PUT").map((c) => c[1])).toEqual([
    "lifecycle",
    "lifecycle",
  ]);
  const writes = vi.mocked(requestPlannerArchiveRecord).mock.calls;
  expect(writes).toHaveLength(1);
  expect(writes[0]![0]).toBe("archive_records");
  expect(writes[0]![5]).toMatchObject({
    schemaVersion: 3,
    value: {
      id: "1",
      title: "Fixture",
      markedComplete: true,
      details: "Memo",
      due: { at: new Date(wire.todo_date).toISOString() },
    },
  });
  expect(
    vi.mocked(requestPlannerArchiveRecord).mock.invocationCallOrder[0],
  ).toBeLessThan(
    vi.mocked(requestPlannerDeletion).mock.invocationCallOrder[0]!,
  );
  expect(owner.removeContent).toHaveBeenCalledWith("1");
  expect(records).toEqual({});
  expect(owner.release).toHaveBeenCalledWith("1");
});
it.each(["local", "archive", "lifecycle", "unknown"] as const)(
  "does not DELETE when preparation fails: %s",
  async (mode) => {
    if (mode === "local") storage.set.mockRejectedValueOnce(new Error("disk"));
    if (mode === "archive")
      vi.mocked(requestPlannerArchiveRecord).mockRejectedValueOnce(
        new Error("offline"),
      );
    if (mode === "lifecycle")
      vi.mocked(requestPlannerArchive).mockResolvedValueOnce(null).mockResolvedValueOnce({ data: {} });
    if (mode === "unknown")
      vi.mocked(getPlannerNotes).mockResolvedValueOnce({
        items: [],
        invalidItems: 1,
        invalidOverrides: 0,
      });
    expect(await start().remove("1")).toBe(false);
    expect(requestPlannerDeletion).not.toHaveBeenCalled();
    expect(owner.removeContent).not.toHaveBeenCalled();
  },
);
it("reconciles a lost DELETE response without repeating DELETE", async () => {
  vi.mocked(requestPlannerDeletion).mockImplementationOnce(async () => {
    deleted = true;
    throw new Error("lost");
  });
  expect(await start().remove("1")).toBe(true);
  expect(requestPlannerDeletion).toHaveBeenCalledOnce();
  expect(records).toEqual({});
});
it("restores uncertain requests with reads only and permits explicit retry when active", async () => {
  vi.mocked(requestPlannerDeletion).mockRejectedValueOnce(new Error("lost"));
  vi.mocked(getJsonPage)
    .mockImplementationOnce(async (path) => ({
      url: "https://canvas.ssu.ac.kr" + path,
      link: null,
      data: wire,
    }))
    .mockRejectedValueOnce(new Error("offline"));
  expect(await start().remove("1")).toBe(false);
  expect(states["1"]?.uncertain).toBe(true);
  const restored = start();
  expect(await restored.recheck("1")).toBe(false);
  expect(records).toEqual({});
  expect(archives.size).toBe(0);
  expect(lifecycle).toMatchObject({ value: "active", archiveCleaned: true });
  expect(lifecycle).not.toHaveProperty("archive");
  expect(requestPlannerDeletion).toHaveBeenCalledOnce();
  expect(await restored.remove("1")).toBe(true);
  expect(requestPlannerDeletion).toHaveBeenCalledTimes(2);
});
it("retries metadata only after deletion was confirmed", async () => {
  failPublish = true;
  const api = start();
  expect(await api.remove("1")).toBe(false);
  expect(owner.removeContent).toHaveBeenCalledWith("1");
  failPublish = false;
  expect(await api.recheck("1")).toBe(true);
  expect(requestPlannerDeletion).toHaveBeenCalledOnce();
  expect(records).toEqual({});
});
it.each([false, true])("clears a confirmed delete journal only when the original and both remote records are gone (archive remains=%s)", async remaining => {
  storage.remove.mockRejectedValue(new Error("offline"));
  const api = start();
  expect(await api.remove("1")).toBe(false);
  expect(Object.keys(records)).toHaveLength(1);
  storage.remove.mockImplementation(async (key: string) => { delete records[key]; });
  lifecycle = null;
  if (!remaining) archives.clear();
  const remote = vi.mocked(requestPlannerArchive);
  remote.mockClear();
  expect(await api.recheck("1")).toBe(!remaining);
  expect(Object.keys(records)).toHaveLength(remaining ? 1 : 0);
  expect(requestPlannerDeletion).toHaveBeenCalledOnce();
  expect(remote.mock.calls.every(([, , method]) => method === "GET")).toBe(true);
});
it("does not treat forbidden access as deletion and rejects another owner", async () => {
  vi.mocked(getJsonPage).mockRejectedValueOnce(
    new LmsRequestError("AUTH_REQUIRED", 403),
  );
  expect(await start().remove("1")).toBe(false);
  expect(owner.removeContent).not.toHaveBeenCalled();
  vi.mocked(getJsonPage).mockResolvedValueOnce({
    url: "https://canvas.ssu.ac.kr/api/v1/planner_notes/1",
    link: null,
    data: { ...wire, user_id: "99" },
  });
  expect(await start().remove("1")).toBe(false);
  expect(fatal).toHaveBeenCalledOnce();
  expect(requestPlannerDeletion).not.toHaveBeenCalled();
});
it("ignores responses after account context exits", async () => {
  vi.mocked(requestPlannerDeletion).mockImplementationOnce(async () => {
    controller.abort();
    return { ...wire, workflow_state: "deleted" };
  });
  expect(await start().remove("1")).toBe(false);
  expect(owner.removeContent).not.toHaveBeenCalled();
  expect(Object.keys(records)).toHaveLength(1);
});

it("archives a restored note under its original stable entity on re-deletion", async () => {
  const binding = {schemaVersion:1,mutationId:"00000000-0000-4000-8000-000000000001",updatedAt:new Date().toISOString(),value:{entityId:"planner:9",plannerNoteId:"1",previousPlannerNoteId:"9",archiveMutationId:"00000000-0000-4000-8000-000000000002",stage:"active"}};
  vi.mocked(requestTrashCollection).mockResolvedValue({data:{["cGxhbm5lcjo5"]:{binding}}});
  expect(await start().remove("1")).toBe(true);
  const archive = vi.mocked(requestPlannerArchiveRecord).mock.calls.find(c => c[3] === "PUT")!;
  expect(archive[1]).toBe("cGxhbm5lcjo5");
  expect(archive[5]).toMatchObject({value:{entityId:"planner:9",id:"1"}});
});
