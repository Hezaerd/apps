import { z } from 'zod';

import { DEFAULT_EMOJI } from '../shared/emoji.ts';
import { groceryId, guessAisle } from '../shared/groceries.ts';
import { freeDueDate, occurrenceAt, occurrenceState, occurrencesOn } from '../shared/plan.ts';
import type { SyncRow } from '@hezaerd/sync/protocol';
import {
  choreSchema,
  clockSchema,
  grocerySchema,
  isoDateSchema,
  memberIdSchema,
  occurrenceKeySchema,
  scheduleSchema,
} from '../shared/records.ts';
import type {
  Chore,
  Grocery,
  IsoDate,
  Member,
  MemberId,
  OccurrenceKey,
} from '../shared/records.ts';
import { dayIn } from '../shared/reminders.ts';
import { occurrenceKey as keyOf, scheduleStart } from '../shared/rotation.ts';
import type { AgentSnapshot } from './home.ts';

interface ToolContext {
  me: MemberId;
  snapshot: AgentSnapshot;
  householdName: string;
  now: number;
}

interface ToolResult {
  data: Record<string, unknown>;
  writes?: Omit<SyncRow, 'u'>[];
  nudge?: OccurrenceKey;
}

export class ToolError extends Error {}

function parseToolValue<Schema extends z.core.$ZodType>(
  schema: Schema,
  value: unknown,
): z.output<Schema> {
  const parsed = z.safeParse(schema, value);
  if (!parsed.success) {
    throw new ToolError(
      parsed.error.issues
        .map(({ path, message }) => (path.length ? `${path.join('.')}: ${message}` : message))
        .join('; '),
    );
  }
  return parsed.data;
}

function tool<Input extends z.ZodType>(
  description: string,
  input: Input,
  readOnly: boolean,
  run: (ctx: ToolContext, input: z.output<Input>) => ToolResult,
) {
  return {
    description,
    input,
    readOnly,
    run(ctx: ToolContext, args: unknown): ToolResult {
      return run(ctx, parseToolValue(input, args));
    },
  };
}

const noArgs = z.strictObject({});
const keyInput = z.string().min(1).describe('Occurrence key returned by get_day.');
const memberName = (snapshot: AgentSnapshot, id: MemberId | null) =>
  snapshot.household.members.find((member) => member.id === id)?.name ?? null;
const groceryWrite = (grocery: Grocery) => ({ c: 'groceries', k: grocery.id, v: grocery });

const createChoreInput = z.strictObject({
  title: z.string().trim().min(1),
  emoji: z.string().min(1).optional(),
  schedule: scheduleSchema,
  times: z.array(z.nullable(clockSchema)).optional(),
  rotation: z.array(memberIdSchema).optional(),
  turns: z.enum(['each', 'week']).optional(),
  remind: z.boolean().optional(),
});
const updateChoreInput = createChoreInput.partial().extend({
  id: z.string(),
  archived: z.boolean().optional(),
});
const scheduleHelp =
  'Use {kind:"free", every:1} for a weekly chore with no fixed day. Only fixed days (Sunday 0 through Saturday 6) allow multiple times.';

function buildChore(
  existing: Chore | undefined,
  input: z.output<typeof createChoreInput> & { id: string; archived?: boolean },
  today: IsoDate,
  members: readonly Member[],
): Chore {
  const { id, schedule } = input;
  const memberIds = new Set(members.map((member) => member.id));
  const rotation = input.rotation ?? existing?.rotation ?? [...memberIds];
  const seen = new Set<MemberId>();
  for (const memberId of rotation) {
    if (!memberIds.has(memberId)) throw new ToolError(`Unknown rotation member: ${memberId}.`);
    if (seen.has(memberId)) throw new ToolError(`Duplicate rotation member: ${memberId}.`);
    seen.add(memberId);
  }

  const savedTimes = existing?.times ?? [null];
  const times = input.times ?? (schedule.kind === 'free' ? savedTimes.slice(0, 1) : savedTimes);
  const turns = input.turns ?? existing?.turns ?? 'each';
  return parseToolValue(choreSchema, {
    id,
    title: input.title,
    emoji: input.emoji ?? existing?.emoji ?? DEFAULT_EMOJI,
    schedule,
    start: scheduleStart(existing, schedule, today),
    turns: schedule.kind === 'days' && rotation.length > 1 ? turns : 'each',
    rotation,
    times,
    remind: input.remind ?? existing?.remind ?? false,
    archived: input.archived ?? existing?.archived ?? false,
  });
}

