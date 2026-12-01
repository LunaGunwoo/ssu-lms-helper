import {readPlannerJournal} from './planner-journal';
import { plannerEntity, withPlannerLock } from './planner-binding';
import {
  archiveMetadata,
  archiveSchema,
  finishArchiveCleanup,
  lifecycleSchema,
  readStoredArchive,
  summarizeArchive,
  trashExpiry,
  writeArchiveLifecycle,
} from "./trash";
import { z } from "zod";
import { browser } from "wxt/browser";
import { accountKey, sourceKey } from "../personal/model";
import {
  canvasPageUrl,
  getJsonPage,
  LmsRequestError,
  requestPlannerArchive,
  requestPlannerArchiveRecord,
  requestPlannerDeletion,
} from "./client";
import { getCurrentUser, type CurrentUser } from "./current-user";
import { readNoteCompletion, noteSchema } from "./planner";
import type { EditState } from "./planner-edit";

export type DeleteActions = {
  remove: (id: string) => Promise<boolean>;
  recheck: (id: string) => Promise<boolean>;
};
const journalSchema = z.object({
  account: z.string(),
  requestId: z.uuid(),
  noteId: z.string().regex(/^[1-9]\d*$/),
  entityId: z.string().regex(/^planner:[1-9]\d*$/).optional(),
  splitBody: z.literal(true).optional(),
  scopedArchive: z.literal(true).optional(),
  deletedAt: z.iso.datetime().optional(),
  expiresAt: z.iso.datetime().optional(),
  phase: z.enum(["prepared", "deleting", "deleted"]),
});
type Journal = z.infer<typeof journalSchema>;
const envelope = z.object({ data: z.unknown() });
const archiveKey = (r: Journal) => sourceKey(r.entityId ?? `planner:${r.noteId}`);
export function startPlannerDeletion(
  user: CurrentUser,
  signal: AbortSignal,
  publish: (states: Record<string, EditState>) => void,
  session: {
    getNote?: (id: string) => {override:{id:string} | null} | undefined;
    acquire: (id: string) => void;
    release: (id: string) => void;
    removeContent: (id: string) => void;
  },
  fatal: () => void,
  deleted?: (archive: unknown, lifecycle: unknown) => void,
) {
  let account = "",
    ready = false;
  const states: Record<string, EditState> = {},
    pending = new Map<string, Journal>();
  const snapshots = new Map<string, z.infer<typeof archiveSchema>>();
  const status = (
    id: string,
    saving: boolean,
    uncertain: boolean,
    message: string,
  ) => {
    states[id] = { saving, uncertain, message };
    if (!signal.aborted) publish({ ...states });
  };
  const key = (id: string) => `plannerDelete:${account}:${id}`;
  const verify = async () => {
    const actual = await getCurrentUser(signal);
    signal.throwIfAborted();
    if (actual.id !== user.id || actual.loginId !== user.loginId)
      throw new LmsRequestError("ACCOUNT_CHANGED");
  };
  const writeLifecycle = (
    r: Journal,
    value: "active" | "deleting" | "deleted",
    reference?: ReturnType<typeof summarizeArchive>,
  ) => writeArchiveLifecycle(archiveKey(r), {
      schemaVersion: 1,
      value,
      mutationId: r.requestId,
      updatedAt: new Date().toISOString(),
      ...(reference ? { archive: reference } : {}),
      ...(value === "deleted"
        ? { deletedAt: r.deletedAt, expiresAt: r.expiresAt }
        : {}),
    }, signal);
  const readLifecycle = async (key: string) => {
    const result = await requestPlannerArchive(key, "lifecycle", "GET", signal);
    return result === null ? null : lifecycleSchema.parse(envelope.parse(result).data);
  };
  const persist = async (r: Journal) => {
    await browser.storage.local.set({ [key(r.noteId)]: r });
    pending.set(r.noteId, r);
    signal.throwIfAborted();
  };
  const clear = async (id: string) => {
    await browser.storage.local.remove(key(id));
    pending.delete(id);
    snapshots.delete(id);
  };
  const read = async (id: string) => {
    const path = `/api/v1/planner_notes/${id}`;
    let page;
    try {
      page = await getJsonPage(path, signal);
    } catch (error) {
      await verify();
      if (error instanceof LmsRequestError && error.status === 404) return null;
      if (error instanceof LmsRequestError && error.code === "AUTH_REQUIRED")
        throw new LmsRequestError("REQUEST_FAILED", error.status);
      throw error;
    }
    signal.throwIfAborted();
    canvasPageUrl(page.url, "https://canvas.ssu.ac.kr", path);
    const note = noteSchema.parse(page.data);
    if (note.userId !== user.id) throw new LmsRequestError("ACCOUNT_CHANGED");
    if (note.id !== id) throw new LmsRequestError("INVALID_RESPONSE");
    return { note, raw: page.data as Record<string, unknown> };
  };
  const fail = (id: string, error: unknown) => {
    if (
      error instanceof LmsRequestError &&
      ["ACCOUNT_CHANGED", "AUTH_REQUIRED"].includes(error.code)
    )
      fatal();
    const unresolved = pending.has(id);
    status(
      id,
      false,
      unresolved,
      unresolved
        ? "삭제 결과 확인 필요 · 다시 확인해 주세요."
        : "삭제하지 못했습니다. 항목은 유지됩니다. 다시 시도해 주세요.",
    );
  };
  const initialized = (async () => {
    try {
      account = await accountKey(user.id);
      for (const [name, data] of Object.entries(
        await readPlannerJournal(signal),
      ))
        if (name.startsWith(`plannerDelete:${account}:`)) {
          const r = journalSchema.parse(data);
          if (r.account !== account || name !== key(r.noteId))
            throw new Error("INVALID_JOURNAL");
          pending.set(r.noteId, r);
          status(
            r.noteId,
            false,
            true,
            "삭제 결과 확인 필요 · 다시 확인해 주세요.",
          );
        }
      ready = true;
    } catch {
      status(
        "_storage",
        false,
        true,
        "삭제 요청 기록을 읽지 못했습니다. 새로고침으로 다시 확인해 주세요.",
      );
    }
  })();
  const complete = async (r: Journal) => {
    const key = archiveKey(r);
    const location = r.scopedArchive ? { schemaVersion: 3 as const, mutationId: r.requestId } : undefined;
    const old = await readLifecycle(key);
    if (old && old.mutationId !== r.requestId) { await clear(r.noteId); return; }
    if (old && ["expired", "purging"].includes(old.value) && old.mutationId === r.requestId) {
      await clear(r.noteId);
      return;
    }
    if (old === null && location && r.phase !== "prepared" &&
        await requestPlannerArchive(key, "manual", "GET", signal) === null &&
        await readStoredArchive(key, user.id, signal, location) === null) {
      await verify();
      await clear(r.noteId);
      return;
    }
    if (r.scopedArchive && (!old?.archive || old.archive.mutationId !== r.requestId ||
        !["deleting", "deleted"].includes(old.value)))
      throw new LmsRequestError("STORAGE_CONFLICT");
    const archive = snapshots.get(r.noteId) ?? await readStoredArchive(
      key, user.id, signal, location,
    );
    if (!archive || archive.mutationId !== r.requestId || archive.value.id !== r.noteId)
      throw new LmsRequestError("INVALID_RESPONSE");
    const deletedAt =
      r.deletedAt ??
      (old?.value === "deleted" && old.mutationId === r.requestId
        ? (old.deletedAt ?? old.updatedAt)
        : new Date().toISOString());
    const done: Journal = {
      ...r,
      phase: "deleted",
      deletedAt,
      expiresAt: trashExpiry(deletedAt),
    };
    await persist(done);
    const confirmedLifecycle = old?.value === "deleted"
      ? old
      : await writeLifecycle(done, "deleted", old?.archive);
    await verify();
    deleted?.(archive, confirmedLifecycle);
    await clear(r.noteId);
  };
  const reconcile = async (id: string): Promise<boolean> => {
    const r = pending.get(id),
      current = await read(id);
    if (!current || current.note.workflowState === "deleted") {
      session.removeContent(id);
      if (r) {
        await complete(r);
      }
      status(id, false, false, "");
      return true;
    }
    if (r?.phase === "deleted") throw new LmsRequestError("INVALID_RESPONSE");
    if (r) {
      const key = archiveKey(r);
      const remote = await readLifecycle(key);
      if (remote?.mutationId === r.requestId && remote.value !== "deleting" && remote.value !== "active")
        throw new LmsRequestError("STORAGE_CONFLICT");
      if (remote?.mutationId === r.requestId && !remote.archiveCleaned) {
        await verify();
        const active = remote.value === "active" ? remote : await writeLifecycle(r, "active", remote.archive);
        await finishArchiveCleanup(key, active, {
          schemaVersion: r.scopedArchive ? 3 : r.splitBody ? 2 : 1,
          mutationId: r.requestId,
        }, user.id, signal, verify);
      } else if (!r.scopedArchive && r.phase === "prepared" && !remote) {
        const legacy = await readStoredArchive(key, user.id, signal);
        if (legacy?.mutationId === r.requestId || (!legacy && r.splitBody)) {
          await verify();
          const active = await writeLifecycle(r, "active");
          await finishArchiveCleanup(key, active, legacy ?? { schemaVersion: 2, mutationId: r.requestId }, user.id, signal, verify);
        }
      }
      await clear(id);
    }
    status(
      id,
      false,
      false,
      "삭제되지 않았습니다. 삭제 버튼으로 다시 시도할 수 있습니다.",
    );
    return false;
  };
  return {
    async remove(id: string): Promise<boolean> {
      await initialized;
      if (
        !ready ||
        signal.aborted ||
        !/^[1-9]\d*$/.test(id) ||
        states[id]?.saving ||
        states[id]?.uncertain
      )
        return false;
      session.acquire(id);
      status(id, true, false, "");
      try {
        const entityId = await plannerEntity(id, signal);
        return await withPlannerLock(user.id + ":" + sourceKey(entityId), async () => {
        const completion = await readNoteCompletion(user, id, signal, session.getNote?.(id)?.override?.id),
          current = await read(id);
        if (!current || current.note.workflowState === "deleted") {
          session.removeContent(id);
          status(id, false, false, "");
          return true;
        }
        if (
          !completion ||
          completion.markedComplete === null ||
          current.note.due.kind === "unknown"
        )
          throw new LmsRequestError("INVALID_RESPONSE");
        await verify();
        const key = sourceKey(entityId);
        const metadataResponse = await requestPlannerArchive(key, "manual", "GET", signal);
        const previous = metadataResponse === null ? undefined
          : archiveMetadata.parse(envelope.parse(metadataResponse).data).lifecycle;
        if (previous && (previous.value !== "active" || previous.archive))
          throw new LmsRequestError("STORAGE_CONFLICT");
        const r: Journal = {
          entityId,
          account,
          requestId: crypto.randomUUID(),
          noteId: id,
          phase: "prepared",
          scopedArchive: true,
        };
        const archive = archiveSchema.parse({
          schemaVersion: 3,
          mutationId: r.requestId,
          updatedAt: new Date().toISOString(),
          value: {
            entityId,
            ...current.note,
            markedComplete: completion.markedComplete,
            linkedObjectType: current.raw.linked_object_type ?? null,
            linkedObjectId: current.raw.linked_object_id ?? null,
          },
        });
        await persist(r);
        await writeLifecycle(r, "deleting", summarizeArchive(archive));
        const response = await requestPlannerArchiveRecord("archive_records", key, r.requestId, "PUT", signal, archive);
        const saved = archiveSchema.parse(envelope.parse(response).data);
        if (JSON.stringify(saved) !== JSON.stringify(archive))
          throw new LmsRequestError("INVALID_RESPONSE");
        snapshots.set(id, archive);
        await persist({ ...r, phase: "deleting" });
        await verify();
        const result = noteSchema.parse(
          await requestPlannerDeletion(id, signal),
        );
        signal.throwIfAborted();
        if (
          result.id !== id ||
          result.userId !== user.id ||
          result.workflowState !== "deleted"
        )
          throw new LmsRequestError("INVALID_RESPONSE");
        session.removeContent(id);
        await complete(r);
        status(id, false, false, "");
        return true;
        });
      } catch (error) {
        if (!signal.aborted && pending.has(id)) {
          try {
            return await withPlannerLock(user.id + ":" + archiveKey(pending.get(id)!), () => reconcile(id));
          } catch (checkError) {
            error = checkError;
          }
        }
        fail(id, error);
        return false;
      } finally {
        session.release(id);
      }
    },
    async recheck(id: string): Promise<boolean> {
      await initialized;
      if (!ready || signal.aborted || !pending.has(id) || states[id]?.saving)
        return false;
      session.acquire(id);
      status(id, true, true, "");
      try {
        return await withPlannerLock(user.id + ":" + archiveKey(pending.get(id)!), () => reconcile(id));
      } catch (error) {
        fail(id, error);
        return false;
      } finally {
        session.release(id);
      }
    },
  };
}
