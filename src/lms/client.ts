import { z } from "zod";
import { isCanvasUrl } from "../messaging/ready";
let readPermit: ((signal: AbortSignal) => Promise<() => void>) | undefined;
export function setReadPermit(value: typeof readPermit) { readPermit = value; }

export const lmsIdSchema = z
  .union([z.int().positive(), z.string().regex(/^[1-9]\d*$/)])
  .transform(String);
type LmsErrorCode =
  | "AUTH_REQUIRED"
  | "INVALID_RESPONSE"
  | "REQUEST_FAILED"
  | "REQUEST_TIMEOUT"
  | "ACCOUNT_CHANGED"
  | "STORAGE_CONFLICT";

export class LmsRequestError extends Error {
  constructor(
    readonly code: LmsErrorCode,
    readonly status?: number,
    readonly reason?: "invalid-custom-scope",
  ) {
    super(code);
  }
}

function readToken(): string {
  const cookie = document.cookie
    .split(";")
    .map((part) => part.trim())
    .find((part) => part.startsWith("xn_api_token="));
  try {
    const token = decodeURIComponent(
      cookie?.slice("xn_api_token=".length) ?? "",
    );
    if (token.trim()) return token;
  } catch {
    /* Malformed cookie values require authentication again. */
  }
  throw new LmsRequestError("AUTH_REQUIRED");
}

export async function getLearningXJson(
  path: string,
  signal: AbortSignal,
): Promise<unknown> {
  for (let attempt = 0; ; attempt++) {
    signal.throwIfAborted();
    const token = readToken();
    try {
      return await getJson(path, signal, {
        Accept: "application/json",
        Authorization: `Bearer ${token}`,
      });
    } catch (error) {
      if (
        attempt === 0 &&
        error instanceof LmsRequestError &&
        error.status === 401
      )
        continue;
      throw error;
    }
  }
}

export async function getJson(
  path: string,
  signal: AbortSignal,
  headers?: Record<string, string>,
): Promise<unknown> {
  return (await getJsonPage(path, signal, headers)).data;
}

export async function getJsonPage(
  path: string,
  signal: AbortSignal,
  headers: Record<string, string> = {
    Accept: "application/json",
    "X-Requested-With": "XMLHttpRequest",
  },
): Promise<{ data: unknown; url: string; link: string | null }> {
  return requestJsonPage(path, signal, headers);
}

// Write entry points are restricted to personal records and planner-note overrides.
export async function requestProbeJson(
  id: string,
  method: "GET" | "PUT" | "DELETE",
  signal: AbortSignal,
  data?: unknown,
): Promise<unknown> {
  if (
    !z.uuid().safeParse(id).success ||
    !["GET", "PUT", "DELETE"].includes(method)
  )
    throw new LmsRequestError("INVALID_RESPONSE");
  const path = `/api/v1/users/self/custom_data/ssu_lms_todo/v1/probes/${id}?ns=app.ssu-lms-todo`;
  return requestCustomJson(path, method, signal, data);
}

export async function requestSourceJson(
  key: string | null,
  method: "GET" | "PUT",
  signal: AbortSignal,
  data?: unknown,
  wholeEntry = false,
): Promise<unknown> {
  if (
    (key !== null && !/^[A-Za-z0-9_-]{1,2000}$/.test(key)) ||
    (method === "PUT" && key === null)
  )
    throw new LmsRequestError("INVALID_RESPONSE");
  return requestCustomJson(
    `/api/v1/users/self/custom_data/ssu_lms_todo/v1/source${key === null ? "" : "/" + key + (wholeEntry ? "" : "/state")}?ns=app.ssu-lms-todo`,
    method,
    signal,
    data,
  );
}

export async function requestPlannerDeletion(
  id: string,
  signal: AbortSignal,
): Promise<unknown> {
  if (!lmsIdSchema.safeParse(id).success)
    throw new LmsRequestError("INVALID_RESPONSE");
  return (
    await requestJsonPage(
      `/api/v1/planner_notes/${id}`,
      signal,
      {
        Accept: "application/json",
        "X-Requested-With": "XMLHttpRequest",
        "X-CSRF-Token": csrfToken(),
      },
      { method: "DELETE" },
    )
  ).data;
}

