import { z } from "zod";
import { canvasPageUrl, getJsonPage, lmsIdSchema, LmsRequestError, requestPersonalFileJson, requestTrashCollection } from "./client";
import { getCurrentUser, type CurrentUser } from "./current-user";
import { noteSchema, readPages } from "./planner";

const canvas = "https://canvas.ssu.ac.kr";
const root = "ssu-lms-helper/todos";
const prefix = "메모 파일: ";
const marker = "#ssu-lms-helper-memo=";
const uuid = z.uuid();
const bytes = z.number().int().nonnegative();
const fileSchema = z.object({ id: lmsIdSchema, folder_id: lmsIdSchema, display_name: z.string(), size: bytes });
const folderSchema = z.object({ id: lmsIdSchema, context_id: lmsIdSchema, context_type: z.literal("User"), full_name: z.string() });
const ticketSchema = z.object({
  upload_url: z.string(),
  upload_params: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])),
});
const quotaSchema = z.object({ quota_used: bytes, quota: bytes });
const archivePointers = z.object({ data: z.record(z.string(), z.object({
  lifecycle: z.object({
    value: z.string(),
    archive: z.object({ summary: z.object({ memoFileDetails: z.string().optional() }) }).optional(),
  }).optional(),
})) });
type MemoReference = { fileId: string; folder: string };
export type MemoFileUsage = { bytes: number; quota: z.infer<typeof quotaSchema> | null };

const fileName = (requestId: string) => `memo-${uuid.parse(requestId)}.md`;
const folderPath = (folder: string) => `${root}/${uuid.parse(folder)}`;
const fileUrl = (id: string) => `${canvas}/files/${lmsIdSchema.parse(id)}/download`;
const memoDetails = ({ fileId, folder }: MemoReference) => prefix + fileUrl(fileId) + marker + folder;

export function memoFileReference(details: string): MemoReference | undefined {
  if (!details.startsWith(prefix + canvas + "/files/")) return;
  const match = /^([1-9]\d*)\/download#ssu-lms-helper-memo=([0-9a-f-]+)$/.exec(details.slice((prefix + canvas + "/files/").length));
  if (!match || !uuid.safeParse(match[2]).success) return;
  const ref = { fileId: match[1]!, folder: match[2]! };
  return memoDetails(ref) === details ? ref : undefined;
}

async function checkUser(user: CurrentUser, signal: AbortSignal) {
  const current = await getCurrentUser(signal);
  signal.throwIfAborted();
  if (current.id !== user.id || current.loginId !== user.loginId)
    throw new LmsRequestError("ACCOUNT_CHANGED");
}

async function personalJson(path: string, signal: AbortSignal) {
  try {
    const page = await getJsonPage(path, signal);
    canvasPageUrl(page.url, canvas, path);
    return page.data;
  } catch (error) {
    if (error instanceof LmsRequestError && error.status === 403)
      throw new LmsRequestError("REQUEST_FAILED", 403);
    throw error;
  }
}

async function readFolder(user: CurrentUser, folder: string, signal: AbortSignal) {
  const path = folderPath(folder);
  try {
    const folders = z.array(folderSchema).parse(await personalJson(`/api/v1/users/self/folders/by_path/${path}`, signal));
    const found = folders.at(-1);
    if (!found || !found.full_name.endsWith("/" + path) || folders.some(f => f.context_id !== user.id))
      throw new LmsRequestError("INVALID_RESPONSE");
    return found.id;
  } catch (error) {
    if (error instanceof LmsRequestError && error.status === 404) return null;
    throw error;
  }
}

async function readFiles(user: CurrentUser, folder: string, signal: AbortSignal) {
  const id = await readFolder(user, folder, signal);
  if (!id) return { id, files: [] };
  const files = z.array(fileSchema).parse(await readPages(`/api/v1/folders/${id}/files`, signal));
  if (files.some(file => file.folder_id !== id)) throw new LmsRequestError("INVALID_RESPONSE");
  return { id, files };
}

function managedFile(name: string) {
  return name.startsWith("memo-") && name.endsWith(".md") && uuid.safeParse(name.slice(5, -3)).success;
}

export async function uploadPlannerMemo(user: CurrentUser, folder: string, requestId: string, body: string, signal: AbortSignal) {
  const name = fileName(requestId);
  const blob = new Blob([body], { type: "text/markdown" });
  await checkUser(user, signal);
  const ticket = ticketSchema.parse(await requestPersonalFileJson({
    name, size: blob.size, parentFolderPath: folderPath(folder),
  }, signal));
  const url = new URL(ticket.upload_url, canvas);
  if (url.origin !== canvas || url.pathname !== "/files_api" || url.username || url.password || Object.hasOwn(ticket.upload_params, "file"))
    throw new LmsRequestError("INVALID_RESPONSE");
  const form = new FormData();
  for (const [key, value] of Object.entries(ticket.upload_params)) form.append(key, String(value));
  form.append("file", blob, name);
  const response = await fetch(url.href, {
    method: "POST", body: form, mode: "same-origin", credentials: "same-origin",
    signal: AbortSignal.any([signal, AbortSignal.timeout(60_000)]),
  });
  // Canvas SSU redirects the multipart POST to its same-origin confirmation GET.
  const confirmation = /^\/api\/v1\/files\/([1-9]\d*)\/create_success$/.exec(new URL(response.url).pathname);
  if (!response.ok || !confirmation)
    throw new LmsRequestError("REQUEST_FAILED", response.status);
  const file = fileSchema.parse(JSON.parse((await response.text()).replace(/^while\(1\);/, "")));
  const ownedFolder = await readFolder(user, folder, signal);
  await checkUser(user, signal);
  if (file.id !== confirmation[1] || file.folder_id !== ownedFolder || file.display_name !== name || file.size !== blob.size)
    throw new LmsRequestError("INVALID_RESPONSE");
  return memoDetails({ folder, fileId: file.id });
}

