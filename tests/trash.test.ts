// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
vi.mock("../src/lms/client", async (original) => ({
  ...(await original<typeof import("../src/lms/client")>()),
  requestTrashCollection: vi.fn(),
  requestPlannerArchive: vi.fn(),
  deleteExpiredArchive: vi.fn(),
  getJsonPage: vi.fn(),
}));
vi.mock("../src/lms/current-user", () => ({ getCurrentUser: vi.fn() }));
import {
  startTrash,
  trashExpiry,
  trashDays,
  type TrashReport,
} from "../src/lms/trash";
import { getCurrentUser } from "../src/lms/current-user";
import {
  requestTrashCollection,
  requestPlannerArchive,
  deleteExpiredArchive,
  getJsonPage,
} from "../src/lms/client";
import { sourceKey } from "../src/personal/model";
const user = { id: "42", loginId: "fixture" },
  mutationId = "00000000-0000-4000-8000-000000000001",
  key = sourceKey("planner:1");
let lifecycle: Record<string, unknown>,
  archive: unknown,
  controller: AbortController,
  latest: TrashReport;
const snapshot = {
  schemaVersion: 1,
  mutationId,
  updatedAt: "2026-10-15T10:00:00Z",
  value: {
    entityId: "planner:1",
    id: "1",
    userId: "42",
    title: "Fixture",
    details: "Memo",
    courseId: null,
    markedComplete: true,
    due: { kind: "known", at: "2026-12-01T00:00:00Z" },
  },
};
beforeEach(() => {
  vi.resetAllMocks();
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-11-15T00:00:00Z"));
  controller = new AbortController();
  latest = { status: "loading", items: [], pending: 0 };
  archive = snapshot;
  lifecycle = {
    schemaVersion: 1,
    mutationId,
    value: "deleted",
    updatedAt: "2026-10-15T10:00:00Z",
  };
  vi.mocked(getCurrentUser).mockResolvedValue(user);
  vi.mocked(requestTrashCollection).mockImplementation(async (area) => ({
    data: area === "archives" ? { [key]: archive } : { [key]: { lifecycle } },
  }));
  vi.mocked(requestPlannerArchive).mockImplementation(
    async (_key, area, method, _signal, data) => {
      if (method === "PUT") {
        lifecycle = data as Record<string, unknown>;
        return { data };
      }
      if (area === "binding") return null;
      return area === "archives"
        ? archive === null
          ? null
          : { data: archive }
        : { data: lifecycle };
    },
  );
  vi.mocked(getJsonPage).mockResolvedValue({
    url: "https://canvas.ssu.ac.kr/api/v1/planner_notes/1",
    link: null,
    data: {
      id: "1",
      user_id: "42",
      title: "Fixture",
      details: "",
      todo_date: null,
      course_id: null,
      workflow_state: "deleted",
    },
  });
  vi.mocked(deleteExpiredArchive).mockImplementation(async () => {
    archive = null;
    return { data: snapshot };
  });
});
afterEach(() => {
  controller.abort();
  vi.useRealTimers();
});
async function run() {
  const fatal = vi.fn();
  const api = startTrash(
    user,
    controller.signal,
    (report) => {
      latest = report;
    },
    fatal,
  );
  await vi.waitFor(() => expect(latest?.status).not.toBe("loading"));
  return { api, fatal };
}
it("uses Korea calendar midnight across month/year and leap boundaries with ceiling days", () => {
  expect(trashExpiry("2026-11-15T10:35:00Z")).toBe("2026-12-14T15:00:00.000Z");
  expect(trashExpiry("2027-12-15T00:00:00Z")).toBe("2028-01-13T15:00:00.000Z");
  expect(trashExpiry("2028-02-01T00:00:00Z")).toBe("2028-03-01T15:00:00.000Z");
  expect(
    trashDays("2026-12-14T15:00:00Z", Date.parse("2026-11-15T10:35:00Z")),
  ).toBe("30일 남음");
});
it("purges only expired matching records and retains an expired marker", async () => {
  await run();
  expect(latest.items).toEqual([]);
  expect(latest.pending).toBe(0);
  expect(deleteExpiredArchive).toHaveBeenCalledExactlyOnceWith(
    key,
    expect.any(AbortSignal),
  );
  expect(lifecycle.value).toBe("expired");
});
it.each(["active", "deleting", "restoring"])(
  "does not show or purge %s records",
  async (value) => {
    lifecycle.value = value;
    await run();
    expect(latest.items).toEqual([]);
    expect(deleteExpiredArchive).not.toHaveBeenCalled();
  },
);
it("keeps future records until midnight and closes them on expiry without changing the deadline", async () => {
  lifecycle.updatedAt = "2026-11-01T00:00:00Z";
  await run();
  expect(latest.items).toHaveLength(1);
  expect(deleteExpiredArchive).not.toHaveBeenCalled();
  vi.setSystemTime(new Date("2026-11-30T15:00:00Z"));
  await vi.advanceTimersByTimeAsync(120000);
  expect(latest.items).toEqual([]);
  expect(deleteExpiredArchive).toHaveBeenCalledOnce();
});
it("retains remote content and reports pending when cleanup fails", async () => {
  vi.mocked(deleteExpiredArchive).mockRejectedValue(new Error("offline"));
  await run();
  expect(latest.pending).toBe(1);
  expect(archive).not.toBeNull();
  expect(latest.items).toEqual([]);
});
it("confirms a lost DELETE response by GET and does not delete twice", async () => {
  vi.mocked(deleteExpiredArchive).mockImplementation(async () => {
    archive = null;
    throw new Error("lost");
  });
  await run();
  expect(latest.pending).toBe(0);
  expect(deleteExpiredArchive).toHaveBeenCalledOnce();
});
it("does not purge when the original note is active or a lifecycle changed", async () => {
  vi.mocked(getJsonPage).mockResolvedValueOnce({
    url: "https://canvas.ssu.ac.kr/api/v1/planner_notes/1",
    link: null,
    data: {
      id: "1",
      user_id: "42",
      title: "Fixture",
      todo_date: null,
      workflow_state: "active",
    },
  });
  await run();
  expect(latest.pending).toBe(1);
  expect(deleteExpiredArchive).not.toHaveBeenCalled();
});
it("keeps prior data on fetch failure", async () => {
  lifecycle.updatedAt = "2026-11-01T00:00:00Z";
  const { api } = await run();
  expect(latest.items).toHaveLength(1);
  vi.mocked(requestTrashCollection).mockRejectedValue(new Error("offline"));
  await api.refresh();
  expect(latest.status).toBe("failed");
  expect(latest.items).toHaveLength(1);
  expect(deleteExpiredArchive).not.toHaveBeenCalled();
});
it("skips mismatched task keys and stops on account changes without deleting", async () => {
  archive = {
    ...snapshot,
    value: { ...snapshot.value, entityId: "planner:2" },
  };
  const { api, fatal } = await run();
  expect(latest.status).toBe("partial");
  expect(deleteExpiredArchive).not.toHaveBeenCalled();
  vi.mocked(getCurrentUser).mockResolvedValue({ ...user, id: "99" });
  await api.refresh();
  expect(fatal).toHaveBeenCalledOnce();
});
it("preserves pinned deadlines and sorts longest retention first", async () => {
  const make = (id: string, title: string) => ({
    ...snapshot,
    value: { ...snapshot.value, entityId: `planner:${id}`, id, title },
  });
  const newer = {
    ...lifecycle,
    deletedAt: "2026-11-10T10:00:00Z",
    expiresAt: trashExpiry("2026-11-10T10:00:00Z"),
    updatedAt: "2026-11-15T00:00:00Z",
  };
  const older = { ...lifecycle, updatedAt: "2026-11-01T00:00:00Z" };
  vi.mocked(requestTrashCollection).mockImplementation(async (area) => ({
    data:
      area === "archives"
        ? {
            [sourceKey("planner:2")]: make("2", "Older"),
            [key]: make("1", "Newer"),
          }
        : {
            [sourceKey("planner:2")]: { lifecycle: older },
            [key]: { lifecycle: newer },
          },
  }));
  await run();
  expect(latest.items.map((i) => i.title)).toEqual(["Newer", "Older"]);
  expect(latest.items[0]?.deletedAt).toBe(newer.deletedAt);
  expect(deleteExpiredArchive).not.toHaveBeenCalled();
});

