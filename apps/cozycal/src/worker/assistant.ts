/**
 * What an assistant may do to them notebook, as domain operations. One table, `TOOLS`: mcp.ts
 * lists it, and the Notebook runs its entries by name.
 *
 * A tool sees only a `Book`. Its `run` is synchronous, so the Notebook parses, runs and commits a
 * call in one turn, and no device push can land between a tool's read and its write. A call
 * either returns data, and all its writes are committed together, or returns a refusal, and none
 * are. Retrying a call that already took effect changes nothing more.
 */
import { z } from 'zod';

import { IsoDate as IsoDateSchema, PRIORITY_SLOTS } from '../shared/records.ts';
import type {
  Block,
  DayNote,
  IsoDate,
  PrioritySlot,
  RowOf,
  Subject,
  Task,
} from '../shared/records.ts';

export type Readable = 'tasks' | 'subjects' | 'blocks' | 'dayNotes';
/** Collections an assistant may change. Subjects are read-only: they names their own subjects. */
export type Writable = 'tasks' | 'blocks' | 'dayNotes';

/** Filters on the row's `date` field. */
export type DateFilter = { date: IsoDate } | { from: IsoDate; to: IsoDate } | { until: IsoDate };

/** Their notebook as one tool call sees it. */
export interface Book {
  /** Their calendar day now, in `timeZone`. */
  readonly today: IsoDate;
  readonly timeZone: string;
  /** Epoch ms, for `createdAt`. The Notebook chooses the sync time itself. */
  readonly now: number;
  /** Live rows that pass their schema, this call's own writes included. */
  rows<C extends Readable>(collection: C, on?: DateFilter): RowOf<C>[];
  row<C extends Readable>(collection: C, key: string): RowOf<C> | null;
  put<C extends Writable>(collection: C, row: RowOf<C>): void;
  remove<C extends Writable>(collection: C, key: string): void;
  newId(): string;
}

/** What a tool returns: plain data, so it crosses the Durable Object RPC boundary as is. */
export type JsonObject = Record<string, string | number | boolean | null | object | undefined>;

const REFUSAL = Symbol('refusal');
/** "I won't do that", in French, for the model to relay. The call's writes are dropped. */
export interface Refusal {
  readonly [REFUSAL]: true;
  readonly message: string;
}
export function refuse(message: string): Refusal {
  return { [REFUSAL]: true, message };
}
function isRefusal<T extends object>(value: T | Refusal): value is Refusal {
  return REFUSAL in value;
}

/** Drives the MCP annotations. */
export type Effect = 'read' | 'write' | 'delete';

export interface Tool<I extends z.ZodType = z.ZodType> {
  readonly name: string;
  /** Short French title shown by clients. */
  readonly title: string;
  /** French, written for the model: when to use it, what the fields mean, what it returns. */
  readonly description: string;
  readonly effect: Effect;
  readonly input: I;
  run(input: z.output<I>, book: Book): JsonObject | Refusal;
}

function tool<I extends z.ZodType>(spec: Tool<I>): Tool {
  return spec as unknown as Tool;
}

/** What the Notebook hands back over RPC. */
export type ToolOutcome = { ok: true; data: JsonObject } | { ok: false; message: string };

const FRENCH = z.locales.fr().localeError;

export function runTool(name: string, args: unknown, book: Book): ToolOutcome {
  const entry = TOOLS.find((candidate) => candidate.name === name);
  if (!entry) return { ok: false, message: `Outil inconnu : ${name}.` };
  const parsed = entry.input.safeParse(args ?? {}, { error: FRENCH });
  if (!parsed.success) {
    const problems = parsed.error.issues.map(
      (issue) => `${issue.path.join('.') || 'arguments'} : ${issue.message}`,
    );
    return { ok: false, message: `Arguments invalides. ${problems.join(' ; ')}` };
  }
  const result = entry.run(parsed.data, book);
  return isRefusal(result) ? { ok: false, message: result.message } : { ok: true, data: result };
}