export async function requestPlannerArchive(
  key: string,
  area: "archives" | "lifecycle" | "binding" | "manual",
  method: "GET" | "PUT" | "DELETE",
  signal: AbortSignal,
  data?: unknown,
): Promise<unknown> {
  if (
    !/^[A-Za-z0-9_-]{1,2000}$/.test(key) ||
    !["archives", "lifecycle", "binding", "manual"].includes(area) ||
    (method === "DELETE" && area !== "manual") ||
    !["GET", "PUT", "DELETE"].includes(method)
  )
    throw new LmsRequestError("INVALID_RESPONSE");
  return requestPlannerCustomJson(
    `/api/v1/users/self/custom_data/ssu_lms_todo/v1/${area === "archives" ? "archives/" + key : "manual/" + key + (area === "manual" ? "" : "/" + area)}?ns=app.ssu-lms-todo`,
    method,
    signal,
    data,
  );
}

export async function claimPlannerArchive(key: string, mutationId: string, signal: AbortSignal) {
  const path = archiveClaimPath(key, mutationId);
  const result = await requestCustomPage(path, "PUT", signal, { claimed: true });
  if (!z.object({ data: z.object({ claimed: z.literal(true) }) }).safeParse(result.data).success)
    throw new LmsRequestError("INVALID_RESPONSE");
  // Canvas returns 201 only for the writer that creates the leaf.
  if (result.status !== 201) throw new LmsRequestError("STORAGE_CONFLICT");
}

export async function releasePlannerArchive(key: string, mutationId: string, signal: AbortSignal) {
  const path = archiveClaimPath(key, mutationId);
  try {
    await requestPlannerCustomJson(path, "DELETE", signal);
  } catch (error) {
    if (error instanceof LmsRequestError && error.code === "AUTH_REQUIRED") throw error;
    if (await requestPlannerCustomJson(path, "GET", signal) !== null) throw error;
  }
}

function archiveClaimPath(key: string, mutationId: string) {
  if (!/^[A-Za-z0-9_-]{1,2000}$/.test(key) || !z.uuid().safeParse(mutationId).success)
    throw new LmsRequestError("INVALID_RESPONSE");
  return `/api/v1/users/self/custom_data/ssu_lms_todo/v1/manual/${key}/claims/${mutationId}?ns=app.ssu-lms-todo`;
}

export async function requestTrashCollection(
  area: "manual",
  signal: AbortSignal,
): Promise<unknown> {
  if (area !== "manual")
    throw new LmsRequestError("INVALID_RESPONSE");
  return requestPlannerCustomJson(
    `/api/v1/users/self/custom_data/ssu_lms_todo/v1/${area}?ns=app.ssu-lms-todo`,
    "GET",
    signal,
  );
}
export async function requestPlannerArchiveRecord(
  area: "archive_records" | "archive_bodies",
  key: string,
  mutationId: string,
  method: "GET" | "PUT" | "DELETE",
  signal: AbortSignal,
  data?: unknown,
): Promise<unknown> {
  if (
    !["archive_records", "archive_bodies"].includes(area) ||
    (area === "archive_bodies" && method === "PUT") ||
    !/^[A-Za-z0-9_-]{1,2000}$/.test(key) ||
    !z.uuid().safeParse(mutationId).success
  )
    throw new LmsRequestError("INVALID_RESPONSE");
  return requestPlannerCustomJson(
    `/api/v1/users/self/custom_data/ssu_lms_todo/v1/${area}/${key}/${mutationId}?ns=app.ssu-lms-todo`,
    method,
    signal,
    data,
  );
}

export function requestPlannerArchiveBucket(key: string, signal: AbortSignal) {
  if (!/^[A-Za-z0-9_-]{1,2000}$/.test(key))
    throw new LmsRequestError("INVALID_RESPONSE");
  return requestPlannerCustomJson(
    `/api/v1/users/self/custom_data/ssu_lms_todo/v1/archive_records/${key}?ns=app.ssu-lms-todo`,
    "GET", signal,
  );
}

export function requestPlannerArchiveBody(
  key: string,
  mutationId: string,
  method: "GET" | "DELETE",
  signal: AbortSignal,
) {
  return requestPlannerArchiveRecord("archive_bodies", key, mutationId, method, signal);
}
export async function deleteExpiredArchive(
  key: string,
  signal: AbortSignal,
): Promise<unknown> {
  if (!/^[A-Za-z0-9_-]{1,2000}$/.test(key))
    throw new LmsRequestError("INVALID_RESPONSE");
  return requestCustomJson(
    `/api/v1/users/self/custom_data/ssu_lms_todo/v1/archives/${key}?ns=app.ssu-lms-todo`,
    "DELETE",
    signal,
  );
}

