import { lifecycleSchema, trashExpiry } from "./trash";
import { z } from "zod";
import { browser } from "wxt/browser";
import { accountKey, sourceKey } from "../personal/model";
import {
  canvasPageUrl,
  getJsonPage,
  LmsRequestError,
  requestPlannerArchive,
  requestPlannerDeletion,
} from "./client";
import { getCurrentUser, type CurrentUser } from "./current-user";
import { getPlannerNotes, noteSchema } from "./planner";
import type { EditState } from "./planner-edit";

export type DeleteActions = {
  remove: (id: string) => Promise<boolean>;
  recheck: (id: string) => Promise<boolean>;
};
const journalSchema = z.object({
  account: z.string(),
  requestId: z.uuid(),
  noteId: z.string().regex(/^[1-9]\d*$/),
  deletedAt: z.iso.datetime().optional(),
  expiresAt: z.iso.datetime().optional(),
  phase: z.enum(["prepared", "deleting", "deleted"]),
});
type Journal = z.infer<typeof journalSchema>;
function sameData(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (!a || !b || typeof a !== "object" || typeof b !== "object") return false;
  const left = a as Record<string, unknown>,
    right = b as Record<string, unknown>;
  return (
    Object.keys(left).length === Object.keys(right).length &&
    Object.keys(left).every(
      (k) => Object.hasOwn(right, k) && sameData(left[k], right[k]),
    )
  );
}
export function startPlannerDeletion(
  user: CurrentUser,
  signal: AbortSignal,
  publish: (states: Record<string, EditState>) => void,
  session: {
    acquire: (id: string) => void;
    release: (id: string) => void;
    removeContent: (id: string) => void;
  },
  fatal: () => void,
) {
  let account = "",
    ready = false;
  const states: Record<string, EditState> = {},
    pending = new Map<string, Journal>();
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
  const write = async (
    id: string,
    area: "archives" | "lifecycle",
    value: unknown,
  ) => {
    await verify();
    const result = await requestPlannerArchive(
      sourceKey(`planner:${id}`),
      area,
      "PUT",
      signal,
      value,
    );
    await verify();
    const data = z.object({ data: z.unknown() }).parse(result).data;
    if (!sameData(data, value)) throw new LmsRequestError("INVALID_RESPONSE");
  };
  const lifecycle = (r: Journal, value: "active" | "deleting" | "deleted") =>
    write(r.noteId, "lifecycle", {
      schemaVersion: 1,
      value,
      mutationId: r.requestId,
      updatedAt: new Date().toISOString(),
      ...(value === "deleted"
        ? { deletedAt: r.deletedAt, expiresAt: r.expiresAt }
        : {}),
    });
  const persist = async (r: Journal) => {
    await browser.storage.local.set({ [key(r.noteId)]: r });
    pending.set(r.noteId, r);
    signal.throwIfAborted();
  };
  const clear = async (id: string) => {
    await browser.storage.local.remove(key(id));
    pending.delete(id);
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
    await verify();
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
        await browser.storage.local.get(null),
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
    const remote = await requestPlannerArchive(
      sourceKey(`planner:${r.noteId}`),
      "lifecycle",
      "GET",
      signal,
    );
    await verify();
    const old =
      remote === null
        ? null
        : lifecycleSchema.parse(
            z.object({ data: z.unknown() }).parse(remote).data,
          );
    if (old?.value === "expired" && old.mutationId === r.requestId) {
      await clear(r.noteId);
      return;
    }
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
    await lifecycle(done, "deleted");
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
      if (r.phase === "deleting") await lifecycle(r, "active");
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
        const notes = await getPlannerNotes(user, signal),
          current = await read(id);
        if (!current || current.note.workflowState === "deleted") {
          session.removeContent(id);
          status(id, false, false, "");
          return true;
        }
        const completion = notes.items.find((n) => n.id === id);
        if (
          !completion ||
          completion.markedComplete === null ||
          current.note.due.kind === "unknown"
        )
          throw new LmsRequestError("INVALID_RESPONSE");
        const r: Journal = {
          account,
          requestId: crypto.randomUUID(),
          noteId: id,
          phase: "prepared",
        };
        const archive = {
          schemaVersion: 1,
          mutationId: r.requestId,
          updatedAt: new Date().toISOString(),
          value: {
            entityId: `planner:${id}`,
            ...current.note,
            markedComplete: completion.markedComplete,
            override: completion.override,
            linkedObjectType: current.raw.linked_object_type ?? null,
            linkedObjectId: current.raw.linked_object_id ?? null,
          },
        };
        if (
          new TextEncoder().encode(JSON.stringify(archive)).length >
          128 * 1024
        )
          throw new LmsRequestError("INVALID_RESPONSE");
        await persist(r);
        await write(id, "archives", archive);
        await persist({ ...r, phase: "deleting" });
        await lifecycle(r, "deleting");
        await verify();
        const result = noteSchema.parse(
          await requestPlannerDeletion(id, signal),
        );
        await verify();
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
      } catch (error) {
        if (!signal.aborted && pending.has(id)) {
          try {
            return await reconcile(id);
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
        return await reconcile(id);
      } catch (error) {
        fail(id, error);
        return false;
      } finally {
        session.release(id);
      }
    },
  };
}