// ---------- Dates and times ----------

const WEEKDAYS = ['dimanche', 'lundi', 'mardi', 'mercredi', 'jeudi', 'vendredi', 'samedi'];

function utcDay(day: IsoDate): Date {
  const [year = 0, month = 1, date = 1] = day.split('-').map(Number);
  return new Date(Date.UTC(year, month - 1, date));
}

function addDays(day: IsoDate, amount: number): IsoDate {
  const date = utcDay(day);
  date.setUTCDate(date.getUTCDate() + amount);
  return date.toISOString().slice(0, 10);
}

function weekdayOf(day: IsoDate): string {
  return WEEKDAYS[utcDay(day).getUTCDay()] ?? '';
}

function mondayOf(day: IsoDate): IsoDate {
  return addDays(day, -((utcDay(day).getUTCDay() + 6) % 7));
}

function toMinutes(clock: string): number {
  const [hours = 0, minutes = 0] = clock.split(':').map(Number);
  return hours * 60 + minutes;
}

const pad = (value: number) => String(value).padStart(2, '0');

function toClock(minutes: number): string {
  return `${pad(Math.floor(minutes / 60))}:${pad(minutes % 60)}`;
}

// ---------- What the model reads ----------

function blockOut(block: Block, subjects: readonly Subject[]) {
  return {
    id: block.id,
    date: block.date,
    start: toClock(block.start),
    end: toClock(block.end),
    title: block.title,
    subject: subjects.find((subject) => subject.id === block.subjectId)?.name ?? null,
    remind: block.remind ?? false,
    room: block.room || null,
  };
}

function taskOut(task: Task, today: IsoDate) {
  return {
    id: task.id,
    date: task.date,
    title: task.title,
    done: task.done,
    priority: task.priority,
    ...(!task.done && task.date < today ? { late: true } : {}),
  };
}

function noteOut(note: DayNote) {
  return { mood: note.mood, proud: note.proud, grateful: note.grateful, brainDump: note.brainDump };
}

const byStart = (a: Block, b: Block) => a.start - b.start || a.end - b.end;
/** Their three priorities first, in order, then the other tasks as they added them. */
const byPlace = (a: Task, b: Task) =>
  (a.priority ?? 4) - (b.priority ?? 4) || a.createdAt - b.createdAt;

function dayOut(book: Book, day: IsoDate) {
  const subjects = book.rows('subjects');
  return {
    date: day,
    weekday: weekdayOf(day),
    blocks: book
      .rows('blocks', { date: day })
      .toSorted(byStart)
      .map((block) => blockOut(block, subjects)),
    tasks: book
      .rows('tasks', { date: day })
      .toSorted(byPlace)
      .map((task) => taskOut(task, book.today)),
  };
}

// ---------- Rules shared by several tools ----------

/** `wanted` when no other task holds that slot on `date`, else null. */
function freeSlot(
  book: Book,
  date: IsoDate,
  wanted: PrioritySlot | null,
  self?: string,
): PrioritySlot | null {
  if (wanted === null) return null;
  const taken = book
    .rows('tasks', { date })
    .some((task) => task.priority === wanted && task.id !== self);
  return taken ? null : wanted;
}

const fold = (text: string) =>
  text
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .trim()
    .toLowerCase();

/** By id, then by name ignoring case and accents. */
function findSubject(book: Book, nameOrId: string): Subject | Refusal {
  const subjects = book.rows('subjects');
  const found =
    subjects.find((subject) => subject.id === nameOrId) ??
    subjects.find((subject) => fold(subject.name) === fold(nameOrId));
  if (found) return found;
  const names = subjects.map((subject) => subject.name).join(', ') || 'aucune pour l’instant';
  return refuse(`Je ne trouve pas la matière « ${nameOrId} ». Ses matières : ${names}.`);
}

