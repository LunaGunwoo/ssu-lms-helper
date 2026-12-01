import { visiblePoll } from './visible-poll';
import { bindingSchema, withPlannerLock } from './planner-binding';
import { z } from "zod";
import { sourceKey } from "../personal/model";
import {
  canvasPageUrl,
  claimPlannerArchive,
  deleteExpiredArchive,
  getJsonPage,
  LmsRequestError,
  releasePlannerArchive,
  requestPlannerArchive,
  requestPlannerArchiveBody,
  requestPlannerArchiveBucket,
  requestPlannerArchiveRecord,
  requestTrashCollection,
} from "./client";
import { getCurrentUser, type CurrentUser } from "./current-user";
import { noteSchema } from "./planner";
import { memoFileReference, removePlannerMemoFile, verifyPlannerMemoAbsent } from "./planner-file";
import { clearDeletedPlannerOriginal, readDeletedPlannerOriginal } from "./planner-erasure";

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
const archiveHeader = z.object({
  mutationId: z.uuid(),
  updatedAt: iso,
});
const archiveValue = z.object({
  entityId: z.string().regex(/^planner:[1-9]\d*$/),
  id: z.string().regex(/^[1-9]\d*$/),
  userId: z.string(),
  title: z.string().min(1),
  courseId: z.string().regex(/^[1-9]\d*$/).nullable(),
  due: dueSchema,
  markedComplete: z.boolean(),
  linkedObjectType: z.enum(["announcement", "assignment", "discussion_topic", "wiki_page", "quiz"]).nullish(),
  linkedObjectId: z.union([z.string().regex(/^[1-9]\d*$/), z.number().int().positive().transform(String)]).nullish(),
});
export const archiveSchema = z.discriminatedUnion("schemaVersion", [
  archiveHeader.extend({ schemaVersion: z.literal(1), value: archiveValue.extend({ details: z.string() }) }),
  archiveHeader.extend({ schemaVersion: z.literal(2), value: archiveValue.extend({ details: z.null() }) }),
  archiveHeader.extend({ schemaVersion: z.literal(3), value: archiveValue.extend({ details: z.string() }) }),
]);
type Archive = z.infer<typeof archiveSchema>;
type ArchiveLocation = Pick<Archive, "schemaVersion" | "mutationId">;
const summarySchema = archiveValue.omit({ linkedObjectType: true, linkedObjectId: true })
  .extend({ memoFileDetails: z.string().refine(details => !!memoFileReference(details)).optional() });
const archiveReference = z.object({ mutationId: z.uuid(), summary: summarySchema });
export function summarizeArchive(archive: Archive) {
  const details = archive.value.details;
  return { mutationId: archive.mutationId, summary: summarySchema.parse({
    ...archive.value,
    ...(details && memoFileReference(details) ? { memoFileDetails: details } : {}),
  }) };
}
const archiveBodySchema = z.object({ userId: z.string(), mutationId: z.uuid(), details: z.string() });

async function readArchiveBody(key: string, mutationId: string, userId: string, signal: AbortSignal) {
  const response = await requestPlannerArchiveBody(key, mutationId, "GET", signal);
  const body = archiveBodySchema.parse(envelope.parse(response).data);
  if (body.userId !== userId) throw new LmsRequestError("ACCOUNT_CHANGED");
  if (body.mutationId !== mutationId) throw new LmsRequestError("INVALID_RESPONSE");
  return body.details;
}

export async function readStoredArchive(
  key: string,
  userId: string,
  signal: AbortSignal,
  location?: ArchiveLocation,
) {
  const recorded = location?.schemaVersion === 3;
  const response = recorded
    ? await requestPlannerArchiveRecord("archive_records", key, location.mutationId, "GET", signal)
    : await requestPlannerArchive(key, "archives", "GET", signal);
  if (response === null) return null;
  const archive = archiveSchema.parse(envelope.parse(response).data);
  if (archive.value.userId !== userId) throw new LmsRequestError("ACCOUNT_CHANGED");
  if (sourceKey(archive.value.entityId) !== key)
    throw new LmsRequestError("INVALID_RESPONSE");
  if (
    (archive.schemaVersion === 3) !== recorded ||
    (location && (archive.schemaVersion !== location.schemaVersion || archive.mutationId !== location.mutationId))
  ) throw new LmsRequestError("STORAGE_CONFLICT");
  return archive;
}