function choreView(snapshot: AgentSnapshot, chore: Chore) {
  const { id, title, emoji, schedule, times, turns, rotation } = chore;
  const due =
    schedule.kind === 'free' ? freeDueDate(chore, snapshot.household.completions.values()) : null;
  return {
    id,
    title,
    emoji,
    schedule,
    times,
    turns,
    rotation: rotation.map((memberId) => memberName(snapshot, memberId)),
    due: due ? { date: due, key: keyOf(id, due) } : null,
  };
}

function occurrenceKey(raw: string): OccurrenceKey {
  const key = occurrenceKeySchema.safeParse(raw);
  if (!key.success) throw new ToolError('Invalid occurrence key. Use a key from get_day.');
  return key.data;
}

export const mcpTools = {
  get_household: tool(
    'Read the household name, members, time zone and local date.',
    noArgs,
    true,
    ({ me, snapshot, householdName, now }) => ({
      data: {
        name: householdName,
        members: snapshot.household.members.map(({ id, name }) => ({ id, name, isMe: id === me })),
        timeZone: snapshot.timeZone,
        today: dayIn(now, snapshot.timeZone),
      },
    }),
  ),
  get_day: tool(
    'Read chore occurrences for a date, or today in the household time zone.',
    z.strictObject({ date: z.optional(isoDateSchema) }),
    true,
    ({ me, snapshot, now }, { date }) => {
      const today = dayIn(now, snapshot.timeZone);
      const day = date ?? today;
      return {
        data: {
          date: day,
          occurrences: occurrencesOn(snapshot.household, day, today).map((occurrence) => {
            const { key, chore, time, assignee, completion } = occurrence;
            return {
              key,
              title: chore.title,
              emoji: chore.emoji,
              time,
              assignee: memberName(snapshot, assignee),
              isMine: assignee === me,
              done: completion !== undefined,
              doneBy: memberName(snapshot, completion?.by ?? null),
              state: occurrenceState(occurrence, today),
            };
          }),
        },
      };
    },
  ),
  list_chores: tool(
    'Read active chores and their schedules. Each schedule gives the interval in weeks (every) and either fixed weekdays (days, Sunday 0 through Saturday 6) or no fixed day (free, counted from the last completion). due is null for fixed days. A free chore gives due as the date and key of its next occurrence, which complete_chore accepts ahead of time. A due date before today means it is overdue.',
    noArgs,
    true,
    ({ snapshot }) => ({
      data: {
        chores: snapshot.household.chores
          .filter(({ archived }) => !archived)
          .map((chore) => choreView(snapshot, chore)),
      },
    }),
  ),
  create_chore: tool(
    `Create a chore. ${scheduleHelp} Omit rotation to rotate with everyone, use member IDs from get_household in turn order, or pass [] for anyone.`,
    createChoreInput,
    false,
    ({ snapshot, now }, input) => {
      const chore = buildChore(
        undefined,
        { ...input, id: crypto.randomUUID() },
        dayIn(now, snapshot.timeZone),
        snapshot.household.members,
      );
      return {
        data: { chore: choreView(snapshot, chore) },
        writes: [{ c: 'chores', k: chore.id, v: chore }],
      };
    },
  ),
  update_chore: tool(
    `Edit or archive a chore by ID from list_chores. Omitted fields keep their values. A new schedule replaces the whole schedule. ${scheduleHelp} Use member IDs from get_household in turn order or [] for anyone.`,
    updateChoreInput,
    false,
    ({ snapshot, now }, input) => {
      const existing = snapshot.household.chores.find((chore) => chore.id === input.id);
      if (!existing) throw new ToolError('Unknown chore.');
      const chore = buildChore(
        existing,
        {
          ...input,
          title: input.title ?? existing.title,
          schedule: input.schedule ?? existing.schedule,
        },
        dayIn(now, snapshot.timeZone),
        snapshot.household.members,
      );
      const data = { chore: choreView(snapshot, chore) };
      if (JSON.stringify(chore) === JSON.stringify(existing)) return { data };
      return { data, writes: [{ c: 'chores', k: chore.id, v: chore }] };
    },
  ),
  complete_chore: tool(
    'Mark a chore occurrence done as you, or untick it with done=false.',
    z.strictObject({ key: keyInput, done: z.boolean().default(true) }),
    false,
    ({ me, snapshot, now }, { key: raw, done }) => {
      const key = occurrenceKey(raw);
      const occurrence = occurrenceAt(snapshot.household, key);
      if (!occurrence) throw new ToolError('Unknown chore occurrence.');
      const data = { key, done };
      if (done && occurrence.chore.schedule.kind === 'free' && occurrence.completion)
        return { data };
      return {
        data,
        writes: [
          {
            c: 'completions',
            k: key,
            v: done ? { key, by: me, at: now, on: dayIn(now, snapshot.timeZone) } : null,
          },
        ],
      };
    },
  ),
  list_groceries: tool(
    'Read the grocery list. Stocked items are hidden unless requested.',
    z.strictObject({ include_stocked: z.boolean().default(false) }),
    true,
    ({ snapshot }, { include_stocked }) => ({
      data: {
        items: snapshot.groceries.filter(({ status }) => include_stocked || status !== 'stocked'),
      },
    }),
  ),
  add_groceries: tool(
    'Add up to 30 groceries, or put existing items back on the list.',
    z.strictObject({
      items: z
        .array(
          z.strictObject({
            name: z
              .string()
              .trim()
              .min(1)
              .max(80)
              .refine((name) => groceryId(name).length > 0),
            qty: z.string().trim().min(1).max(30).optional(),
          }),
        )
        .min(1)
        .max(30),
    }),
    false,
    ({ me, snapshot }, { items }) => {
      const known = new Map(snapshot.groceries.map((grocery) => [grocery.id, grocery]));
      const changed = new Map<string, Grocery>();
      const ids = new Set<string>();
      for (const { name, qty } of items) {
        const id = groceryId(name);
        ids.add(id);
        const current = known.get(id);
        if (current?.status === 'needed' && qty === undefined) continue;
        const grocery: Grocery = {
          id,
          name,
          qty,
          aisle: current?.aisle ?? guessAisle(name, []),
          status: 'needed',
          by: me,
        };
        known.set(id, grocery);
        changed.set(id, grocery);
      }
      return {
        data: { items: [...ids].map((id) => known.get(id)!) },
        writes: [...changed.values()].map(groceryWrite),
      };
    },
  ),
  update_grocery: tool(
    'Set a grocery item to needed, cart or stocked. Use its id from list_groceries.',
    z.strictObject({ id: grocerySchema.shape.id, status: grocerySchema.shape.status }),
    false,
    ({ me, snapshot }, { id, status }) => {
      const current = snapshot.groceries.find((grocery) => grocery.id === id);
      if (!current) throw new ToolError('Unknown grocery item.');
      if (current.status === status) return { data: { item: current } };
      const item = { ...current, status, by: me };
      return { data: { item }, writes: [groceryWrite(item)] };
    },
  ),
  nudge: tool(
    'Remind the member assigned to a chore occurrence.',
    z.strictObject({ key: keyInput }),
    false,
    (_ctx, { key }) => ({ data: { key }, nudge: occurrenceKey(key) }),
  ),
};
