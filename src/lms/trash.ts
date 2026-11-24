import { bindingSchema, withPlannerLock } from './planner-binding';
import { z } from "zod";
import { sourceKey } from "../personal/model";
import {
  canvasPageUrl,
  deleteExpiredArchive,
  getJsonPage,
  LmsRequestError,
  requestPlannerArchive,
  requestTrashCollection,
} from "./client";
import { getCurrentUser, type CurrentUser } from "./current-user";
import { noteSchema } from "./planner";

const iso = z.iso.datetime({ offset: true });
export function trashExpiry(deletedAt: string): string {
  const d = new Date(Date.parse(deletedAt) + 9 * 3600000);
  return new Date(
    Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 30) -
      9 * 3600000,
  ).toISOString();
}
export function trashDays(expiresAt: string, now: number): string {
  return `${Math.max(0, Math.ceil((Date.parse(expiresAt) - now) / 86400000))}일 남음`;
}
const envelope = z.object({ data: z.unknown() });
const dueSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("known"), at: iso }),
  z.object({ kind: z.literal("none") }),
]);
export const archiveSchema = z.object({
  schemaVersion: z.literal(1),
  mutationId: z.uuid(),
  updatedAt: iso,
  value: z.object({
    entityId: z.string().regex(/^planner:[1-9]\d*$/),
    id: z.string().regex(/^[1-9]\d*$/),
    userId: z.string(),
    title: z.string().min(1),
    details: z.string(),
    courseId: z.string().regex(/^[1-9]\d*$/).nullable(),
    due: dueSchema,
    markedComplete: z.boolean(),
    linkedObjectType: z.enum(["announcement", "assignment", "discussion_topic", "wiki_page", "quiz"]).nullish(),
    linkedObjectId: z.union([z.string().regex(/^[1-9]\d*$/), z.number().int().positive().transform(String)]).nullish(),
  }),
});
export const lifecycleSchema = z.object({
  schemaVersion: z.literal(1),
  mutationId: z.uuid(),
  updatedAt: iso,
  value: z.enum(["active", "deleting", "deleted", "restoring", "expired"]),
  deletedAt: iso.optional(),
  expiresAt: iso.optional(),
});
export type TrashItem = z.infer<typeof archiveSchema>["value"] & {
  deletedAt: string;
  expiresAt: string;
  restoring?: boolean;
};
export type TrashReport = {
  status: "loading" | "confirmed" | "partial" | "failed";
  items: TrashItem[];
  pending: number;
};
function decode(
  key: string,
  a: unknown,
  l: unknown,
  user: CurrentUser,
  binding?: unknown,
): TrashItem | null {
  if (new TextEncoder().encode(JSON.stringify(a)).length > 128 * 1024)
    throw new LmsRequestError("INVALID_RESPONSE");
  const archive = archiveSchema.parse(a),
    lifecycle = lifecycleSchema.parse(l),
    value = archive.value;
  if (value.userId !== user.id) throw new LmsRequestError("ACCOUNT_CHANGED");
  if (
    !/^planner:[1-9]\d*$/.test(value.entityId) ||
    sourceKey(value.entityId) !== key
  )
    throw new LmsRequestError("INVALID_RESPONSE");
  const b = binding === undefined ? null : bindingSchema.parse(binding);
  const restoring = lifecycle.value === "restoring" && b?.mutationId === lifecycle.mutationId && b.value.archiveMutationId === archive.mutationId && b.value.entityId === value.entityId;
  if (value.entityId !== `planner:${value.id}` && (!b || b.value.entityId !== value.entityId || b.value.plannerNoteId !== value.id && b.value.previousPlannerNoteId !== value.id)) throw new LmsRequestError("INVALID_RESPONSE");
  if (!restoring && (
    lifecycle.mutationId !== archive.mutationId ||
    !["deleted", "expired"].includes(lifecycle.value)
  ))
    return null;
  const deletedAt = lifecycle.deletedAt ?? lifecycle.updatedAt,
    expiresAt = lifecycle.expiresAt ?? trashExpiry(deletedAt);
  if (expiresAt !== trashExpiry(deletedAt))
    throw new LmsRequestError("INVALID_RESPONSE");
  return { ...value, deletedAt, expiresAt, ...(restoring ? {restoring: true} : {}) };
}
export function startTrash(
  user: CurrentUser,
  signal: AbortSignal,
  publish: (report: TrashReport) => void,
  fatal: () => void,
) {
  let report: TrashReport = { status: "loading", items: [], pending: 0 },
    running = false,
    expiryTimer: ReturnType<typeof setTimeout> | undefined,
    lastRead = 0, revision = 0;
  let restoring = new Set<string>();
  const verify = async () => {
    const actual = await getCurrentUser(signal);
    signal.throwIfAborted();
    if (actual.id !== user.id || actual.loginId !== user.loginId)
      throw new LmsRequestError("ACCOUNT_CHANGED");
  };
  const emit = () => {
    if (!signal.aborted)
      publish({
        ...report,
        items: report.items.filter((i) => restoring.has(i.entityId) || i.restoring || Date.parse(i.expiresAt) > Date.now()),
      });
  };
  const readArea = async (area: "archives" | "manual") => {
    const result = await requestTrashCollection(area, signal);
    await verify();
    if (result === null) return {};
    if (
      new TextEncoder().encode(JSON.stringify(result)).length >
      5 * 1024 * 1024
    )
      throw new LmsRequestError("INVALID_RESPONSE");
    return z.record(z.string(), z.unknown()).parse(envelope.parse(result).data);
  };
  const purge = async (key: string) => withPlannerLock(user.id + ":" + key, async () => {
    await verify();
    const a = await requestPlannerArchive(key, "archives", "GET", signal);
    if (a === null) return;
    const l = await requestPlannerArchive(key, "lifecycle", "GET", signal);
    const archive = envelope.parse(a).data,
      lifecycle = lifecycleSchema.parse(envelope.parse(l).data);
    const binding = await requestPlannerArchive(key, "binding", "GET", signal);
    await verify();
    const item = decode(key, archive, lifecycle, user, binding === null ? undefined : envelope.parse(binding).data);
    if (!item || Date.parse(item.expiresAt) > Date.now()) return;
    const path = `/api/v1/planner_notes/${item.id}`;
    try {
      const page = await getJsonPage(path, signal);
      await verify();
      canvasPageUrl(page.url, "https://canvas.ssu.ac.kr", path);
      const note = noteSchema.parse(page.data);
      if (note.userId !== user.id || note.id !== item.id)
        throw new LmsRequestError("ACCOUNT_CHANGED");
      if (note.workflowState !== "deleted")
        throw new LmsRequestError("INVALID_RESPONSE");
    } catch (error) {
      await verify();
      if (!(error instanceof LmsRequestError && error.status === 404))
        throw error;
    }
    await verify();
    const expired = {
      ...lifecycle,
      value: "expired" as const,
      deletedAt: item.deletedAt,
      expiresAt: item.expiresAt,
    };
    const saved = envelope.parse(
      await requestPlannerArchive(key, "lifecycle", "PUT", signal, expired),
    ).data;
    if (
      JSON.stringify(lifecycleSchema.parse(saved)) !==
      JSON.stringify(lifecycleSchema.parse(expired))
    )
      throw new LmsRequestError("INVALID_RESPONSE");
    await verify();
    try {
      await deleteExpiredArchive(key, signal);
      await verify();
      if (
        (await requestPlannerArchive(key, "archives", "GET", signal)) !== null
      )
        throw new LmsRequestError("INVALID_RESPONSE");
    } catch (error) {
      await verify();
      if (
        (await requestPlannerArchive(key, "archives", "GET", signal)) !== null
      )
        throw error;
    }
  });
  const refresh = async () => {
    if (signal.aborted || running) return;
    running = true;
    const version = revision;
    lastRead = Date.now();
    clearTimeout(expiryTimer);
    try {
      await verify();
      const [archives, manual] = await Promise.all([
        readArea("archives"),
        readArea("manual"),
      ]);
      await verify();
      const items: TrashItem[] = [];
      let invalid = 0,
        pending = 0;
      for (const [key, a] of Object.entries(archives)) {
        try {
          const entry = z
            .object({ lifecycle: z.unknown(), binding: z.unknown().optional() })
            .safeParse(manual[key]);
          if (!entry.success) {
            invalid++;
            continue;
          }
          const item = decode(key, a, entry.data.lifecycle, user, entry.data.binding);
          if (!item) continue;
          if (!item.restoring && Date.parse(item.expiresAt) <= Date.now()) {
            try {
              await purge(key);
            } catch (error) {
              if (
                error instanceof LmsRequestError &&
                ["ACCOUNT_CHANGED", "AUTH_REQUIRED"].includes(error.code)
              )
                throw error;
              pending++;
            }
          } else items.push(item);
        } catch (error) {
          if (
            error instanceof LmsRequestError &&
            ["ACCOUNT_CHANGED", "AUTH_REQUIRED"].includes(error.code)
          )
            throw error;
          invalid++;
        }
      }
      await verify();
      items.sort(
        (a, b) =>
          Date.parse(b.expiresAt) - Date.parse(a.expiresAt) ||
          a.title.localeCompare(b.title, "ko") ||
          a.entityId.localeCompare(b.entityId),
      );
      if (version !== revision) return;
      report = { status: invalid ? "partial" : "confirmed", items, pending };
      emit();
    } catch (error) {
      if (!signal.aborted && version === revision) {
        if (
          error instanceof LmsRequestError &&
          ["ACCOUNT_CHANGED", "AUTH_REQUIRED"].includes(error.code)
        )
          fatal();
        else {
          report = { ...report, status: "failed" };
          emit();
        }
      }
    } finally {
      running = false;
      if (!signal.aborted) {
        const next = Math.min(
          ...report.items
            .map((i) => Date.parse(i.expiresAt))
            .filter((at) => at > Date.now()),
        );
        if (Number.isFinite(next))
          expiryTimer = setTimeout(
            () => {
              emit();
              void refresh();
            },
            Math.min(2147483647, Math.max(16, next - Date.now())),
          );
      }
    }
  };
  const resume = () => {
    if (!document.hidden && Date.now() - lastRead >= 30000) void refresh();
  };
  const timer = setInterval(() => {
    if (!document.hidden) void refresh();
  }, 120000);
  document.addEventListener("visibilitychange", resume);
  window.addEventListener("focus", resume);
  signal.addEventListener(
    "abort",
    () => {
      clearTimeout(expiryTimer);
      clearInterval(timer);
      document.removeEventListener("visibilitychange", resume);
      window.removeEventListener("focus", resume);
    },
    { once: true },
  );
  emit();
  void refresh();
  return {
    refresh,
    setRestoring(entities: string[]) {if (entities.length === restoring.size && entities.every(e=>restoring.has(e))) return; restoring = new Set(entities); revision++; emit();},
    removeRestored(entity: string) {revision++; report = {...report,items:report.items.filter(i=>i.entityId !== entity)};emit();},
    acceptDeleted(a: unknown, l: unknown) {
      const archive = archiveSchema.parse(a), lifecycle = lifecycleSchema.parse(l);
      if (archive.value.userId !== user.id || archive.mutationId !== lifecycle.mutationId || lifecycle.value !== 'deleted') throw new LmsRequestError('INVALID_RESPONSE');
      const deletedAt = lifecycle.deletedAt ?? lifecycle.updatedAt;
      const item = {...archive.value,deletedAt,expiresAt:lifecycle.expiresAt ?? trashExpiry(deletedAt)};
      revision++; report = {...report,items:[item,...report.items.filter(i=>i.entityId!==item.entityId)]}; emit();
    },
  };
}