export async function readArchivedMemo(key: string, archive: Archive, userId: string, signal: AbortSignal) {
  return archive.schemaVersion === 2
    ? readArchiveBody(key, archive.mutationId, userId, signal)
    : archive.value.details;
}

async function removeConfirmed(
  remove: () => Promise<unknown>,
  validate: (data: unknown) => void,
  read: () => Promise<unknown>,
) {
  try {
    validate(envelope.parse(await remove()).data);
  } catch (error) {
    if (error instanceof LmsRequestError && error.code === "ACCOUNT_CHANGED") throw error;
    if (await read() !== null) throw error;
  }
}

export async function removeStoredArchive(key: string, location: ArchiveLocation, userId: string, signal: AbortSignal) {
  const read = () => readStoredArchive(key, userId, signal, location);
  if (location.schemaVersion !== 3) {
    // Legacy headers share a mutable key. Check their mutation before removing either value.
    const header = await read();
    if (location.schemaVersion === 2) {
      await removeConfirmed(
        () => requestPlannerArchiveBody(key, location.mutationId, "DELETE", signal),
        (data) => {
          const body = archiveBodySchema.parse(data);
          if (body.userId !== userId) throw new LmsRequestError("ACCOUNT_CHANGED");
          if (body.mutationId !== location.mutationId) throw new LmsRequestError("STORAGE_CONFLICT");
        },
        () => requestPlannerArchiveBody(key, location.mutationId, "GET", signal),
      );
    }
    if (header === null) return;
  }
  await removeConfirmed(
    () => location.schemaVersion === 3
      ? requestPlannerArchiveRecord("archive_records", key, location.mutationId, "DELETE", signal)
      : deleteExpiredArchive(key, signal),
    (data) => {
      const archive = archiveSchema.parse(data);
      if (archive.value.userId !== userId) throw new LmsRequestError("ACCOUNT_CHANGED");
      if (sourceKey(archive.value.entityId) !== key ||
          archive.mutationId !== location.mutationId || archive.schemaVersion !== location.schemaVersion)
        throw new LmsRequestError("STORAGE_CONFLICT");
    },
    read,
  );
}
export const lifecycleSchema = z.object({
  schemaVersion: z.literal(1),
  mutationId: z.uuid(),
  updatedAt: iso,
  value: z.enum(["active", "deleting", "deleted", "restoring", "expired", "purging"]),
  deletedAt: iso.optional(),
  expiresAt: iso.optional(),
  archive: archiveReference.optional(),
  archiveCleaned: z.literal(true).optional(),
  purge: z.object({
    noteId: z.string().regex(/^[1-9]\d*$/),
    memoFileDetails: z.string().refine(details => !!memoFileReference(details)).optional(),
  }).optional(),
});
export type ArchiveLifecycle = z.infer<typeof lifecycleSchema>;
export const archiveMetadata = z.object({
  lifecycle: lifecycleSchema.optional(),
  binding: bindingSchema.optional(),
});

export async function writeArchiveLifecycle(key: string, lifecycle: ArchiveLifecycle, signal: AbortSignal) {
  const value = lifecycleSchema.parse(lifecycle);
  const saved = envelope.parse(await requestPlannerArchive(key, "lifecycle", "PUT", signal, value)).data;
  if (JSON.stringify(lifecycleSchema.parse(saved)) !== JSON.stringify(value))
    throw new LmsRequestError("INVALID_RESPONSE");
  return value;
}

export async function finishArchiveCleanup(
  key: string,
  lifecycle: ArchiveLifecycle,
  location: ArchiveLocation,
  userId: string,
  signal: AbortSignal,
  verify: () => Promise<void>,
) {
  await verify();
  await removeStoredArchive(key, location, userId, signal);
  await verify();
  const response = await requestPlannerArchive(key, "lifecycle", "GET", signal);
  const current = lifecycleSchema.parse(envelope.parse(response).data);
  if (current.mutationId !== lifecycle.mutationId || current.value !== lifecycle.value ||
      current.archive?.mutationId !== lifecycle.archive?.mutationId)
    throw new LmsRequestError("STORAGE_CONFLICT");
  const { archive: _, ...marker } = current;
  if (!current.archiveCleaned)
    await writeArchiveLifecycle(key, { ...marker, archiveCleaned: true }, signal);
}

