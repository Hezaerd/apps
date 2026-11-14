/**
 * The one definition of every synced row type, shared by the app and the Worker.
 *
 * Schemas are loose objects: a row read back keeps the fields this version does not know, so a
 * read-modify-write never strips a field that a newer app version added. They describe what the
 * app accepts today, older shapes included.
 */
import { z } from 'zod';

export const SUBJECT_COLORS = ['pink', 'lilac', 'mint', 'butter', 'sky', 'peach'] as const;
export const THEMES = ['rose', 'lavande', 'menthe', 'peche', 'ciel'] as const;
export const PRIORITY_SLOTS = [1, 2, 3] as const;

/** `YYYY-MM-DD`, a day that exists on the calendar. */
export const IsoDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine(isRealDay, 'not a calendar day');
export type IsoDate = z.infer<typeof IsoDate>;

/** Minutes since local midnight. A block may end at 24:00. */
const Minute = z.int().min(0).max(1440);

export const Subject = z.looseObject({
  id: z.string().min(1),
  name: z.string(),
  color: z.enum(SUBJECT_COLORS),
  createdAt: z.number(),
});

/** A planned slot. `start` and `end` are minutes since local midnight. */
export const Block = z
  .looseObject({
    id: z.string().min(1),
    date: IsoDate,
    start: Minute,
    end: Minute,
    title: z.string(),
    subjectId: z.string().nullable(),
    /** Send a reminder a few minutes before the start. Absent on older blocks, meaning no. */
    remind: z.boolean().optional(),
  })
  .refine((block) => block.start < block.end, 'a block ends after it starts');

export const Task = z.looseObject({
  id: z.string().min(1),
  date: IsoDate,
  title: z.string(),
  done: z.boolean(),
  priority: z.union([z.literal(1), z.literal(2), z.literal(3)]).nullable(),
  createdAt: z.number(),
});

export const DayNote = z.looseObject({
  date: IsoDate,
  mood: z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4), z.literal(5)]).nullable(),
  proud: z.string(),
  grateful: z.string(),
  brainDump: z.string(),
});

/**
 * Time actually studied. Timestamps are epoch milliseconds, so the timer stays right when the app
 * is suspended. `title` is copied from the block so the record survives edits to the plan.
 */
export const Session = z.looseObject({
  id: z.string().min(1),
  date: IsoDate,
  subjectId: z.string().nullable(),
  blockId: z.string().nullable(),
  title: z.string(),
  startedAt: z.number(),
  endedAt: z.number().nullable(),
  pausedAt: z.number().nullable(),
  /** Total of the pauses that have already ended. */
  pausedMs: z.number(),
  /** Wall-clock end of the planned block, or null for a free session. */
  targetEnd: z.number().nullable(),
  done: z.boolean(),
});

/**
 * Something stuck on a page. Positions and sizes are in page units (the page is 820 by 1180),
 * so a decoration keeps its place whatever the screen size.
 */
export const Decoration = z.looseObject({
  id: z.string().min(1),
  /** The page it is stuck on, such as `day:2026-11-10`, `week:2026-W46` or `month:2026-11`. */
  page: z.string(),
  kind: z.enum(['sticker', 'photo', 'washi']),
  /** A starter sticker (`builtin:star`), the id of an imported image, or a washi pattern name. */
  source: z.string(),
  /** Centre of the decoration. */
  x: z.number(),
  y: z.number(),
  width: z.number(),
  height: z.number(),
  /** Degrees, clockwise. */
  rotation: z.number(),
  /** Stack order: higher is on top. */
  z: z.number(),
});

/** An image they imported. The id is the SHA-256 of its bytes, which live outside this database. */
export const Asset = z.looseObject({
  id: z.string().min(1),
  kind: z.enum(['sticker', 'photo']),
  width: z.number(),
  height: z.number(),
  createdAt: z.number(),
});

/** One line drawn on a page. Erasing replaces a row with its remaining pieces, never edits it. */
export const Stroke = z.looseObject({
  id: z.string().min(1),
  page: z.string(),
  /** The line as a flat list of page coordinates: `[x0, y0, x1, y1, …]`. */
  points: z.array(z.number()),
  color: z.string(),
  width: z.number(),
  createdAt: z.number(),
});

/** One row, with the id `me`. */
export const Settings = z.looseObject({
  id: z.literal('me'),
  theme: z.enum(THEMES).optional(),
  font: z.enum(['lexend', 'opendyslexic']).optional(),
  /** Titles in the handwritten face. Some readers prefer them plain. */
  handTitles: z.boolean().optional(),
  /** First and last minute shown on the schedule. */
  dayStart: z.number().optional(),
  dayEnd: z.number().optional(),
});

/**
 * A row's type without the loose schema's index signature, so `keyof`, `Omit` and `Partial` see
 * the named fields. Unknown fields still survive at runtime.
 */
type Known<T> = { [K in keyof T as string extends K ? never : K]: T[K] };

export type Subject = Known<z.infer<typeof Subject>>;
export type Block = Known<z.infer<typeof Block>>;
export type Task = Known<z.infer<typeof Task>>;
export type DayNote = Known<z.infer<typeof DayNote>>;
export type Session = Known<z.infer<typeof Session>>;
export type Decoration = Known<z.infer<typeof Decoration>>;
export type Asset = Known<z.infer<typeof Asset>>;
export type Stroke = Known<z.infer<typeof Stroke>>;
export type Settings = Known<z.infer<typeof Settings>>;
export type SubjectColor = Subject['color'];
export type PrioritySlot = NonNullable<Task['priority']>;
export type Mood = NonNullable<DayNote['mood']>;
export type DecorationKind = Decoration['kind'];
export type Theme = (typeof THEMES)[number];

/** Every synced collection, its row schema, and the field that is the row key. */
export const COLLECTIONS = {
  tasks: { schema: Task, key: 'id' },
  subjects: { schema: Subject, key: 'id' },
  blocks: { schema: Block, key: 'id' },
  dayNotes: { schema: DayNote, key: 'date' },
  sessions: { schema: Session, key: 'id' },
  decorations: { schema: Decoration, key: 'id' },
  assets: { schema: Asset, key: 'id' },
  settings: { schema: Settings, key: 'id' },
  strokes: { schema: Stroke, key: 'id' },
} as const;

export type CollectionName = keyof typeof COLLECTIONS;
export type RowOf<C extends CollectionName> = Known<z.infer<(typeof COLLECTIONS)[C]['schema']>>;
type KeyField<C extends CollectionName> = (typeof COLLECTIONS)[C]['key'] & keyof RowOf<C>;

/** The row key, as the sync engine and the Notebook use it (`SyncRow.k`). */
export function rowKey<C extends CollectionName>(collection: C, row: RowOf<C>): string {
  const field = COLLECTIONS[collection].key as KeyField<C>;
  return String(row[field]);
}

/** The calendar day of an instant in a time zone. */
export function dayIn(instant: number, timeZone: string): IsoDate {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(instant);
}

function isRealDay(value: string): boolean {
  const [year = Number.NaN, month = Number.NaN, day = Number.NaN] = value.split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
  );
}
