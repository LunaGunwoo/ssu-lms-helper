import { z } from 'zod';

const isoDateSchema = z.iso.datetime({ offset: true });
export const dateSchema = z.unknown().optional().transform(value => {
  if (value === null) return { kind: 'none' } as const;
  const parsed = isoDateSchema.safeParse(value);
  if (parsed.success) return { kind: 'known', at: new Date(parsed.data).toISOString() } as const;
  return { kind: 'unknown', reason: value === undefined ? 'missing' : 'invalid' } as const;
});
export const booleanSchema = z.unknown().optional().transform(value => typeof value === 'boolean' ? value : null);
