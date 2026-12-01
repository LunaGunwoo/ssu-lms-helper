// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
vi.mock("../src/lms/client", async (original) => ({
  ...(await original<typeof import("../src/lms/client")>()),
  requestTrashCollection: vi.fn(),
  requestPersonalFileJson: vi.fn(),
  requestPlannerArchive: vi.fn(),
  requestPlannerArchiveBody: vi.fn(),
  requestPlannerArchiveBucket: vi.fn(),
  requestPlannerArchiveRecord: vi.fn(),
  claimPlannerArchive: vi.fn(),
  releasePlannerArchive: vi.fn(),
  deleteExpiredArchive: vi.fn(),
  getJsonPage: vi.fn(),
  patchPlannerNote: vi.fn(),
}));
vi.mock("../src/lms/current-user", () => ({ getCurrentUser: vi.fn() }));
import {
  startTrash,
  trashExpiry,
  trashDays,
  archiveSchema,
  summarizeArchive,
  type LegacyArchiveCache,
  type TrashReport,
} from "../src/lms/trash";
import { getCurrentUser } from "../src/lms/current-user";
import {
  requestTrashCollection,
  requestPlannerArchive,
  requestPlannerArchiveBody,
  requestPlannerArchiveBucket,
  requestPlannerArchiveRecord,
  claimPlannerArchive,
  releasePlannerArchive,
  requestPersonalFileJson,
  deleteExpiredArchive,
  getJsonPage,
  patchPlannerNote,
  LmsRequestError,
} from "../src/lms/client";
import { sourceKey } from "../src/personal/model";
const user = { id: "42", loginId: "fixture" },
  mutationId = "00000000-0000-4000-8000-000000000001",
  key = sourceKey("planner:1");
let lifecycle: Record<string, unknown>,
  binding: unknown,
  claimed: boolean,
  manualRemoved: boolean,
  otherArchives: Record<string, unknown>,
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
  binding = undefined;
  claimed = false;
  manualRemoved = false;
  otherArchives = {};
  lifecycle = {
    schemaVersion: 1,
    mutationId,
    value: "deleted",
    updatedAt: "2026-10-15T10:00:00Z",
  };
  vi.mocked(getCurrentUser).mockResolvedValue(user);
  vi.mocked(requestPlannerArchiveBucket).mockResolvedValue(null);
  vi.mocked(requestTrashCollection).mockImplementation(async () => ({
    data: manualRemoved ? {} : { [key]: { lifecycle, binding } },
  }));
  vi.mocked(claimPlannerArchive).mockImplementation(async () => {
    if (claimed) throw new LmsRequestError("STORAGE_CONFLICT");
    claimed = true;
  });
  vi.mocked(releasePlannerArchive).mockImplementation(async () => { claimed = false; });
  vi.mocked(requestPlannerArchive).mockImplementation(
    async (requestedKey, area, method, _signal, data) => {
      if (method === "PUT") {
        lifecycle = data as Record<string, unknown>;
        return { data };
      }
      if (area === "manual") {
        if (manualRemoved) return null;
        const snapshot = { lifecycle, binding, ...(claimed ? { claims: { [mutationId]: { claimed: true } } } : {}) };
        if (method === "DELETE") manualRemoved = true;
        return { data: snapshot };
      }
      if (area === "archives") {
        const stored = requestedKey === key ? archive : otherArchives[requestedKey];
        return stored ? { data: stored } : null;
      }
      return { data: lifecycle };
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
    const data = archive;
    archive = null;
    return { data };
  });
});
afterEach(() => {
  controller.abort();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});
