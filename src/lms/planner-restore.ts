import {readPlannerJournal} from './planner-journal';
import { z } from 'zod';
import { browser } from 'wxt/browser';
import { accountKey, sourceKey } from '../personal/model';
import { bindingSchema, plannerEntities, withPlannerLock } from './planner-binding';
import { archiveSchema, lifecycleSchema, trashExpiry } from './trash';
import { getCurrentUser, type CurrentUser } from './current-user';
import { getPlannerNotes, readNoteBaseline, overrideSchema, noteSchema, setPlannerNoteCompletion, type PlannerNote } from './planner';
import { deleteExpiredArchive, getJson, LmsRequestError, requestPlannerArchive, requestPlannerNote, requestPlannerNoteOverride, requestTrashCollection } from './client';
const journalSchema = z.object({ account: z.string(), entityId: z.string(), requestId: z.uuid(), archive: archiveSchema,
    deletedAt: z.string(), expiresAt: z.string(), baseline: z.array(z.string()), sent: z.boolean(), noteId: z.string().optional(), common: z.boolean(), phase: z.enum(["created", "completed", "active"]).optional() });
type Journal = z.infer<typeof journalSchema>;
export type RestoreState = {
    noteId?: string;
    saving: boolean;
    uncertain: boolean;
    message: string;
    candidates?: PlannerNote[];
    reviewed?: boolean;
};
export type RestoreActions = {
    restore: (entity: string) => Promise<void>;
    recheck: (entity: string) => Promise<void>;
    connect: (entity: string, id: string) => Promise<void>;
    retry: (entity: string) => Promise<void>;
};
const envelope = z.object({ data: z.unknown() });
export function startPlannerRestore(user: CurrentUser, signal: AbortSignal, publish: (states: Record<string, RestoreState>) => void, accept: (note: PlannerNote) => void, restored: (entity?: string) => void, fatal: () => void) {
    let account = '', ready = false;
    const pending = new Map<string, Journal>(), states: Record<string, RestoreState> = {};
    const noticeTimers = new Set<ReturnType<typeof setTimeout>>();
    signal.addEventListener('abort', () => {
        noticeTimers.forEach(clearTimeout);
        noticeTimers.clear();
    }, { once: true });
    const key = (entity: string) => `plannerRestore:${account}:${sourceKey(entity)}`;
    const emit = () => { for (const [entity, r] of pending)
        if (r.noteId && states[entity])
            states[entity]!.noteId = r.noteId; if (!signal.aborted)
        publish({ ...states }); };
    const verify = async () => { const actual = await getCurrentUser(signal); signal.throwIfAborted(); if (actual.id !== user.id || actual.loginId !== user.loginId)
        throw new LmsRequestError('ACCOUNT_CHANGED'); };
    const read = async (entity: string, area: 'archives' | 'lifecycle' | 'binding' | 'manual') => {
        const result = await requestPlannerArchive(sourceKey(entity), area, 'GET', signal);
        signal.throwIfAborted();
        if (new TextEncoder().encode(JSON.stringify(result)).length > 128 * 1024)
            throw new LmsRequestError('INVALID_RESPONSE');
        return result === null ? null : envelope.parse(result).data;
    };
    const write = async (r: Journal, area: 'binding' | 'lifecycle', value: unknown) => {
        const actual = envelope.parse(await requestPlannerArchive(sourceKey(r.entityId), area, 'PUT', signal, value)).data;
        const schema = area === 'binding' ? bindingSchema : lifecycleSchema;
        if (JSON.stringify(schema.parse(actual)) !== JSON.stringify(schema.parse(value)))
            throw new LmsRequestError('INVALID_RESPONSE');
    };
    const persist = async (r: Journal) => { await browser.storage.local.set({ [key(r.entityId)]: r }); pending.set(r.entityId, r); emit(); signal.throwIfAborted(); };
    const binding = (r: Journal, stage: 'restoring' | 'active') => ({ schemaVersion: 1, mutationId: r.requestId, updatedAt: new Date().toISOString(), value: {
            entityId: r.entityId, plannerNoteId: r.noteId ?? null, previousPlannerNoteId: r.archive.value.id, archiveMutationId: r.archive.mutationId, stage
        } });
    const life = (r: Journal, value: 'restoring' | 'active') => ({ schemaVersion: 1, mutationId: r.requestId, updatedAt: new Date().toISOString(), value, deletedAt: r.deletedAt, expiresAt: r.expiresAt });
    const ownership = async (r: Journal) => {
        const metadata = z.object({binding:bindingSchema,lifecycle:lifecycleSchema}).parse(await read(r.entityId, 'manual'));
        const b = metadata.binding, l = metadata.lifecycle;
        if (b.value.entityId !== r.entityId || b.value.archiveMutationId !== r.archive.mutationId || (r.noteId && b.value.plannerNoteId && r.noteId !== b.value.plannerNoteId) || b.mutationId !== r.requestId || l.mutationId !== r.requestId || !['restoring', 'active'].includes(l.value))
            throw new LmsRequestError('STORAGE_CONFLICT');
        return metadata;
    };
    const clear = async (r: Journal) => { await browser.storage.local.remove(key(r.entityId)); pending.delete(r.entityId); };
    const finish = async (r: Journal, fresh?: PlannerNote) => {
        let note = fresh;
        let completed = false;
        if (!note) {
            const metadata = await ownership(r);
            completed = metadata.lifecycle.value === 'active';
            const result = await getPlannerNotes(user, signal);
            await verify();
            note = result.items.find(n => n.id === r.noteId);
        }
        if (!note || note.markedComplete === null) throw new LmsRequestError('INVALID_RESPONSE');
        if (!completed && note.markedComplete !== r.archive.value.markedComplete) {
            if (fresh) {
                const rawOverride = await requestPlannerNoteOverride(null, note.id, r.archive.value.markedComplete, false, signal);
                const type = z.object({plannable_type:z.string()}).parse(rawOverride).plannable_type;
                if (type.replaceAll("_", "").toLowerCase() !== "plannernote") throw new LmsRequestError("INVALID_RESPONSE");
                const saved = overrideSchema.parse(rawOverride);
                if (saved.user_id !== user.id || saved.plannable_id !== note.id || saved.marked_complete !== r.archive.value.markedComplete) throw new LmsRequestError('INVALID_RESPONSE');
                note = {...note, markedComplete:saved.marked_complete, override:{id:saved.id,dismissed:saved.dismissed}};
            } else note = await setPlannerNoteCompletion(user, note, r.archive.value.markedComplete, signal);
        }
        if (!completed) {
        r.phase = 'completed'; await persist(r);
        if (!fresh) await verify();
        await ownership(r);
        await write(r, 'binding', binding(r, 'active'));
        await write(r, 'lifecycle', life(r, 'active'));
        }
        r.phase = "active"; await persist(r);

        const a = await read(r.entityId, 'archives');
        if (a !== null) {
            if (archiveSchema.parse(a).mutationId !== r.archive.mutationId)
                throw new LmsRequestError('STORAGE_CONFLICT');
            try {
                const removed = archiveSchema.parse(envelope.parse(await deleteExpiredArchive(sourceKey(r.entityId), signal)).data);
                if (removed.mutationId !== r.archive.mutationId) throw new LmsRequestError('INVALID_RESPONSE');
            } catch (error) {
                await verify();
                if (await read(r.entityId, 'archives') !== null) throw error;
            }
        }
        await verify();
        accept(note);
        restored(r.entityId);
        await clear(r);
        const notice = states[r.entityId] = { saving: false, uncertain: false, message: r.common ? '공통 개인 할 일로 복원했습니다.' : '복원했습니다.' };
        if (!signal.aborted) {
            const timer = setTimeout(() => {
                noticeTimers.delete(timer);
                if (states[r.entityId] === notice) {
                    delete states[r.entityId];
                    emit();
                }
            }, 3000);
            noticeTimers.add(timer);
        }
    };
    const send = async (r: Journal, prepared = false) => {
        if (!prepared) {
        const existing = lifecycleSchema.parse(await read(r.entityId, 'lifecycle'));
        if (!(existing.value === 'deleted' && existing.mutationId === r.archive.mutationId) && !(existing.value === 'restoring' && existing.mutationId === r.requestId))
            throw new LmsRequestError('STORAGE_CONFLICT');
        await verify();
        }
        await write(r, 'binding', binding(r, 'restoring'));
        await write(r, 'lifecycle', life(r, 'restoring'));
        await ownership(r);
        await verify();
        r.sent = true;
        await persist(r);
        const v = r.archive.value;
        if (v.due.kind !== 'known')
            throw new LmsRequestError('INVALID_RESPONSE');
        const raw = await requestPlannerNote({ title: v.title, details: v.details, todoDate: v.due.at, courseId: r.common ? null : v.courseId,
            ...(!r.common && v.linkedObjectType && v.linkedObjectId ? { linkedObjectType: v.linkedObjectType, linkedObjectId: v.linkedObjectId } : {}) }, signal);
        const note = noteSchema.parse(raw);
        if (note.userId !== user.id)
            throw new LmsRequestError('ACCOUNT_CHANGED');
        if (note.workflowState !== 'active')
            throw new LmsRequestError('INVALID_RESPONSE');
        r.noteId = note.id;
        await persist(r);
        await verify();
        r.phase = 'created'; await persist(r);
        await write(r, 'binding', binding(r, 'restoring'));
        await finish(r, {...note,markedComplete:false,override:null});
    };
    const initialized = (async () => {
        try {
            account = await accountKey(user.id);
            for (const [name, value] of Object.entries(await readPlannerJournal(signal)))
                if (name.startsWith(`plannerRestore:${account}:`)) {
                    const r = journalSchema.parse(value);
                    if (r.account !== account || name !== key(r.entityId) || r.archive.value.userId !== user.id || r.entityId !== r.archive.value.entityId)
                        throw new Error('INVALID_JOURNAL');
                    pending.set(r.entityId, r);
                    states[r.entityId] = { saving: false, uncertain: true, message: '복원 결과 확인 필요 · 다시 확인해 주세요.' };
                }
            ready = true;
        }
        catch {
            states._storage = { saving: false, uncertain: true, message: '복원 요청 기록을 읽지 못했습니다. 새로고침해 주세요.' };
        }
        emit();
    })();
    const run = async (entity: string, work: () => Promise<void>) => {
        await initialized;
        if (!ready || signal.aborted || !/^planner:[1-9]\d*$/.test(entity) || states[entity]?.saving)
            return;
        states[entity] = { ...states[entity], saving: true, uncertain: pending.has(entity), message: '' };
        emit();
        try {
            await withPlannerLock(user.id + ':' + sourceKey(entity), work);
        }
        catch (error) {
            if (error instanceof LmsRequestError && ['ACCOUNT_CHANGED', 'AUTH_REQUIRED'].includes(error.code))
                fatal();
            states[entity] = { saving: false, uncertain: pending.has(entity), message: pending.has(entity) ? '복원 결과 확인 필요 · 다시 확인해 주세요.' : error instanceof Error && error.message === 'NO_DATE' ? '날짜 없는 할 일의 복원은 아직 지원하지 않습니다.' : '복원하지 못했습니다. 보관 기록은 유지됩니다.' };
        }
        finally {
            if (states[entity])
                states[entity]!.saving = false;
            emit();

        }
    };
    const candidates = async (r: Journal) => {
        const result = await getPlannerNotes(user, signal);
        await verify();
        if (result.invalidItems || result.invalidOverrides || result.overrideError)
            throw new LmsRequestError('INVALID_RESPONSE');
        const resolve = plannerEntities(await requestTrashCollection('manual', signal));
        const items: PlannerNote[] = [];
        for (const note of result.items)
            if (!r.baseline.includes(note.id) && note.id !== r.archive.value.id && resolve(note.id) === `planner:${note.id}`)
                items.push(note);
        await verify();
        return items;
    };
    return {
        restore: (entity: string) => run(entity, async () => {
            if (pending.has(entity))
                throw new LmsRequestError('INVALID_RESPONSE');
            const archive = archiveSchema.parse(await read(entity, 'archives')), l = z.object({lifecycle:lifecycleSchema}).parse(await read(entity, 'manual')).lifecycle;
            if (archive.value.userId !== user.id) throw new LmsRequestError('ACCOUNT_CHANGED');
            if (archive.value.entityId !== entity || archive.mutationId !== l.mutationId || l.value !== 'deleted')
                throw new LmsRequestError('INVALID_RESPONSE');
            const deletedAt = l.deletedAt ?? l.updatedAt, expiresAt = l.expiresAt ?? trashExpiry(deletedAt);
            if (expiresAt !== trashExpiry(deletedAt) || Date.parse(expiresAt) <= Date.now())
                throw new LmsRequestError('INVALID_RESPONSE');
            if (archive.value.due.kind !== 'known')
                throw new Error('NO_DATE');
            if (!!archive.value.linkedObjectType !== !!archive.value.linkedObjectId)
                throw new LmsRequestError('INVALID_RESPONSE');
            const baseline = await readNoteBaseline(user, signal);
            if (baseline.some(n => n.id === archive.value.id))
                throw new LmsRequestError('INVALID_RESPONSE');
            let common = false;
            if (archive.value.courseId)
                try {
                    await getJson(`/api/v1/courses/${archive.value.courseId}`, signal);
                }
                catch (error) {
                    await verify();
                    if (error instanceof LmsRequestError && [403, 404].includes(error.status ?? 0))
                        common = true;
                    else
                        throw error;
                }
            const r: Journal = { account, entityId: entity, requestId: crypto.randomUUID(), archive, deletedAt, expiresAt, baseline: baseline.map(n => n.id), sent: false, common };
            await verify();
            await persist(r);
            await send(r, true);
        }),
        recheck: (entity: string) => run(entity, async () => {
            const r = pending.get(entity);
            if (!r)
                throw new LmsRequestError('INVALID_RESPONSE');
            if (r.noteId)
                return finish(r);
            if (!r.sent)
                return send(r);
            await ownership(r);
            const b = bindingSchema.parse(await read(entity, 'binding'));
            if (b.value.plannerNoteId) {
                r.noteId = b.value.plannerNoteId;
                await persist(r);
                return finish(r);
            }
            states[entity] = { saving: true, uncertain: true, reviewed: true, candidates: await candidates(r), message: '이미 복원된 항목을 선택해 주세요. 없으면 목록을 확인한 뒤 새로 복원할 수 있습니다.' };
        }),
        connect: (entity: string, id: string) => run(entity, async () => {
            const r = pending.get(entity);
            if (!r || r.noteId || !(await candidates(r)).some(n => n.id === id))
                throw new LmsRequestError('INVALID_RESPONSE');
            await ownership(r);
            r.noteId = id;
            await persist(r);
            await write(r, 'binding', binding(r, 'restoring'));
            await finish(r);
        }),
        retry: (entity: string) => {
            const reviewed = states[entity]?.reviewed;
            return run(entity, async () => {
                const r = pending.get(entity);
                if (!r || r.noteId || !reviewed)
                    throw new LmsRequestError('INVALID_RESPONSE');
                await ownership(r);
                const notes = await getPlannerNotes(user, signal);
                await verify();
                if (notes.invalidItems)
                    throw new LmsRequestError('INVALID_RESPONSE');
                r.baseline = notes.items.map(n => n.id);
                r.sent = false;
                await persist(r);
                await send(r);
            });
        },
    } satisfies RestoreActions;
}