export async function findUploadedMemo(user: CurrentUser, folder: string, requestId: string, signal: AbortSignal) {
  const { files } = await readFiles(user, folder, signal);
  const found = files.filter(file => file.display_name === fileName(requestId));
  if (found.length > 1) throw new LmsRequestError("INVALID_RESPONSE");
  return found[0] ? memoDetails({ folder, fileId: found[0].id }) : undefined;
}

export async function checkPlannerMemoFile(user: CurrentUser, ref: MemoReference, signal: AbortSignal) {
  const { files } = await readFiles(user, ref.folder, signal);
  const file = files.find(file => file.id === ref.fileId && managedFile(file.display_name));
  if (!file) throw new LmsRequestError("REQUEST_FAILED", 404);
  return { files, file };
}

export async function readPlannerFileMemo(user: CurrentUser, ref: MemoReference, signal: AbortSignal, includeUsage = false) {
  const usage = includeUsage ? personalJson("/api/v1/users/self/files/quota", signal)
    .then(data => quotaSchema.parse(data)).catch(() => null) : Promise.resolve(null);
  const { files, file } = await checkPlannerMemoFile(user, ref, signal);
  const response = await fetch(fileUrl(ref.fileId), {
    mode: "same-origin", credentials: "same-origin", redirect: "error",
    signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]),
  });
  if (!response.ok) throw new LmsRequestError("REQUEST_FAILED", response.status);
  const data = await response.arrayBuffer();
  const quota = await usage;
  await checkUser(user, signal);
  if (data.byteLength !== file.size) throw new LmsRequestError("INVALID_RESPONSE");
  return {
    body: new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(data),
    usage: { bytes: files.filter(f => managedFile(f.display_name)).reduce((total, f) => total + f.size, 0), quota },
  };
}

export async function removeEmptyMemoFolder(user: CurrentUser, folder: string, signal: AbortSignal) {
  const { id, files } = await readFiles(user, folder, signal);
  if (!id || files.length) return;
  const folders = await readPages(`/api/v1/folders/${id}/folders`, signal);
  if (folders.length) return;
  await checkUser(user, signal);
  await requestPersonalFileJson({ deleteFolderId: id }, signal);
}

export async function verifyPlannerMemoAbsent(user: CurrentUser, details: string, signal: AbortSignal) {
  const ref = memoFileReference(details);
  if (!ref) throw new LmsRequestError('INVALID_RESPONSE');
  const { files } = await readFiles(user, ref.folder, signal);
  if (files.some(file => file.id === ref.fileId)) throw new LmsRequestError('STORAGE_CONFLICT');
  const response = await fetch(fileUrl(ref.fileId), {
    mode: 'same-origin', credentials: 'same-origin', redirect: 'follow', cache: 'no-store',
    signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]),
  });
  await response.body?.cancel();
  await checkUser(user, signal);
  if (new URL(response.url).origin !== canvas) throw new LmsRequestError('INVALID_RESPONSE');
  if (response.status === 404 || response.status === 410) return;
  // Deleted download URLs can redirect back to a Canvas HTML page.
  if (response.ok && response.redirected && response.headers.get('content-type')?.split(';')[0] === 'text/html' &&
      !response.headers.has('content-disposition')) {
    try { await personalJson(`/api/v1/files/${ref.fileId}`, signal); }
    catch (error) {
      if (!(error instanceof LmsRequestError) || ![404, 410].includes(error.status ?? 0)) throw error;
      await checkUser(user, signal);
      return;
    }
  }
  throw new LmsRequestError('STORAGE_CONFLICT');
}

export async function removePlannerMemoFile(user: CurrentUser, details: string, signal: AbortSignal, expiredFolder = false) {
  const ref = memoFileReference(details);
  if (!ref) return;
  const { files, id } = await readFiles(user, ref.folder, signal);
  if (!id) return;
  const candidates = files.filter(file => managedFile(file.display_name) &&
    (expiredFolder || file.id === ref.fileId));
  if (candidates.length) {
    const [notes, manual] = await Promise.all([
      readPages("/api/v1/planner_notes", signal), requestTrashCollection("manual", signal),
    ]);
    const active = notes.map(note => noteSchema.parse(note));
    if (active.some(note => note.userId !== user.id)) throw new LmsRequestError("ACCOUNT_CHANGED");
    const archived = manual === null ? [] : Object.values(archivePointers.parse(manual).data)
      .filter(entry => entry.lifecycle && ["deleting", "deleted", "restoring"].includes(entry.lifecycle.value))
      .map(entry => entry.lifecycle?.archive?.summary.memoFileDetails ?? "");
    const used = new Set(active.filter(note => note.workflowState === "active").map(note => note.details)
      .concat(archived).map(memoFileReference)
      .map(pointer => pointer?.fileId));
    await checkUser(user, signal);
    for (const file of candidates) {
      if (used.has(file.id)) continue;
      try {
        const deleted = z.object({ id: lmsIdSchema }).parse(await requestPersonalFileJson({ deleteId: file.id }, signal));
        if (deleted.id !== file.id) throw new LmsRequestError("INVALID_RESPONSE");
      }
      catch (error) { if (!(error instanceof LmsRequestError) || error.status !== 404) throw error; }
    }
  }
  if (expiredFolder) await removeEmptyMemoFolder(user, ref.folder, signal);
}