async function requestPlannerCustomJson(
  path: string,
  method: "GET" | "PUT" | "DELETE",
  signal: AbortSignal,
  data?: unknown,
): Promise<unknown> {
  try {
    const result = await requestCustomJson(path, method, signal, data);
    if (method === "GET" && z.object({ data: z.null() }).safeParse(result).success)
      return null;
    return result;
  } catch (error) {
    if (method !== "GET" || !(error instanceof LmsRequestError) || error.reason !== "invalid-custom-scope")
      throw error;

    // Canvas prunes empty parents. The same error can also mean that a parent
    // is malformed, so confirm absence before treating it as a missing record.
    const [scope, query] = path.split("?", 2);
    if (!scope || !query) throw error;
    const index = scope.lastIndexOf("/");
    const parent = scope.slice(0, index);
    if (!parent.includes("/custom_data/ssu_lms_todo")) throw error;
    const response = await requestPlannerCustomJson(parent + "?" + query, "GET", signal);
    if (response === null) return null;
    const envelope = z.object({ data: z.record(z.string(), z.unknown()) }).safeParse(response);
    if (envelope.success && !Object.hasOwn(envelope.data.data, scope.slice(index + 1))) return null;
    throw error;
  }
}

function csrfToken(): string {
  try {
    const cookie = document.cookie
      .split(";")
      .map((part) => part.trim())
      .find((part) => part.startsWith("_csrf_token="));
    const token = decodeURIComponent(
      cookie?.slice("_csrf_token=".length) ?? "",
    );
    if (token.trim()) return token;
  } catch {
    /* A malformed token requires authentication again. */
  }
  throw new LmsRequestError("AUTH_REQUIRED");
}

export async function requestPersonalFileJson(
  operation: { name: string; size: number; parentFolderPath: string } | { deleteId: string } | { deleteFolderId: string },
  signal: AbortSignal,
): Promise<unknown> {
  const removal = "deleteId" in operation || "deleteFolderId" in operation;
  const id = "deleteId" in operation ? operation.deleteId : "deleteFolderId" in operation ? operation.deleteFolderId : null;
  if (removal && !lmsIdSchema.safeParse(id).success)
    throw new LmsRequestError("INVALID_RESPONSE");
  const path = removal
    ? `/api/v1/${"deleteId" in operation ? "files" : "folders"}/${id}`
    : "/api/v1/users/self/files";
  const body = removal ? undefined : JSON.stringify({
    name: operation.name,
    size: operation.size,
    content_type: "text/markdown",
    parent_folder_path: operation.parentFolderPath,
    on_duplicate: "rename",
  });
  try {
    return (await requestJsonPage(path, signal, {
      Accept: "application/json",
      "Content-Type": "application/json",
      "X-Requested-With": "XMLHttpRequest",
      "X-CSRF-Token": csrfToken(),
    }, { method: removal ? "DELETE" : "POST", ...(body === undefined ? {} : { body }) })).data;
  } catch (error) {
    if (error instanceof LmsRequestError && error.status === 403)
      throw new LmsRequestError("REQUEST_FAILED", 403);
    throw error;
  }
}

export async function requestPlannerNote(
  input: {
    title: string;
    details: string;
    todoDate: string;
    courseId: string | null;
    linkedObjectType?: string;
    linkedObjectId?: string;
  },
  signal: AbortSignal,
): Promise<unknown> {
  const body = {
    title: input.title,
    details: input.details,
    todo_date: input.todoDate,
    ...(input.linkedObjectType && input.linkedObjectId ? {linked_object_type: input.linkedObjectType, linked_object_id: input.linkedObjectId} : {}),
    ...(input.courseId ? { course_id: input.courseId } : {}),
  };
  return (
    await requestJsonPage(
      "/api/v1/planner_notes",
      signal,
      {
        Accept: "application/json",
        "X-Requested-With": "XMLHttpRequest",
        "X-CSRF-Token": csrfToken(),
        "Content-Type": "application/json",
      },
      { method: "POST", body: JSON.stringify(body) },
    )
  ).data;
}