it("keeps an unresolved restore past expiry without purging its archive", async () => {
  const restoreId="00000000-0000-4000-8000-000000000099";
  lifecycle={...lifecycle,value:"restoring",mutationId:restoreId};
  const binding={schemaVersion:1,mutationId:restoreId,updatedAt:new Date().toISOString(),value:{entityId:"planner:1",plannerNoteId:null,previousPlannerNoteId:"1",archiveMutationId:mutationId,stage:"restoring"}};
  vi.mocked(requestTrashCollection).mockImplementation(async area=>({data:area==="archives"?{[key]:archive}:{[key]:{lifecycle,binding}}}));
  await run();expect(latest.items).toHaveLength(1);expect(latest.items[0]?.restoring).toBe(true);expect(deleteExpiredArchive).not.toHaveBeenCalled();
});

it("applies confirmed mutations without HTTP and discards a stale refresh", async () => {
  lifecycle.updatedAt="2026-11-15T00:00:00Z";
  const {api}=await run();
  let release!:()=>void;const gate=new Promise<void>(resolve=>{release=resolve;});
  vi.mocked(requestTrashCollection).mockImplementation(async area=>{await gate;return {data:area==="archives"?{[key]:snapshot}:{[key]:{lifecycle}}};});
  const reading=api.refresh();
  api.removeRestored("planner:1");
  expect(latest.items).toEqual([]);
  release();await reading;
  expect(latest.items).toEqual([]);
  const count=vi.mocked(requestTrashCollection).mock.calls.length;
  api.acceptDeleted(snapshot,lifecycle);
  expect(latest.items.map(i=>i.id)).toEqual(["1"]);
  expect(vi.mocked(requestTrashCollection)).toHaveBeenCalledTimes(count);
});