async function run(legacyRecords?: LegacyArchiveCache) {
  const fatal = vi.fn();
  const api = startTrash(
    user,
    controller.signal,
    (report) => {
      latest = report;
    },
    fatal,
    legacyRecords,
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
it("retries expired split body cleanup before removing its archive header", async () => {
  archive = { ...snapshot, schemaVersion: 2, value: { ...snapshot.value, details: null } };
  const body = { userId: user.id, mutationId, details: "Archived body" };
  vi.mocked(requestPlannerArchiveBody)
    .mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValueOnce({ data: body })
    .mockResolvedValueOnce({ data: body });
  const { api } = await run();
  expect(latest.pending).toBe(1);
  expect(deleteExpiredArchive).not.toHaveBeenCalled();
  expect(lifecycle.value).toBe("expired");
  await api.refresh();
  expect(requestPlannerArchiveBody).toHaveBeenLastCalledWith(key, mutationId, "DELETE", controller.signal);
  expect(deleteExpiredArchive).toHaveBeenCalledOnce();
  expect(latest.pending).toBe(0);
  expect(archive).toBeNull();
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
it.each(["expired", "active"] as const)("retries an existing scoped cleanup from %s", async (value) => {
  const record = archiveSchema.parse({ ...snapshot, schemaVersion: 3 });
  lifecycle = { ...lifecycle, value, archive: summarizeArchive(record) };
  const request = vi.mocked(requestPlannerArchiveRecord);
  request.mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce({ data: record });
  const { api } = await run();
  expect(latest.items).toEqual([]);
  expect(latest.pending).toBe(1);
  expect(lifecycle).toHaveProperty("archive");
  expect(request).toHaveBeenNthCalledWith(1, "archive_records", key, mutationId, "DELETE", controller.signal);
  expect(request).toHaveBeenNthCalledWith(2, "archive_records", key, mutationId, "GET", controller.signal);

  // Canvas applied this DELETE but the response was lost.
  request.mockRejectedValueOnce(new Error("lost")).mockResolvedValueOnce(null);
  await api.refresh();
  expect(lifecycle).toMatchObject({ value, archiveCleaned: true });
  expect(lifecycle).not.toHaveProperty("archive");
  expect(latest.pending).toBe(0);
  await api.refresh();
  expect(request).toHaveBeenCalledTimes(4);
  expect(deleteExpiredArchive).not.toHaveBeenCalled();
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

function stagePermanentDeletion(details = "Memo") {
  const record = archiveSchema.parse({
    ...snapshot, schemaVersion: 3, value: { ...snapshot.value, details },
  });
  lifecycle = { ...lifecycle, updatedAt: "2026-11-12T00:00:00Z", archive: summarizeArchive(record) };
  archive = record;
  vi.mocked(requestPlannerArchiveBucket).mockImplementation(async () =>
    archive ? { data: { [mutationId]: archive } } : null);
  let original = {
    id: 1, user_id: 42, title: "Fixture", details, course_id: 7 as number | null,
    todo_date: "2026-12-01T00:00:00Z", workflow_state: "deleted",
  };
  vi.mocked(getJsonPage).mockImplementation(async path => {
    const url = new URL(path, "https://canvas.ssu.ac.kr");
    return { url: url.href, link: null, data: url.pathname === "/api/v1/planner_notes/1" ? original : [] };
  });
  vi.mocked(patchPlannerNote).mockImplementation(async (_id, input) => {
    original = { ...original, title: input.title!, details: input.details!, todo_date: input.todoDate!, course_id: null };
    return original;
  });
  vi.mocked(requestPlannerArchiveRecord).mockImplementation(async (_area, _key, _mutation, method) => {
    const data = archive;
    if (method === "DELETE") {
      expect(original).toMatchObject({ title: "삭제된 개인 할 일", details: "", course_id: null });
      archive = null;
    }
    return data ? { data } : null;
  });
}

it.each(["manual", "expiry"] as const)("%s erases the current archive, Planner contents and manual metadata", async trigger => {
  stagePermanentDeletion();
  const { api } = await run();
  expect(latest.items).toHaveLength(1);
  if (trigger === "manual") {
    expect(await api.permanent("planner:1", mutationId)).toBe("done");
  } else {
    const deadline = Date.parse(latest.items[0]!.expiresAt);
    vi.setSystemTime(deadline - 1);
    await api.refresh();
    expect(latest.items).toHaveLength(1);
    expect(claimPlannerArchive).not.toHaveBeenCalled();
    expect(patchPlannerNote).not.toHaveBeenCalled();
    vi.setSystemTime(deadline);
    await api.refresh();
  }
  expect(latest.items).toEqual([]);
  expect(patchPlannerNote).toHaveBeenCalledOnce();
  expect(archive).toBeNull();
  expect(manualRemoved).toBe(true);
  expect(requestPlannerArchive).toHaveBeenCalledWith(key, "manual", "DELETE", controller.signal);
  expect(lifecycle).not.toHaveProperty("archiveCleaned");
  expect(vi.mocked(requestPlannerArchiveRecord).mock.calls.every(([, requestedKey, requestedMutation]) =>
    requestedKey === key && requestedMutation === mutationId)).toBe(true);
});

it.each(["manual", "expiry"] as const)("%s retains the archive until erasure is verified, then resumes", async trigger => {
  stagePermanentDeletion();
  const write = vi.mocked(patchPlannerNote).getMockImplementation()!;
  vi.mocked(patchPlannerNote).mockResolvedValue({ result: "silently ignored" });
  const { api } = await run();
  if (trigger === "manual") {
    expect(await api.permanent("planner:1", mutationId)).toBe("pending");
  } else {
    vi.setSystemTime(Date.parse(latest.items[0]!.expiresAt));
    await api.refresh();
  }
  await vi.waitFor(() => expect(latest.purgePending).toBe(1));
  expect(latest.items).toEqual([]);
  expect(lifecycle).toMatchObject({ value: "purging", purge: { noteId: "1" } });
  expect(lifecycle).not.toHaveProperty("archive");
  expect(archive).not.toBeNull();
  expect(manualRemoved).toBe(false);
  vi.mocked(patchPlannerNote).mockImplementation(write);
  await vi.waitFor(async () => {
    await api.refresh();
    expect(manualRemoved).toBe(true);
  });
  expect(archive).toBeNull();
  expect(latest.purgePending).toBeUndefined();
  expect(claimPlannerArchive).toHaveBeenCalledOnce();
});

it("confirms a lost purging-state response before erasing the original", async () => {
  stagePermanentDeletion();
  const request = vi.mocked(requestPlannerArchive);
  const handle = request.getMockImplementation()!;
  request.mockImplementation(async (...args) => {
    const result = await handle(...args);
    if (args[1] === "lifecycle" && args[2] === "PUT") throw new Error("lost response");
    return result;
  });
  const { api } = await run();
  expect(await api.permanent("planner:1", mutationId)).toBe("done");
  expect(request.mock.calls.filter(([, area, method]) => area === "lifecycle" && method === "PUT")).toHaveLength(1);
  expect(manualRemoved).toBe(true);
});

it("rejects stale confirmations and leaves an archive held by a restore untouched on expiry", async () => {
  stagePermanentDeletion();
  claimed = true;
  const { api } = await run();
  expect(await api.permanent("planner:1", "00000000-0000-4000-8000-000000000002")).toBe("failed");
  expect(claimPlannerArchive).not.toHaveBeenCalled();
  expect(await api.permanent("planner:1", mutationId)).toBe("failed");
  expect(claimPlannerArchive).toHaveBeenCalledOnce();
  vi.setSystemTime(Date.parse(latest.items[0]!.expiresAt));
  await vi.waitFor(async () => {
    if (latest.purgePending !== 1) await api.refresh();
    expect(latest.purgePending).toBe(1);
  });
  expect(claimPlannerArchive).toHaveBeenCalledTimes(2);
  expect(releasePlannerArchive).not.toHaveBeenCalled();
  expect(patchPlannerNote).not.toHaveBeenCalled();
  expect(lifecycle.value).toBe("deleted");
  expect(archive).not.toBeNull();
  expect(manualRemoved).toBe(false);
});

it("does not report erasure when the same archived entity has another stored generation", async () => {
  stagePermanentDeletion();
  const other = "00000000-0000-4000-8000-000000000002";
  vi.mocked(requestPlannerArchiveBucket).mockResolvedValue({ data: { [other]: snapshot } });
  const { api } = await run();
  expect(await api.permanent("planner:1", mutationId)).toBe("pending");
  expect(manualRemoved).toBe(false);
  expect(vi.mocked(requestPlannerArchiveRecord).mock.calls.some(([, , id]) => id === other)).toBe(false);
  expect(patchPlannerNote).not.toHaveBeenCalled();
  expect(archive).not.toBeNull();
});

it.each([["manual", false], ["manual", true], ["expiry", false], ["expiry", true]] as const)(
  "%s only erases its own unreferenced memo file (shared=%s)", async (trigger, shared) => {
  const folder = "5543deab-b940-4208-82b5-428bf33c1000";
  const download = "https://canvas.ssu.ac.kr/files/21/download";
  const details = `메모 파일: ${download}#ssu-lms-helper-memo=${folder}`;
  stagePermanentDeletion(details);
  const fallback = vi.mocked(getJsonPage).getMockImplementation()!;
  let files = [
    { id: 21, folder_id: 10, display_name: "memo-00000000-0000-4000-8000-000000000001.md", size: 15 },
    { id: 22, folder_id: 10, display_name: "memo-00000000-0000-4000-8000-000000000002.md", size: 20 },
  ];
  vi.mocked(getJsonPage).mockImplementation(async (path, ...args) => {
    const url = new URL(path, "https://canvas.ssu.ac.kr");
    if (url.pathname.endsWith(folder)) return { url: url.href, link: null, data: [
      { id: 10, context_id: "42", context_type: "User", full_name: `my files/ssu-lms-helper/todos/${folder}` },
    ] };
    if (url.pathname === "/api/v1/folders/10/files") return { url: url.href, link: null, data: files };
    if (url.pathname === "/api/v1/planner_notes" && shared) return { url: url.href, link: null, data: [
      { id: 2, user_id: 42, title: "Other note", details, todo_date: null, workflow_state: "active" },
    ] };
    return fallback(path, ...args);
  });
  vi.mocked(requestPersonalFileJson).mockImplementation(async request => {
    expect(request).toEqual({ deleteId: "21" });
    files = files.filter(file => file.id !== 21);
    return { id: 21 };
  });
  const fetchDownload = vi.fn(async () => {
    const response = new Response(null, { status: 404 });
    Object.defineProperty(response, "url", { value: download });
    return response;
  });
  vi.stubGlobal("fetch", fetchDownload);
  const { api } = await run();
  if (trigger === "manual") {
    expect(await api.permanent("planner:1", mutationId)).toBe(shared ? "pending" : "done");
  } else {
    vi.setSystemTime(Date.parse(latest.items[0]!.expiresAt));
    await api.refresh();
    expect(latest.purgePending).toBe(shared ? 1 : undefined);
  }
  expect(files.map(file => file.id)).toEqual(shared ? [21, 22] : [22]);
  expect(fetchDownload).toHaveBeenCalledTimes(shared ? 0 : 1);
  expect(manualRemoved).toBe(!shared);
  expect(archive === null).toBe(!shared);
});

it("finishes previously expired file cleanup without removing referenced siblings", async () => {
  const folder = "5543deab-b940-4208-82b5-428bf33c1000";
  const details = (id: number) => `메모 파일: https://canvas.ssu.ac.kr/files/${id}/download#ssu-lms-helper-memo=${folder}`;
  const record = archiveSchema.parse({ ...snapshot, schemaVersion: 3, value: { ...snapshot.value, details: details(21) } });
  lifecycle = { ...lifecycle, value: "expired", archive: summarizeArchive(record) };
  const note = { user_id: "42", title: "Fixture", todo_date: null };
  const files = [
    { id: 21, folder_id: 10, display_name: "memo-00000000-0000-4000-8000-000000000001.md", size: 15 },
    { id: 22, folder_id: 10, display_name: "memo-00000000-0000-4000-8000-000000000002.md", size: 20 },
    { id: 23, folder_id: 10, display_name: "my-other-file.md", size: 50 },
  ];
  vi.mocked(getJsonPage).mockImplementation(async path => {
    const url = new URL(path, "https://canvas.ssu.ac.kr");
    const data = url.pathname.endsWith(folder)
      ? [{ id: 10, context_id: "42", context_type: "User", full_name: `my files/ssu-lms-helper/todos/${folder}` }]
      : url.pathname === "/api/v1/folders/10/files" ? files
      : url.pathname === "/api/v1/planner_notes"
        ? [{ ...note, id: "2", workflow_state: "active", details: details(22) }]
        : { ...note, id: "1", workflow_state: "deleted" };
    return { url: url.href, link: null, data };
  });
  vi.mocked(requestPersonalFileJson).mockResolvedValue({ id: 21 });
  vi.mocked(requestPlannerArchiveRecord).mockResolvedValue({ data: record });
  vi.setSystemTime(new Date("2026-10-30T00:00:00Z"));
  const { api } = await run();
  expect(latest.items).toHaveLength(1);
  expect(requestPersonalFileJson).not.toHaveBeenCalled();

  vi.setSystemTime(new Date("2026-11-15T00:00:00Z"));
  await api.refresh();
  expect(requestPersonalFileJson).toHaveBeenCalledExactlyOnceWith({ deleteId: "21" }, controller.signal);
  expect(lifecycle).toMatchObject({ value: "expired", archiveCleaned: true });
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
  archive = make("1", "Newer");
  otherArchives[sourceKey("planner:2")] = make("2", "Older");
  vi.mocked(requestTrashCollection).mockImplementation(async () => ({
    data: {
      [sourceKey("planner:2")]: { lifecycle: older },
      [key]: { lifecycle: newer },
    },
  }));
  const legacyRecords: LegacyArchiveCache = new Map();
  const { api } = await run(legacyRecords);
  expect(latest.items.map((i) => i.title)).toEqual(["Newer", "Older"]);
  expect(latest.items[0]?.deletedAt).toBe(newer.deletedAt);
  expect(deleteExpiredArchive).not.toHaveBeenCalled();
  const reads = vi.mocked(requestPlannerArchive).mock.calls.length;
  await api.refresh();
  expect(latest.items).toHaveLength(2);
  await run(legacyRecords);
  expect(latest.items).toHaveLength(2);
  expect(requestPlannerArchive).toHaveBeenCalledTimes(reads);
});

it("keeps an unresolved restore past expiry without purging its archive", async () => {
  const restoreId="00000000-0000-4000-8000-000000000099";
  lifecycle={...lifecycle,value:"restoring",mutationId:restoreId};
  binding={schemaVersion:1,mutationId:restoreId,updatedAt:new Date().toISOString(),value:{entityId:"planner:1",plannerNoteId:null,previousPlannerNoteId:"1",archiveMutationId:mutationId,stage:"restoring"}};
  await run();expect(latest.items).toHaveLength(1);expect(latest.items[0]?.restoring).toBe(true);expect(deleteExpiredArchive).not.toHaveBeenCalled();
});

it("applies confirmed mutations without HTTP and discards a stale refresh", async () => {
  lifecycle.updatedAt="2026-11-15T00:00:00Z";
  const {api}=await run();
  let release!:()=>void;const gate=new Promise<void>(resolve=>{release=resolve;});
  vi.mocked(requestTrashCollection).mockImplementation(async ()=>{await gate;return {data:{[key]:{lifecycle}}};});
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