export async function patchPlannerNote(
  id: string,
  patch: {
    title?: string | undefined;
    details?: string | undefined;
    todoDate?: string | undefined;
    courseId?: string | null | undefined;
  },
  signal: AbortSignal,
): Promise<unknown> {
  if (!lmsIdSchema.safeParse(id).success)
    throw new LmsRequestError("INVALID_RESPONSE");
  const body = {
    ...(patch.title === undefined ? {} : { title: patch.title }),
    ...(patch.details === undefined ? {} : { details: patch.details }),
    ...(patch.todoDate === undefined ? {} : { todo_date: patch.todoDate }),
    ...(patch.courseId === undefined ? {} : { course_id: patch.courseId }),
  };
  if (!Object.keys(body).length) throw new LmsRequestError("INVALID_RESPONSE");
  return (
    await requestJsonPage(
      `/api/v1/planner_notes/${id}`,
      signal,
      {
        Accept: "application/json",
        "X-Requested-With": "XMLHttpRequest",
        "X-CSRF-Token": csrfToken(),
        "Content-Type": "application/json",
      },
      { method: "PUT", body: JSON.stringify(body) },
    )
  ).data;
}

export async function requestPlannerNoteOverride(
  overrideId: string | null,
  noteId: string,
  markedComplete: boolean,
  dismissed: boolean,
  signal: AbortSignal,
): Promise<unknown> {
  if (
    (overrideId !== null && !lmsIdSchema.safeParse(overrideId).success) ||
    !lmsIdSchema.safeParse(noteId).success ||
    typeof markedComplete !== "boolean" ||
    typeof dismissed !== "boolean"
  )
    throw new LmsRequestError("INVALID_RESPONSE");
  const path = `/api/v1/planner/overrides${overrideId === null ? "" : "/" + overrideId}`;
  const body = {
    marked_complete: markedComplete,
    dismissed,
    ...(overrideId === null
      ? { plannable_type: "planner_note", plannable_id: noteId }
      : {}),
  };
  return (
    await requestJsonPage(
      path,
      signal,
      {
        Accept: "application/json",
        "X-Requested-With": "XMLHttpRequest",
        "X-CSRF-Token": csrfToken(),
        "Content-Type": "application/json",
      },
      {
        method: overrideId === null ? "POST" : "PUT",
        body: JSON.stringify(body),
      },
    )
  ).data;
}

async function requestCustomJson(
  path: string,
  method: "GET" | "PUT" | "DELETE",
  signal: AbortSignal,
  data?: unknown,
): Promise<unknown> {
  return (await requestCustomPage(path, method, signal, data)).data;
}

function requestCustomPage(
  path: string,
  method: "GET" | "PUT" | "DELETE",
  signal: AbortSignal,
  data?: unknown,
) {
  const headers: Record<string, string> = {
    Accept: "application/json",
    "X-Requested-With": "XMLHttpRequest",
  };
  if (method !== "GET") {
    headers["X-CSRF-Token"] = csrfToken();
  }
  if (method === "PUT") headers["Content-Type"] = "application/json";
  return requestJsonPage(path, signal, headers, {
    method,
    ...(method === "PUT"
      ? { body: JSON.stringify({ ns: "app.ssu-lms-todo", data }) }
      : {}),
  });
}

