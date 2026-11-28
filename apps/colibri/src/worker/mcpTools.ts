import { z } from 'zod';

import { groceryId, guessAisle } from '../shared/groceries.ts';
import { freeDueDate, occurrenceAt, occurrenceState, occurrencesOn } from '../shared/plan.ts';
import type { SyncRow } from '../shared/protocol.ts';
import { grocerySchema, isoDateSchema, occurrenceKeySchema } from '../shared/records.ts';
import type { Grocery, MemberId, OccurrenceKey } from '../shared/records.ts';
import { dayIn } from '../shared/reminders.ts';
import { occurrenceKey as keyOf } from '../shared/rotation.ts';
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
      const parsed = input.safeParse(args);
      if (!parsed.success) {
        throw new ToolError(
          parsed.error.issues
            .map(({ path, message }) => (path.length ? `${path.join('.')}: ${message}` : message))
            .join('; '),
        );
      }
      return run(ctx, parsed.data);
    },
  };
}

const noArgs = z.strictObject({});
const keyInput = z.string().min(1).describe('Occurrence key returned by get_day.');
const memberName = (snapshot: AgentSnapshot, id: MemberId | null) =>
  snapshot.household.members.find((member) => member.id === id)?.name ?? null;
const groceryWrite = (grocery: Grocery) => ({ c: 'groceries', k: grocery.id, v: grocery });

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
    z.strictObject({ date: isoDateSchema.optional() }),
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
          .map((chore) => {
            const { id, title, emoji, schedule, times, turns, rotation } = chore;
            const due =
              schedule.kind === 'free'
                ? freeDueDate(chore, snapshot.household.completions.values())
                : undefined;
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
          }),
      },
    }),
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
            name: grocerySchema.shape.name.trim().refine((name) => groceryId(name).length > 0),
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