function subjectIdFor(book: Book, subject: string | null | undefined): string | null | Refusal {
  if (subject === undefined || subject === null) return null;
  const found = findSubject(book, subject);
  return 'id' in found ? found.id : found;
}

const SLOT_TAKEN = (slot: number) =>
  `La priorité ${slot} est déjà prise ce jour-là. Propose une autre place, ou une tâche simple.`;

/** The block already there with the same day, hours, title, subject and room, else a new one. */
function addBlock(input: z.output<typeof blockFields>, book: Book) {
  const start = toMinutes(input.start);
  const end = toMinutes(input.end);
  if (end <= start) return refuse(END_AFTER_START);
  const subjectId = subjectIdFor(book, input.subject);
  if (subjectId !== null && typeof subjectId !== 'string') return subjectId;
  const subjects = book.rows('subjects');
  const titleText = input.title ?? '';
  const roomText = input.room ?? '';
  const same = book
    .rows('blocks', { date: input.date })
    .find(
      (block) =>
        block.start === start &&
        block.end === end &&
        block.title === titleText &&
        block.subjectId === subjectId &&
        (block.room ?? '') === roomText,
    );
  if (same) return blockOut(same, subjects);
  const block: Block = {
    id: book.newId(),
    date: input.date,
    start,
    end,
    title: titleText,
    subjectId,
    remind: input.remind ?? false,
    room: roomText,
  };
  book.put('blocks', block);
  return blockOut(block, subjects);
}

/** The same unticked task already on that day, else a new one. */
function addTask(input: z.output<typeof taskFields>, book: Book, createdAt: number) {
  const date = input.date ?? book.today;
  const same = book
    .rows('tasks', { date })
    .find((task) => !task.done && task.title === input.title);
  if (same) return taskOut(same, book.today);
  const priority = input.priority ?? null;
  if (priority !== null && freeSlot(book, date, priority) === null) {
    return refuse(SLOT_TAKEN(priority));
  }
  const task: Task = {
    id: book.newId(),
    date,
    title: input.title,
    done: false,
    priority,
    createdAt,
  };
  book.put('tasks', task);
  return taskOut(task, book.today);
}

/** Adds each entry in order. One refusal names its entry and drops the whole call. */
function addAll<I, O extends JsonObject>(
  entries: readonly I[],
  noun: string,
  add: (entry: I, index: number) => O | Refusal,
): O[] | Refusal {
  const added: O[] = [];
  for (const [index, entry] of entries.entries()) {
    const outcome = add(entry, index);
    if (isRefusal(outcome)) {
      return refuse(`${noun} ${index + 1} : ${outcome.message} Rien n’a été ajouté.`);
    }
    added.push(outcome);
  }
  return added;
}

// ---------- Input pieces ----------

const isoDate = IsoDateSchema.describe('Jour au format AAAA-MM-JJ.');
const dayOrToday = isoDate
  .optional()
  .describe('Jour au format AAAA-MM-JJ. Sans date : aujourd’hui (« today »).');
const clock = z
  .string()
  .regex(/^(?:[01]\d|2[0-3]):(?:00|15|30|45)$|^24:00$/)
  .describe('Heure au format HH:MM, sur 24 h, au quart d’heure (14:00, 09:15, 09:30).');
const END_AFTER_START = 'L’heure de fin doit venir après l’heure de début.';
const id = z
  .string()
  .min(1)
  .max(64)
  .describe('L’identifiant renvoyé par get_day, get_week ou list_open_tasks.');
const title = z.string().trim().min(1).max(120);
const room = z.string().trim().max(60);
const slot = z
  .union(
    PRIORITY_SLOTS.map((value) => z.literal(value)) as [
      z.ZodLiteral<1>,
      z.ZodLiteral<2>,
      z.ZodLiteral<3>,
    ],
  )
  .describe('Place dans « Mes 3 priorités » du jour : 1, 2 ou 3.');