async function requestJsonPage(
  path: string,
  signal: AbortSignal,
  headers: Record<string, string>,
  probe?: { method: "GET" | "POST" | "PUT" | "DELETE"; body?: string },
) {
  signal.throwIfAborted();
  const url = new URL(path, "https://canvas.ssu.ac.kr");
  if (!isCanvasUrl(url.href)) throw new LmsRequestError("INVALID_RESPONSE");
  const academic = /^\/api\/v1\/courses(?:\/[1-9]\d*\/assignments)?$/.test(url.pathname) || url.pathname.startsWith('/learningx/api/v1/');
  const release = readPermit && !probe && academic ? await readPermit(signal) : undefined;
  if (signal.aborted) { release?.(); signal.throwIfAborted(); }
  const controller = new AbortController();
  const abort = () => controller.abort();
  signal.addEventListener("abort", abort, { once: true });
  let timedOut = false;
  const timeout = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, 15_000);

  try {
    const response = await fetch(url.href, {
      credentials: "same-origin",
      ...(/^\/api\/v1\/(?:planner_notes(?:\/|$)|planner\/overrides(?:\/|$)|files\/|folders\/|users\/self\/(?:custom_data\/ssu_lms_todo\/|folders\/))/.test(url.pathname)
        ? { cache: "no-store" as const } : {}),
      ...(/^\/api\/v1\/(?:planner_notes|files)\/[1-9]\d*$/.test(url.pathname)
        ? { redirect: "error" as const } : {}),
      headers,
      signal: controller.signal,
      ...(probe ? { ...probe, redirect: "error" as const } : {}),
    });
    controller.signal.throwIfAborted();
    if (response.status === 401 || response.status === 403)
      throw new LmsRequestError("AUTH_REQUIRED", response.status);
    if (probe && response.status === 409)
      throw new LmsRequestError("STORAGE_CONFLICT", 409);
    if (!response.ok && !(probe?.method === "GET" && response.status === 400))
      throw new LmsRequestError("REQUEST_FAILED", response.status);
    if (!isCanvasUrl(response.url))
      throw new LmsRequestError("INVALID_RESPONSE");
    if (probe && new URL(response.url).pathname !== url.pathname)
      throw new LmsRequestError("AUTH_REQUIRED");
    const text = await response.text();
    controller.signal.throwIfAborted();
    if (probe && /^\s*</.test(text)) throw new LmsRequestError("AUTH_REQUIRED");
    let data: unknown;
    try {
      data = JSON.parse(
        text.startsWith("while(1);") ? text.slice("while(1);".length) : text,
      );
    } catch {
      throw new LmsRequestError("INVALID_RESPONSE");
    }
    if (!response.ok) {
      if (
        !z.object({ message: z.literal("no data for scope") }).safeParse(data)
          .success
      )
        throw new LmsRequestError("REQUEST_FAILED", response.status,
          z.object({ message: z.literal("invalid scope for hash") }).safeParse(data).success
            ? "invalid-custom-scope" : undefined);
      data = null;
    } else if (
      probe &&
      (data === null || typeof data !== "object" || Array.isArray(data))
    )
      throw new LmsRequestError("INVALID_RESPONSE");
    return { data, url: response.url, link: response.headers.get("Link"), status: response.status };
  } catch (error) {
    signal.throwIfAborted();
    if (timedOut) throw new LmsRequestError("REQUEST_TIMEOUT");
    if (error instanceof LmsRequestError) throw error;
    throw new LmsRequestError("REQUEST_FAILED");
  } finally {
    release?.();
    clearTimeout(timeout);
    signal.removeEventListener("abort", abort);
  }
}

export function canvasPageUrl(
  value: string,
  base: string,
  pathname: string,
): string {
  try {
    const url = new URL(value, base);
    if (
      url.origin === "https://canvas.ssu.ac.kr" &&
      url.pathname === pathname &&
      !url.username &&
      !url.password &&
      !url.hash
    )
      return url.href;
  } catch {
    /* Invalid pagination URLs are response errors. */
  }
  throw new LmsRequestError("INVALID_RESPONSE");
}

export function nextCanvasPage(
  link: string | null,
  base: string,
  pathname: string,
): string | null {
  if (!link) return null;
  let next: string | null = null;
  for (const part of link.split(/,\s*(?=<)/)) {
    const entry =
      /^\s*<([^<>]+)>\s*((?:;\s*[\w-]+\s*=\s*(?:"[^"]*"|[^;\s,"]+)\s*)*)$/.exec(
        part,
      );
    if (!entry) throw new LmsRequestError("INVALID_RESPONSE");
    const relations = [
      ...entry[2]!.matchAll(/;\s*([\w-]+)\s*=\s*(?:"([^"]*)"|([^;\s,"]+))/g),
    ].filter((parameter) => parameter[1]!.toLowerCase() === "rel");
    if (relations.length !== 1) throw new LmsRequestError("INVALID_RESPONSE");
    const relation = relations[0]!;
    if (
      (relation[2] ?? relation[3]!).toLowerCase().split(/\s+/).includes("next")
    ) {
      if (next) throw new LmsRequestError("INVALID_RESPONSE");
      next = canvasPageUrl(entry[1]!, base, pathname);
    }
  }
  return next;
}
