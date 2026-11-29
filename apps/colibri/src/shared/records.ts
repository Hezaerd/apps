import { z } from 'zod';

import { aisleIdSchema } from './groceries.ts';

export const memberIdSchema = z.string().min(1).brand<'MemberId'>();
export type MemberId = z.infer<typeof memberIdSchema>;

export const isoDateSchema = z.iso.date().brand<'IsoDate'>();
export type IsoDate = z.infer<typeof isoDateSchema>;

export const weekdaySchema = z.union([
  z.literal(0),
  z.literal(1),
  z.literal(2),
  z.literal(3),
  z.literal(4),
  z.literal(5),
  z.literal(6),
]);
export type Weekday = z.infer<typeof weekdaySchema>;

export const MEMBER_COLORS = ['rose', 'ciel', 'menthe', 'lilas', 'beurre', 'peche'] as const;
export const memberColorSchema = z.enum(MEMBER_COLORS);
export const memberSchema = z.object({
  id: memberIdSchema,
  name: z.string().min(1),
  color: memberColorSchema,
});
export type Member = z.infer<typeof memberSchema>;

export type OccurrenceKey = `${string}:${IsoDate}` | `${string}:${IsoDate}:${number}`;

export function parseIsoDate(value: string): IsoDate {
  return isoDateSchema.parse(value);
}

export function parseOccurrenceKey(value: string): OccurrenceKey {
  const match = /^([^:]+):(\d{4}-\d{2}-\d{2})(?::([1-3]))?$/.exec(value);
  if (!match) throw new Error('Invalid occurrence key');
  return `${match[1]}:${parseIsoDate(match[2]!)}${match[3] ? `:${match[3]}` : ''}` as OccurrenceKey;
}

export const occurrenceKeySchema = z.string().transform((value, ctx) => {
  try {
    return parseOccurrenceKey(value);
  } catch {
    ctx.addIssue({ code: 'custom', message: 'Invalid occurrence key' });
    return z.NEVER;
  }
});

export const clockSchema = z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/);
export type Clock = z.infer<typeof clockSchema>;

const every = z.int().min(1).max(12);
export const scheduleSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('days'),
    days: z
      .array(weekdaySchema)
      .min(1)
      .refine((days) => new Set(days).size === days.length, {
        message: 'Weekdays must be unique',
      }),
    every,
  }),
  z.object({ kind: z.literal('free'), every }),
]);

export const choreSchema = z.preprocess(
  (value) => {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) return value;
    const row = value as Record<string, unknown>;
    return {
      ...row,
      schedule: 'schedule' in row ? row.schedule : { kind: 'days', days: row.days, every: 1 },
      times: 'times' in row ? row.times : [row.time ?? null],
    };
  },
  z
    .object({
      id: z
        .string()
        .min(1)
        .regex(/^[^:]+$/),
      title: z.string().min(1),
      emoji: z.string().min(1),
      schedule: scheduleSchema,
      start: isoDateSchema,
      turns: z.enum(['each', 'week']).default('each'),
      rotation: z.array(memberIdSchema),
      times: z
        .array(clockSchema.nullable())
        .min(1)
        .max(4)
        .refine(
          (times) =>
            new Set(times.filter((time) => time !== null)).size ===
            times.filter((time) => time !== null).length,
          { message: 'Clock times must be unique' },
        )
        .transform((times) => times.toSorted((a, b) => (a ?? '24:00').localeCompare(b ?? '24:00'))),
      remind: z.boolean(),
      archived: z.boolean(),
    })
    .refine(({ schedule, times }) => schedule.kind === 'days' || times.length === 1, {
      path: ['times'],
      message: 'Chores without fixed days must have one time slot',
    })
    .transform((chore) =>
      chore.schedule.kind === 'free' ? { ...chore, turns: 'each' as const } : chore,
    ),
);
export type Chore = z.infer<typeof choreSchema>;

export const overrideSchema = z.object({
  key: occurrenceKeySchema,
  assignee: memberIdSchema,
  by: memberIdSchema,
});
export type Override = z.infer<typeof overrideSchema>;

export const completionSchema = z.object({
  key: occurrenceKeySchema,
  by: memberIdSchema,
  at: z.number().finite().nonnegative(),
  on: isoDateSchema.optional(),
});
export type Completion = z.infer<typeof completionSchema>;

export const grocerySchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1).max(80),
  aisle: aisleIdSchema,
  qty: z.string().min(1).max(30).optional(),
  status: z.enum(['needed', 'cart', 'stocked']),
  by: memberIdSchema,
});
export type Grocery = z.infer<typeof grocerySchema>;

export const claimSchema = z.object({
  aisle: aisleIdSchema,
  by: memberIdSchema,
});
export type Claim = z.infer<typeof claimSchema>;

/** The latest « Relancer » of an occurrence. Only the server writes it, so nobody can forge one. */
export const nudgeSchema = z.object({
  key: occurrenceKeySchema,
  from: memberIdSchema,
  to: memberIdSchema,
  at: z.number().finite().nonnegative(),
});
export type Nudge = z.infer<typeof nudgeSchema>;

/**
 * Every synced collection and who may write its rows: only the server (`server`), any member
 * (`member`), or only the member the row names in `by` (`author`).
 */
export const COLLECTIONS = {
  groceries: { schema: grocerySchema, key: 'id', writer: 'member' },
  claims: { schema: claimSchema, key: 'aisle', writer: 'member' },
  members: { schema: memberSchema, key: 'id', writer: 'server' },
  chores: { schema: choreSchema, key: 'id', writer: 'member' },
  overrides: { schema: overrideSchema, key: 'key', writer: 'author' },
  completions: { schema: completionSchema, key: 'key', writer: 'author' },
  nudges: { schema: nudgeSchema, key: 'key', writer: 'server' },
} as const satisfies Record<
  string,
  { schema: z.ZodType; key: string; writer: 'server' | 'member' | 'author' }
>;
export type CollectionName = keyof typeof COLLECTIONS;