const addition = z.string().trim().min(1).max(2000);
const subjectName = z
  .string()
  .max(80)
  .describe('Le nom d’une de ses matières (voir list_subjects).');
const blockFields = z.strictObject({
  date: isoDate,
  start: clock,
  end: clock,
  title: title.optional(),
  subject: subjectName.optional(),
  remind: z.boolean().optional(),
  room: room.nullable().optional(),
});
const taskFields = z.strictObject({ title, date: dayOrToday, priority: slot.optional() });
/** Enough for a week of them planning in one call. */
const MAX_BULK = 50;

// ---------- The tools ----------

export const TOOLS: readonly Tool[] = [
  tool({
    name: 'get_day',
    title: 'Voir une journée',
    description:
      'Le programme d’une journée : créneaux (heures de début et de fin), tâches (ses 3 priorités ' +
      'puis les autres) et la note du jour. Renvoie aussi « today », la date du jour chez la personne, et ' +
      'son fuseau horaire : sers-t’en pour comprendre « demain », « lundi »…',
    effect: 'read',
    input: z.strictObject({ date: dayOrToday }),
    run({ date }, book) {
      const day = date ?? book.today;
      const note = book.row('dayNotes', day);
      return {
        today: book.today,
        timeZone: book.timeZone,
        ...dayOut(book, day),
        note: note ? noteOut(note) : null,
      };
    },
  }),
  tool({
    name: 'get_week',
    title: 'Voir une semaine',
    description:
      'La semaine (du lundi au dimanche) qui contient ce jour : pour chaque jour, ses créneaux et ' +
      'ses tâches. Renvoie aussi « today » et son fuseau horaire.',
    effect: 'read',
    input: z.strictObject({ date: dayOrToday }),
    run({ date }, book) {
      const monday = mondayOf(date ?? book.today);
      const days = Array.from({ length: 7 }, (_, index) => dayOut(book, addDays(monday, index)));
      return { today: book.today, timeZone: book.timeZone, days };
    },
  }),
  tool({
    name: 'list_open_tasks',
    title: 'Tâches à faire',
    description:
      'Les tâches pas encore cochées jusqu’à ce jour inclus (aujourd’hui par défaut), les plus ' +
      'anciennes d’abord. « late: true » : prévue un jour déjà passé.',
    effect: 'read',
    input: z.strictObject({ until: dayOrToday }),
    run({ until }, book) {
      const tasks = book
        .rows('tasks', { until: until ?? book.today })
        .filter((task) => !task.done)
        .toSorted((a, b) => a.date.localeCompare(b.date) || a.createdAt - b.createdAt)
        .map((task) => taskOut(task, book.today));
      return { today: book.today, timeZone: book.timeZone, tasks };
    },
  }),
  tool({
    name: 'list_subjects',
    title: 'Ses matières',
    description:
      'Ses matières (nom et couleur). Un créneau peut être rattaché à l’une d’elles par son nom.',
    effect: 'read',
    input: z.strictObject({}),
    run(_input, book) {
      const subjects = book
        .rows('subjects')
        .toSorted((a, b) => a.createdAt - b.createdAt)
        .map((subject) => ({ id: subject.id, name: subject.name, color: subject.color }));
      return { subjects };
    },
  }),
  tool({
    name: 'add_block',
    title: 'Ajouter un créneau',
    description:
      'Ajoute un créneau à son planning. « subject » et « room » (la salle) sont facultatifs. ' +
      '« remind » : une notification 5 minutes avant, seulement si la personne l’a demandé. Si le même ' +
      'créneau existe déjà, il est renvoyé tel quel. Pour plusieurs créneaux, utilise add_blocks.',
    effect: 'write',
    input: blockFields,
    run(input, book) {
      const block = addBlock(input, book);
      return isRefusal(block) ? block : { block };
    },
  }),
  tool({
    name: 'add_blocks',
    title: 'Ajouter des créneaux',
    description:
      `Ajoute plusieurs créneaux d’un coup (jusqu’à ${MAX_BULK}), chacun comme add_block. Si un ` +
      'créneau est refusé, aucun n’est ajouté et le message dit lequel corriger. Un créneau qui ' +
      'existe déjà est renvoyé tel quel : réessayer après correction ne crée pas de doublon.',
    effect: 'write',
    input: z.strictObject({ blocks: z.array(blockFields).min(1).max(MAX_BULK) }),
    run(input, book) {
      const blocks = addAll(input.blocks, 'Créneau', (entry) => addBlock(entry, book));
      return isRefusal(blocks) ? blocks : { blocks };
    },
  }),
  tool({
    name: 'update_block',
    title: 'Modifier un créneau',
    description:
      'Change un créneau : jour, heures, titre, matière (null pour aucune), salle (null pour ' +
      'aucune) ou rappel. Seuls les champs donnés changent.',
    effect: 'write',
    input: z.strictObject({
      id,
      date: isoDate.optional(),
      start: clock.optional(),
      end: clock.optional(),
      title: z.string().trim().max(120).optional(),
      subject: subjectName.nullable().optional(),
      remind: z.boolean().optional(),
      room: room.nullable().optional(),
    }),
    run(input, book) {
      const block = book.row('blocks', input.id);
      if (!block) return refuse('Ce créneau n’existe pas. Retrouve-le avec get_day ou get_week.');
      const subjectId =
        input.subject === undefined ? block.subjectId : subjectIdFor(book, input.subject);
      if (subjectId !== null && typeof subjectId !== 'string') return subjectId;
      const next: Block = {
        ...block,
        date: input.date ?? block.date,
        start: input.start === undefined ? block.start : toMinutes(input.start),
        end: input.end === undefined ? block.end : toMinutes(input.end),
        title: input.title ?? block.title,
        subjectId,
        remind: input.remind ?? block.remind,
        ...(input.room !== undefined && { room: input.room ?? '' }),
      };
      if (next.end <= next.start) return refuse(END_AFTER_START);
      book.put('blocks', next);
      return { block: blockOut(next, book.rows('subjects')) };
    },
  }),
  tool({
    name: 'delete_block',
    title: 'Supprimer un créneau',
    description: 'Supprime un créneau de son planning. Demande d’abord si ce n’est pas clair.',
    effect: 'delete',
    input: z.strictObject({ id }),
    run(input, book) {
      if (!book.row('blocks', input.id)) return refuse('Ce créneau n’existe pas.');
      book.remove('blocks', input.id);
      return { deleted: input.id };
    },
  }),
  tool({
    name: 'add_task',
    title: 'Ajouter une tâche',
    description:
      'Ajoute une tâche à un jour (aujourd’hui par défaut). « priority » 1, 2 ou 3 la met dans ' +
      '« Mes 3 priorités » ; refusé si cette place est déjà prise ce jour-là. Si la même tâche ' +
      'pas encore faite existe déjà ce jour-là, elle est renvoyée telle quelle. Pour plusieurs ' +
      'tâches, utilise add_tasks.',
    effect: 'write',
    input: taskFields,
    run(input, book) {
      const task = addTask(input, book, book.now);
      return isRefusal(task) ? task : { task };
    },
  }),
  tool({
    name: 'add_tasks',
    title: 'Ajouter des tâches',
    description:
      `Ajoute plusieurs tâches d’un coup (jusqu’à ${MAX_BULK}), chacune comme add_task, dans ` +
      'l’ordre donné. Si une tâche est refusée, aucune n’est ajoutée et le message dit laquelle ' +
      'corriger. Une tâche qui existe déjà est renvoyée telle quelle : réessayer après correction ' +
      'ne crée pas de doublon.',
    effect: 'write',
    input: z.strictObject({ tasks: z.array(taskFields).min(1).max(MAX_BULK) }),
    run(input, book) {
      // One millisecond apart, so their day lists them in the order given.
      const tasks = addAll(input.tasks, 'Tâche', (entry, index) =>
        addTask(entry, book, book.now + index),
      );
      return isRefusal(tasks) ? tasks : { tasks };
    },
  }),
  tool({
    name: 'update_task',
    title: 'Modifier une tâche',
    description:
      'Change une tâche : la cocher (done: true) ou la décocher, la renommer, la déplacer à un ' +
      'autre jour, ou changer sa priorité (null : tâche simple). Seuls les champs donnés changent. ' +
      'Déplacée sur un jour où sa place est prise, elle devient une tâche simple.',
    effect: 'write',
    input: z.strictObject({
      id,
      title: title.optional(),
      date: isoDate.optional(),
      done: z.boolean().optional(),
      priority: slot.nullable().optional(),
    }),
    run(input, book) {
      const task = book.row('tasks', input.id);
      if (!task) return refuse('Cette tâche n’existe pas. Retrouve-la avec get_day.');
      const date = input.date ?? task.date;
      let priority = task.priority;
      if (input.priority !== undefined) {
        if (input.priority !== null && freeSlot(book, date, input.priority, task.id) === null) {
          return refuse(SLOT_TAKEN(input.priority));
        }
        priority = input.priority;
      } else if (date !== task.date) {
        // As the app does when they moves a task: a slot taken on the new day is dropped.
        priority = freeSlot(book, date, task.priority, task.id);
      }
      const next: Task = {
        ...task,
        title: input.title ?? task.title,
        date,
        done: input.done ?? task.done,
        priority,
      };
      book.put('tasks', next);
      return { task: taskOut(next, book.today) };
    },
  }),
  tool({
    name: 'delete_task',
    title: 'Supprimer une tâche',
    description: 'Supprime une tâche. Pour une tâche faite, préfère la cocher avec update_task.',
    effect: 'delete',
    input: z.strictObject({ id }),
    run(input, book) {
      if (!book.row('tasks', input.id)) return refuse('Cette tâche n’existe pas.');
      book.remove('tasks', input.id);
      return { deleted: input.id };
    },
  }),
  tool({
    name: 'add_to_day_note',
    title: 'Écrire dans la note du jour',
    description:
      'Ajoute à la note d’un jour (aujourd’hui par défaut) : humeur (« mood », de 1 à 5), « proud » ' +
      '(ce dont on est fier), « grateful » (gratitude), « brainDump » ' +
      '(vide-tête). Le texte s’ajoute à la suite, sur une nouvelle ligne : ce qui est déjà écrit ' +
      'n’est jamais effacé.',
    effect: 'write',
    input: z.strictObject({
      date: dayOrToday,
      mood: z.int().min(1).max(5).optional(),
      proud: addition.optional(),
      grateful: addition.optional(),
      brainDump: addition.optional(),
    }),
    run(input, book) {
      const { date: given, mood, ...texts } = input;
      if (mood === undefined && Object.keys(texts).length === 0) {
        return refuse('Rien à écrire : donne une humeur ou un texte.');
      }
      const date = given ?? book.today;
      const note: DayNote = book.row('dayNotes', date) ?? {
        date,
        mood: null,
        proud: '',
        grateful: '',
        brainDump: '',
      };
      const next: DayNote = { ...note, mood: (mood as DayNote['mood']) ?? note.mood };
      let changed = next.mood !== note.mood;
      for (const field of ['proud', 'grateful', 'brainDump'] as const) {
        const text = texts[field];
        // A retried call finds its own text already at the end and adds nothing.
        if (text === undefined || next[field].endsWith(text)) continue;
        next[field] = next[field] === '' ? text : `${next[field]}\n${text}`;
        changed = true;
      }
      if (changed) book.put('dayNotes', next);
      return { note: { date, ...noteOut(next) } };
    },
  }),
];
