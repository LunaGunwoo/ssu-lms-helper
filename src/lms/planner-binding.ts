import { z } from 'zod';
import { sourceKey } from '../personal/model';
import { LmsRequestError, requestTrashCollection } from './client';
export const bindingSchema = z.object({
    schemaVersion: z.literal(1), mutationId: z.uuid(), updatedAt: z.iso.datetime({ offset: true }),
    value: z.object({ entityId: z.string().regex(/^planner:[1-9]\d*$/), plannerNoteId: z.string().regex(/^[1-9]\d*$/).nullable(),
        previousPlannerNoteId: z.string().regex(/^[1-9]\d*$/), archiveMutationId: z.uuid(), stage: z.enum(['restoring', 'active']) }),
});
export async function plannerEntity(id: string, signal: AbortSignal) {
    const result = await requestTrashCollection('manual', signal);
    if (result === null)
        return `planner:${id}`;
    return plannerEntities(result)(id);
}
export function plannerEntities(result: unknown) {
    if (result === null) return (id: string) => `planner:${id}`;
    const data = z.object({ data: z.record(z.string(), z.unknown()) }).parse(result).data;
    if (new TextEncoder().encode(JSON.stringify(data)).length > 5 * 1024 * 1024)
        throw new LmsRequestError('INVALID_RESPONSE');
    return (id: string) => {
    const matches: string[] = [];
    for (const [key, entry] of Object.entries(data)) {
        const b = z.object({ binding: z.unknown().optional() }).parse(entry).binding;
        if (b === undefined)
            continue;
        const parsed = bindingSchema.parse(b);
        if (key !== sourceKey(parsed.value.entityId))
            throw new LmsRequestError('INVALID_RESPONSE');
        if (parsed.value.plannerNoteId === id) {
            if (parsed.value.stage !== 'active')
                throw new LmsRequestError('INVALID_RESPONSE');
            matches.push(parsed.value.entityId);
        }
    }
    if (matches.length > 1)
        throw new LmsRequestError('INVALID_RESPONSE');
    return matches[0] ?? `planner:${id}`;
    };
}
// Web Locks serialize cooperating Canvas documents; remote operation IDs still need checking.
export async function withPlannerLock<T>(entity: string, work: () => Promise<T>): Promise<T> {
    return await navigator.locks.request('ssu-lms-todo:' + entity, work);
}
