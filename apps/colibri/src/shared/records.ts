import * as z from 'zod/mini';

import { aisleIdSchema } from './groceries.ts';

export const memberIdSchema = z.string().check(z.minLength(1)).brand<'MemberId'>();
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
  name: z.string().check(z.minLength(1)),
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

export const occurrenceKeySchema = z.pipe(
  z.string(),
  z.transform((value: string, ctx) => {
    try {
      return parseOccurrenceKey(value);
    } catch {
      ctx.issues.push({ code: 'custom', message: 'Invalid occurrence key', input: value });
      return z.NEVER;
    }
  }),
);

export const CLOCK_PATTERN = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
export const clockSchema = z.string().check(z.regex(CLOCK_PATTERN));
export type Clock = z.infer<typeof clockSchema>;

const every = z.int().check(z.minimum(1), z.maximum(12));
export const scheduleSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('days'),
    days: z.array(weekdaySchema).check(
      z.minLength(1),
      z.refine((days) => new Set(days).size === days.length, {
        message: 'Weekdays must be unique',
      }),
    ),
    every,
  }),
  z.object({ kind: z.literal('free'), every }),
]);

const choreFields = z
  .object({
    id: z.string().check(z.minLength(1), z.regex(/^[^:]+$/)),
    title: z.string().check(z.minLength(1)),
    emoji: z.string().check(z.minLength(1)),
    schedule: scheduleSchema,
    start: isoDateSchema,
    turns: z.prefault(z.enum(['each', 'week']), 'each'),
    rotation: z.array(memberIdSchema),
    times: z.pipe(
      z.array(z.nullable(clockSchema)).check(
        z.minLength(1),
        z.maxLength(4),
        z.refine(
          (times) =>
            new Set(times.filter((time) => time !== null)).size ===
            times.filter((time) => time !== null).length,
          { message: 'Clock times must be unique' },
        ),
      ),
      z.transform((times: (string | null)[]) =>
        times.toSorted((a, b) => (a ?? '24:00').localeCompare(b ?? '24:00')),
      ),
    ),
    remind: z.boolean(),
    archived: z.boolean(),
  })
  .check(
    z.refine(({ schedule, times }) => schedule.kind === 'days' || times.length === 1, {
      path: ['times'],
      message: 'Chores without fixed days must have one time slot',
    }),
  );

export const choreSchema = z.pipe(
  z.transform((value: unknown) => {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) return value;
    const row = value as Record<string, unknown>;
    return {
      ...row,
      schedule: 'schedule' in row ? row.schedule : { kind: 'days', days: row.days, every: 1 },
      times: 'times' in row ? row.times : [row.time ?? null],
    };
  }),
  z.pipe(
    choreFields,
    z.transform((chore: z.output<typeof choreFields>): z.output<typeof choreFields> =>
      chore.schedule.kind === 'free' ? { ...chore, turns: 'each' } : chore,
    ),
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
  at: z.number().check(z.nonnegative()),
  on: z.optional(isoDateSchema),
});
export type Completion = z.infer<typeof completionSchema>;

export const grocerySchema = z.object({
  id: z.string().check(z.minLength(1)),
  name: z.string().check(z.minLength(1), z.maxLength(80)),
  aisle: aisleIdSchema,
  qty: z.optional(z.string().check(z.minLength(1), z.maxLength(30))),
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
  at: z.number().check(z.nonnegative()),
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
  { schema: z.ZodMiniType; key: string; writer: 'server' | 'member' | 'author' }
>;
export type CollectionName = keyof typeof COLLECTIONS;
