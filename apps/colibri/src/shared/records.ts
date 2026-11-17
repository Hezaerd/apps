import { z } from 'zod';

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

export type OccurrenceKey = `${string}:${IsoDate}`;

export function parseIsoDate(value: string): IsoDate {
  return isoDateSchema.parse(value);
}

export function parseOccurrenceKey(value: string): OccurrenceKey {
  const match = /^([^:]+):(\d{4}-\d{2}-\d{2})$/.exec(value);
  if (!match) throw new Error('Invalid occurrence key');
  return `${match[1]}:${parseIsoDate(match[2]!)}`;
}

export const occurrenceKeySchema = z.string().transform((value, ctx) => {
  try {
    return parseOccurrenceKey(value);
  } catch {
    ctx.addIssue({ code: 'custom', message: 'Invalid occurrence key' });
    return z.NEVER;
  }
});

export const choreSchema = z.object({
  id: z
    .string()
    .min(1)
    .regex(/^[^:]+$/),
  title: z.string().min(1),
  emoji: z.string().min(1),
  days: z
    .array(weekdaySchema)
    .min(1)
    .refine((days) => new Set(days).size === days.length, {
      message: 'Weekdays must be unique',
    }),
  start: isoDateSchema,
  turns: z.enum(['each', 'week']).default('each'),
  rotation: z.tuple([memberIdSchema], memberIdSchema),
  time: z
    .string()
    .regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/)
    .optional(),
  remind: z.boolean(),
  archived: z.boolean(),
});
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
});
export type Completion = z.infer<typeof completionSchema>;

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