export type TrashItem = z.infer<typeof summarySchema> & {
  details: string | null;
  archiveMutationId?: string;
  archiveVersion?: 2 | 3;
  deletedAt: string;
  expiresAt: string;
  restoring?: boolean;
};
export type TrashReport = {
  status: "loading" | "confirmed" | "partial" | "failed";
  items: TrashItem[];
  pending: number;
  purgePending?: number;
};
export type PurgeAction = (entity: string, mutationId: string) => Promise<"done" | "pending" | "failed">;
export type LegacyArchiveCache = Map<string, { mutationId: string; archive: Archive | null }>;
function decode(
  key: string,
  reference: z.infer<typeof archiveReference>,
  lifecycle: ArchiveLifecycle,
  user: CurrentUser,
  b: z.infer<typeof bindingSchema> | undefined,
  schemaVersion: ArchiveLocation["schemaVersion"],
  details: string | null,
): TrashItem | null {
  const { summary: value, mutationId } = reference;
  if (value.userId !== user.id) throw new LmsRequestError("ACCOUNT_CHANGED");
  if (
    !/^planner:[1-9]\d*$/.test(value.entityId) ||
    sourceKey(value.entityId) !== key
  )
    throw new LmsRequestError("INVALID_RESPONSE");
  const restoring = lifecycle.value === "restoring" && b?.mutationId === lifecycle.mutationId && b.value.archiveMutationId === mutationId && b.value.entityId === value.entityId;
  if (value.entityId !== `planner:${value.id}` && (!b || b.value.entityId !== value.entityId || b.value.plannerNoteId !== value.id && b.value.previousPlannerNoteId !== value.id)) throw new LmsRequestError("INVALID_RESPONSE");
  if (!restoring && (
    lifecycle.mutationId !== mutationId ||
    !["deleted", "expired"].includes(lifecycle.value)
  ))
    return null;
  const deletedAt = lifecycle.deletedAt ?? lifecycle.updatedAt,
    expiresAt = lifecycle.expiresAt ?? trashExpiry(deletedAt);
  if (expiresAt !== trashExpiry(deletedAt))
    throw new LmsRequestError("INVALID_RESPONSE");
  return {
    ...value,
    details,
    deletedAt,
    expiresAt,
    ...(schemaVersion === 1 ? {} : { archiveMutationId: mutationId, archiveVersion: schemaVersion }),
    ...(restoring ? { restoring: true } : {}),
  };
}
export function startTrash(
  user: CurrentUser,
  signal: AbortSignal,
  publish: (report: TrashReport) => void,
  fatal: () => void,
  legacyRecords: LegacyArchiveCache = new Map(),
) {
  let report: TrashReport = { status: "loading", items: [], pending: 0 },
    running = false,
    refreshRequested = false,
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
  const readManual = async () => {
    const result = await requestTrashCollection("manual", signal);
    if (result === null) return {};
    if (
      new TextEncoder().encode(JSON.stringify(result)).length >
      5 * 1024 * 1024
    )
      throw new LmsRequestError("INVALID_RESPONSE");
    return z.record(z.string(), z.unknown()).parse(envelope.parse(result).data);
  };
  const readMetadata = async (key: string) => {
    const remote = await requestPlannerArchive(key, "manual", "GET", signal);
    if (remote === null) return null;
    return archiveMetadata.extend({
      claims: z.record(z.uuid(), z.object({ claimed: z.literal(true) })).optional(),
    }).strict().parse(envelope.parse(remote).data);
  };
  const readArchiveBucket = async (key: string) => {
    const remote = await requestPlannerArchiveBucket(key, signal);
    return remote === null ? {} : z.record(z.uuid(), z.unknown()).parse(envelope.parse(remote).data);
  };
  const erase = async (
    key: string,
    entity: string,
    mutationId: string,
    trigger: "confirmed" | "expiry" | "resume",
    started?: () => void,
  ) =>
    withPlannerLock(user.id + ":" + key, async () => {
      await verify();
      let metadata = await readMetadata(key);
      let lifecycle = metadata?.lifecycle;
      if (!lifecycle || lifecycle.mutationId !== mutationId || lifecycle.archiveCleaned ||
          (lifecycle.value !== "purging" && (lifecycle.value !== "deleted" || trigger === "resume"))) {
        if (trigger !== "confirmed") return;
        throw new LmsRequestError("STORAGE_CONFLICT");
      }
      const location = { schemaVersion: 3 as const, mutationId };
      if (lifecycle.value === "deleted") {
        if (!lifecycle.archive || lifecycle.archive.mutationId !== mutationId)
          throw new LmsRequestError("STORAGE_CONFLICT");
        const item = decode(key, lifecycle.archive, lifecycle, user, metadata?.binding, 3, null);
        if (!item || item.entityId !== entity) throw new LmsRequestError("INVALID_RESPONSE");
        if (trigger === "expiry" && Date.parse(item.expiresAt) > Date.now()) return;
        const archive = await readStoredArchive(key, user.id, signal, location);
        if (!archive || archive.schemaVersion !== 3 ||
            archive.value.entityId !== entity || item.id !== archive.value.id ||
            JSON.stringify(lifecycle.archive) !== JSON.stringify(summarizeArchive(archive)))
          throw new LmsRequestError("INVALID_RESPONSE");
        await readDeletedPlannerOriginal(user, item.id, signal);
        await verify();
        await claimPlannerArchive(key, mutationId, signal);
        metadata = await readMetadata(key);
        if (JSON.stringify(metadata?.lifecycle) !== JSON.stringify(lifecycle)) {
          await releasePlannerArchive(key, mutationId, signal);
          if (trigger === "expiry") return;
          throw new LmsRequestError("STORAGE_CONFLICT");
        }
        const clearing: ArchiveLifecycle = {
          schemaVersion: 1,
          mutationId,
          updatedAt: new Date().toISOString(),
          value: "purging",
          purge: {
            noteId: item.id,
            ...(item.memoFileDetails ? { memoFileDetails: item.memoFileDetails } : {}),
          },
        };
        try {
          lifecycle = await writeArchiveLifecycle(key, clearing, signal);
        } catch (error) {
          if (error instanceof LmsRequestError && ["ACCOUNT_CHANGED", "AUTH_REQUIRED"].includes(error.code)) throw error;
          const latest = await readMetadata(key);
          if (JSON.stringify(latest?.lifecycle) !== JSON.stringify(clearing)) throw error;
          lifecycle = clearing;
          metadata = latest;
        }
      }
      const task = lifecycle.purge;
      const binding = metadata?.binding;
      if (!task || !metadata?.claims?.[mutationId] ||
          (binding ? binding.value.entityId !== entity || binding.value.stage !== "active" ||
            binding.value.plannerNoteId !== task.noteId : entity !== `planner:${task.noteId}`))
        throw new LmsRequestError("STORAGE_CONFLICT");
      started?.();
      const records = await readArchiveBucket(key);
      if (Object.keys(records).some(id => id !== mutationId)) throw new LmsRequestError("STORAGE_CONFLICT");
      const archive = Object.hasOwn(records, mutationId) ? archiveSchema.parse(records[mutationId]) : null;
      if (archive) {
        if (archive.value.userId !== user.id) throw new LmsRequestError("ACCOUNT_CHANGED");
        if (archive.schemaVersion !== 3 || archive.mutationId !== mutationId || archive.value.id !== task.noteId ||
            archive.value.entityId !== entity || summarizeArchive(archive).summary.memoFileDetails !== task.memoFileDetails)
          throw new LmsRequestError("STORAGE_CONFLICT");
      }
      const originals = new Set([task.noteId]);
      if (binding) {
        originals.add(entity.slice("planner:".length));
        originals.add(binding.value.previousPlannerNoteId);
      }
      for (const id of originals) await clearDeletedPlannerOriginal(user, id, signal, verify);
      if (task.memoFileDetails) {
        await removePlannerMemoFile(user, task.memoFileDetails, signal);
        await verifyPlannerMemoAbsent(user, task.memoFileDetails, signal);
      }
      await verify();
      if (archive) await removeStoredArchive(key, location, user.id, signal);
      if (Object.keys(await readArchiveBucket(key)).length) throw new LmsRequestError("STORAGE_CONFLICT");
      const current = await readMetadata(key);
      if (!current) {
        await verify();
        return;
      }
      if (JSON.stringify(current.lifecycle) !== JSON.stringify(lifecycle) ||
          JSON.stringify(current.binding) !== JSON.stringify(binding))
        throw new LmsRequestError("STORAGE_CONFLICT");
      await verify();
      await removeConfirmed(
        () => requestPlannerArchive(key, "manual", "DELETE", signal),
        data => {
          if (JSON.stringify(archiveMetadata.parse(data).lifecycle) !== JSON.stringify(lifecycle))
            throw new LmsRequestError("STORAGE_CONFLICT");
        },
        () => readMetadata(key),
      );
      if (await readMetadata(key) !== null) throw new LmsRequestError("STORAGE_CONFLICT");
      await verify();
    });
  const permanent: PurgeAction = async (entity, mutationId) => {
    if (signal.aborted || restoring.has(entity) || !/^planner:[1-9]\d*$/.test(entity) || !z.uuid().safeParse(mutationId).success)
      return "failed";
    let started = false;
    try {
      await erase(sourceKey(entity), entity, mutationId, "confirmed", () => {
        started = true;
        revision++;
        report = { ...report, items: report.items.filter(item => item.entityId !== entity) };
        emit();
      });
      return "done";
    } catch (error) {
      if (error instanceof LmsRequestError && ["ACCOUNT_CHANGED", "AUTH_REQUIRED"].includes(error.code)) fatal();
      if (started) {
        report = { ...report, purgePending: (report.purgePending ?? 0) + 1 };
        emit();
      }
      return started ? "pending" : "failed";
    } finally {
      if (running) refreshRequested = true;
      else void refresh();
    }
  };
  const purge = async (key: string, expected: ArchiveLifecycle) => withPlannerLock(user.id + ":" + key, async () => {
    await verify();
    const remote = await requestPlannerArchive(key, "manual", "GET", signal);
    if (remote === null) return;
    const { lifecycle, binding } = archiveMetadata.parse(envelope.parse(remote).data);
    if (!lifecycle || lifecycle.mutationId !== expected.mutationId ||
        lifecycle.archive?.mutationId !== expected.archive?.mutationId ||
        lifecycle.archiveCleaned || !["active", "deleted", "expired"].includes(lifecycle.value)) return;
    const reference = lifecycle.archive;
    if (reference && lifecycle.value === "deleted") return;
    if (reference && reference.summary.userId !== user.id)
      throw new LmsRequestError("ACCOUNT_CHANGED");
    if (reference && sourceKey(reference.summary.entityId) !== key)
      throw new LmsRequestError("INVALID_RESPONSE");
    if (lifecycle.value === "active") {
      if (reference)
        await finishArchiveCleanup(key, lifecycle, { schemaVersion: 3, mutationId: reference.mutationId }, user.id, signal, verify);
      return;
    }
    const archive = reference ? null : await readStoredArchive(key, user.id, signal);
    const item = reference
      ? decode(key, reference, lifecycle, user, binding, 3, null)
      : archive && decode(key, summarizeArchive(archive), lifecycle, user, binding, archive.schemaVersion, null);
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
    if (lifecycle.value !== "expired") {
      await writeArchiveLifecycle(key, expired, signal);
    }
    if (item.memoFileDetails) await removePlannerMemoFile(user, item.memoFileDetails, signal, true);
    const location = reference ? { schemaVersion: 3 as const, mutationId: reference.mutationId } : archive!;
    if (reference) await releasePlannerArchive(key, reference.mutationId, signal);
    await finishArchiveCleanup(key, expired, location, user.id, signal, verify);
  });
  const refresh = async () => {
    if (signal.aborted || running) return;
    running = true;
    const version = revision;
    lastRead = Date.now(); poll.started();
    clearTimeout(expiryTimer);
    try {
      await verify();
      const manual = await readManual();
      const items: TrashItem[] = [];
      const confirmedLegacy: LegacyArchiveCache = new Map();
      let invalid = 0,
        pending = 0,
        purgePending = 0;
      for (const [key, value] of Object.entries(manual)) {
        let erasing = false;
        try {
          const { lifecycle, binding } = archiveMetadata.parse(value);
          if (!lifecycle || lifecycle.archiveCleaned || lifecycle.value === "deleting") continue;
          if (lifecycle.value === "purging") {
            erasing = true;
            const entity = binding?.value.entityId ?? `planner:${lifecycle.purge?.noteId}`;
            if (!lifecycle.purge || sourceKey(entity) !== key) throw new LmsRequestError("INVALID_RESPONSE");
            await erase(key, entity, lifecycle.mutationId, "resume");
            continue;
          }
          const reference = lifecycle.archive;
          if (lifecycle.value === "active" && !reference) continue;
          let item: TrashItem | null = null;
          if (reference) {
            if (lifecycle.value !== "active")
              item = decode(key, reference, lifecycle, user, binding, 3, null);
          } else {
            const mutationId = lifecycle.value === "restoring" ? binding?.value.archiveMutationId : lifecycle.mutationId;
            if (!mutationId) continue;
            const previous = legacyRecords.get(key);
            const archive = previous?.mutationId === mutationId
              ? previous.archive
              : await readStoredArchive(key, user.id, signal);
            if (!archive) {
              if (lifecycle.value === "expired") confirmedLegacy.set(key, { mutationId, archive: null });
              else invalid++;
              continue;
            }
            item = decode(key, summarizeArchive(archive), lifecycle, user, binding, archive.schemaVersion, archive.value.details);
            if (item && (item.restoring || Date.parse(item.expiresAt) > Date.now()))
              confirmedLegacy.set(key, { mutationId, archive });
          }
          const due = item && !item.restoring && Date.parse(item.expiresAt) <= Date.now();
          if (item && due && reference && lifecycle.value === "deleted") {
            erasing = true;
            await erase(key, item.entityId, lifecycle.mutationId, "expiry");
          } else if (lifecycle.value === "active" || due) {
            try {
              await purge(key, lifecycle);
            } catch (error) {
              if (
                error instanceof LmsRequestError &&
                ["ACCOUNT_CHANGED", "AUTH_REQUIRED"].includes(error.code)
              )
                throw error;
              pending++;
            }
          } else if (item) items.push(item);
        } catch (error) {
          if (
            error instanceof LmsRequestError &&
            ["ACCOUNT_CHANGED", "AUTH_REQUIRED"].includes(error.code)
          )
            throw error;
          if (erasing) purgePending++;
          else invalid++;
        }
      }
      items.sort(
        (a, b) =>
          Date.parse(b.expiresAt) - Date.parse(a.expiresAt) ||
          a.title.localeCompare(b.title, "ko") ||
          a.entityId.localeCompare(b.entityId),
      );
      await verify();
      if (version !== revision) return;
      legacyRecords.clear();
      for (const [key, record] of confirmedLegacy) legacyRecords.set(key, record);
      report = { status: invalid ? "partial" : "confirmed", items, pending, ...(purgePending ? { purgePending } : {}) };
      emit();
    } catch (error) {
      if (!signal.aborted) {try {await verify();} catch (accountError) {error=accountError;}}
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
      if (refreshRequested) {
        refreshRequested = false;
        void refresh();
      }
    }
  };
  const poll = visiblePoll(refresh, signal);
  signal.addEventListener('abort', () => clearTimeout(expiryTimer), {once:true});
  emit();
  void refresh();
  return {
    refresh,
    permanent,
    setRestoring(entities: string[]) {if (entities.length === restoring.size && entities.every(e=>restoring.has(e))) return; restoring = new Set(entities); revision++; emit();},
    removeRestored(entity: string) {revision++; report = {...report,items:report.items.filter(i=>i.entityId !== entity)};emit();},
    acceptDeleted(a: unknown, l: unknown) {
      const archive = archiveSchema.parse(a), lifecycle = lifecycleSchema.parse(l);
      if (archive.value.userId !== user.id || archive.mutationId !== lifecycle.mutationId || lifecycle.value !== 'deleted') throw new LmsRequestError('INVALID_RESPONSE');
      const deletedAt = lifecycle.deletedAt ?? lifecycle.updatedAt;
      const item = {
        ...summarizeArchive(archive).summary,
        details: archive.schemaVersion === 1 ? archive.value.details : null,
        deletedAt,
        expiresAt: lifecycle.expiresAt ?? trashExpiry(deletedAt),
        ...(archive.schemaVersion === 1 ? {} : {
          archiveMutationId: archive.mutationId,
          archiveVersion: archive.schemaVersion,
        }),
      };
      revision++; report = {...report,items:[item,...report.items.filter(i=>i.entityId!==item.entityId)]}; emit();
    },
  };
}
