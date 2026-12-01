/**
 * What an assistant may do to a user's notebook, as domain operations. One table, `TOOLS`: mcp.ts
 * lists it, and the Notebook runs its entries by name.
 *
 * A tool sees only a `Book`. Its `run` is synchronous, so the Notebook parses, runs and commits a
 * call in one turn, and no device push can land between a tool's read and its write. A call
 * either returns data, and all its writes are committed together, or returns a refusal, and none
 * are. Retrying a call that already took effect changes nothing more.
 */
import { z } from 'zod';

import {
  ISO_DATE_PATTERN,
  isRealDay,
  PRIORITY_SLOTS,
  SUBJECT_COLORS,
  dayIn,
} from '../shared/records.ts';
import { zonedTime } from '../shared/reminders.ts';
import type {
  Block,
  DayNote,
  IsoDate,
  PrioritySlot,
  RowOf,
  Subject,
  Task,
} from '../shared/records.ts';

export type Readable = 'tasks' | 'subjects' | 'blocks' | 'dayNotes' | 'settings';
/** Collections an assistant may change. */
export type Writable = 'tasks' | 'blocks' | 'dayNotes' | 'subjects';

/** Filters on the row's `date` field. */
export type DateFilter = { date: IsoDate } | { from: IsoDate; to: IsoDate } | { until: IsoDate };

export type Agent = { id: string; name: string };

export interface ChangePage {
  cursor: number;
  more: boolean;
  changes: Array<{
    collection: Readable;
    id: string;
    deleted: boolean;
    by: string;
    row: RowOf<Readable> | null;
  }>;
  note?: string;
}

export type AgentMessage = { id: string; at: number; body: string };
/** A retry of the same message this close to the first one is the same message. */
const NOTIFICATIONS = {
  cap: 3,
  quietStart: 1320,
  quietEnd: 420,
  horizon: 14 * 86400_000,
  sameWithin: 10 * 60_000,
};

/** How the change feed names an edit the notebook's owner made on a device. */
export const OWNER = 'propriétaire';

/** The user's notebook as one tool call sees it. */
export interface Book {
  readonly hasReminderDevice: boolean;
  readonly lastSent: number;
  messages(): AgentMessage[];
  notify(at: number, body: string): AgentMessage;
  cancelMessage(id: string): void;
  readonly agent: Agent;
  changes(since: number | undefined): ChangePage;
  /** The user's calendar day now, in `timeZone`. */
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
  const result = invoke(entry, args, book);
  return isRefusal(result) ? { ok: false, message: result.message } : { ok: true, data: result };
}

function invoke(entry: Tool, args: unknown, book: Book): JsonObject | Refusal {
  const parsed = entry.input.safeParse(args ?? {}, { error: FRENCH });
  if (!parsed.success) {
    const problems = parsed.error.issues.map(
      (issue) => `${issue.path.join('.') || 'arguments'} : ${issue.message}`,
    );
    return refuse(`Arguments invalides. ${problems.join(' ; ')}`);
  }
  return entry.run(parsed.data, book);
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

function datesBetween(from: IsoDate, to: IsoDate): IsoDate[] {
  const days: IsoDate[] = [];
  for (let day = from; day <= to; day = addDays(day, 1)) {
    days.push(day);
    if (day === to) break;
  }
  return days;
}

/** Between 22:00 and 07:00 in the user's zone, when no assistant message may reach them. */
export function inQuietHours(at: number, timeZone: string): boolean {
  const minute = minuteNow({ now: at, timeZone });
  return minute >= NOTIFICATIONS.quietStart || minute < NOTIFICATIONS.quietEnd;
}

function minuteNow(book: Pick<Book, 'now' | 'timeZone'>): number {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: book.timeZone,
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(book.now);
  const part = (type: string) => Number(parts.find((item) => item.type === type)?.value ?? 0);
  return part('hour') * 60 + part('minute') + part('second') / 60 + (book.now % 1000) / 60000;
}

function freeIntervals(blocks: readonly Block[], window: { start: number; end: number }) {
  const free: Array<{ start: number; end: number }> = [];
  let cursor = window.start;
  for (const block of blocks.toSorted(byStart)) {
    const start = Math.max(window.start, block.start);
    const end = Math.min(window.end, block.end);
    if (end <= start) continue;
    if (start > cursor) free.push({ start: cursor, end: start });
    cursor = Math.max(cursor, end);
  }
  if (cursor < window.end) free.push({ start: cursor, end: window.end });
  return free;
}

function occurrences(from: IsoDate, until: IsoDate, weekdays: string[], everyWeeks: number) {
  const monday = utcDay(mondayOf(from)).getTime();
  return datesBetween(from, until).filter((date) => {
    const week = Math.floor((utcDay(date).getTime() - monday) / (7 * 86400000));
    return week % everyWeeks === 0 && weekdays.includes(weekdayOf(date));
  });
}

function rangeRefusal(from: IsoDate, to: IsoDate, limit: number): Refusal | null {
  if (to < from) return refuse('La fin de la période doit venir après son début.');
  const span = (utcDay(to).getTime() - utcDay(from).getTime()) / 86400000 + 1;
  return span > limit ? refuse(`Une période dure ${limit} jours au maximum.`) : null;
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

function subjectOut(subject: Subject) {
  return { id: subject.id, name: subject.name, color: subject.color };
}

const byStart = (a: Block, b: Block) => a.start - b.start || a.end - b.end;
/** The three priorities first, in order, then the other tasks in the order they were added. */
const byPlace = (a: Task, b: Task) =>
  (a.priority ?? 4) - (b.priority ?? 4) || a.createdAt - b.createdAt;

function dayOut(
  book: Book,
  day: IsoDate,
  blocks = book.rows('blocks', { date: day }),
  tasks = book.rows('tasks', { date: day }),
  subjects = book.rows('subjects'),
) {
  return {
    date: day,
    weekday: weekdayOf(day),
    blocks: blocks.toSorted(byStart).map((block) => blockOut(block, subjects)),
    tasks: tasks.toSorted(byPlace).map((task) => taskOut(task, book.today)),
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

// The shared IsoDate is a zod/mini schema, kept small for the app; the tools want classic zod.
const isoDate = z
  .string()
  .regex(ISO_DATE_PATTERN)
  .refine(isRealDay, 'not a calendar day')
  .describe('Jour au format AAAA-MM-JJ.');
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
  .describe('L’identifiant renvoyé par get_day, get_week, get_range, search ou list_open_tasks.');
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
/** Enough for a week of planning in one call. */
const MAX_BULK = 50;
const MAX_RANGE_DAYS = 62;
const MAX_FREE_DAYS = 31;
const MAX_RECURRING = 100;
const MAX_RECURRING_DAYS = 366;

// ---------- The tools ----------

export const TOOLS: readonly Tool[] = [
  tool({
    name: 'notify_user',
    title: 'Envoyer une notification',
    description:
      'Un court message utile sur le téléphone de la personne, maintenant ou à la date et l’heure données dans son fuseau. Sans date, l’heure est celle d’aujourd’hui. Une date exige une heure. Au plus 3 messages par connexion et par jour, entre 07:00 et 22:00, dans les 14 prochains jours. Réessayer le même message à la même heure ne crée pas de doublon.',
    effect: 'write',
    input: z.strictObject({
      message: z.string().trim().min(1).max(160),
      date: isoDate.optional(),
      time: z
        .string()
        .regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/)
        .optional(),
    }),
    run(input, book) {
      if (!book.hasReminderDevice)
        return refuse('Les rappels sont désactivés. Ils s’activent dans Réglages → Rappels.');
      if (input.date && !input.time) return refuse('Donne aussi une heure pour cette date.');
      const at =
        input.time === undefined
          ? book.now
          : zonedTime(input.date ?? book.today, toMinutes(input.time), book.timeZone);
      const output = (message: AgentMessage) => ({
        id: message.id,
        date: dayIn(message.at, book.timeZone),
        time: toClock(Math.floor(minuteNow({ now: message.at, timeZone: book.timeZone }))),
        message: message.body,
      });
      const existing = book
        .messages()
        .find(
          (message) =>
            message.body === input.message && Math.abs(message.at - at) <= NOTIFICATIONS.sameWithin,
        );
      if (existing) return output(existing);
      if (at < book.now - 60_000)
        return refuse(
          'Cette heure est passée depuis plus d’une minute. Choisis une heure à venir.',
        );
      if (at > book.now + NOTIFICATIONS.horizon)
        return refuse('Choisis une date dans les 14 prochains jours.');
      if (inQuietHours(at, book.timeZone))
        return refuse(
          'Aucun message n’est envoyé entre 22:00 et 07:00. Choisis 07:00 ou plus tôt dans la soirée.',
        );
      if (
        book
          .messages()
          .filter((message) => dayIn(message.at, book.timeZone) === dayIn(at, book.timeZone))
          .length >= NOTIFICATIONS.cap
      )
        return refuse(
          'Cette connexion a déjà prévu 3 messages ce jour-là. N’en ajoute pas davantage.',
        );
      return output(book.notify(at, input.message));
    },
  }),
  tool({
    name: 'cancel_notification',
    title: 'Annuler une notification',
    description:
      'Annule un message de cette connexion qui n’a pas encore été envoyé. Utilise l’identifiant renvoyé par notify_user.',
    effect: 'delete',
    input: z.strictObject({ id }),
    run(input, book) {
      const message = book.messages().find((entry) => entry.id === input.id);
      if (!message || message.at <= book.lastSent)
        return refuse(
          'Ce message n’existe pas, appartient à une autre connexion ou a déjà été envoyé.',
        );
      book.cancelMessage(message.id);
      return { deleted: message.id };
    },
  }),
  tool({
    name: 'get_changes',
    title: 'Suivre les changements',
    description:
      'Les changements depuis ton dernier appel, ou depuis « since » si tu donnes un curseur. ' +
      'Au premier appel sans curseur, commence le suivi sans renvoyer l’historique. ' +
      'Renvoie au plus 200 changements, leur auteur et les lignes complètes, ou null après une ' +
      'suppression. Tes propres écritures sont exclues. Si « more » est vrai, rappelle cet outil ' +
      'pour lire la suite. Le curseur est mémorisé pour cette connexion.',
    effect: 'read',
    input: z.strictObject({ since: z.number().int().min(0).optional() }),
    run({ since }, book) {
      return { ...book.changes(since) };
    },
  }),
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
    name: 'get_range',
    title: 'Voir une période',
    description:
      `Les créneaux et les tâches de chaque jour entre « from » et « to » inclus, ${MAX_RANGE_DAYS} jours ` +
      'au maximum. Les jours sans rien sont laissés de côté. Renvoie aussi « today » et son ' +
      'fuseau horaire.',
    effect: 'read',
    input: z.strictObject({ from: isoDate, to: isoDate }),
    run({ from, to }, book) {
      const invalid = rangeRefusal(from, to, MAX_RANGE_DAYS);
      if (invalid) return invalid;
      const blocks = book.rows('blocks', { from, to });
      const tasks = book.rows('tasks', { from, to });
      const subjects = book.rows('subjects');
      const days = datesBetween(from, to)
        .map((date) =>
          dayOut(
            book,
            date,
            blocks.filter((b) => b.date === date),
            tasks.filter((t) => t.date === date),
            subjects,
          ),
        )
        .filter((day) => day.blocks.length || day.tasks.length);
      return { today: book.today, timeZone: book.timeZone, from, to, days };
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
    name: 'search',
    title: 'Chercher dans l’agenda',
    description:
      'Retrouve des créneaux et des tâches. « query » cherche un mot dans le titre, la ' +
      'salle et la matière d’un créneau, et dans le titre d’une tâche, sans tenir compte ' +
      'des accents ni des majuscules. « subject » garde seulement les créneaux de cette ' +
      'matière. « from » et « to » limitent les dates, « done » filtre les tâches cochées ' +
      'ou non. Au plus 50 résultats par liste ; « truncated: true » s’il y en a plus.',
    effect: 'read',
    input: z.strictObject({
      query: z.string().trim().min(1).max(120).optional(),
      subject: subjectName.optional(),
      from: isoDate.optional(),
      to: isoDate.optional(),
      done: z.boolean().optional(),
    }),
    run(input, book) {
      if (!input.query && !input.subject)
        return refuse('Donne un texte ou une matière à chercher.');
      if (input.from && input.to) {
        const invalid = rangeRefusal(input.from, input.to, MAX_RANGE_DAYS);
        if (invalid) return invalid;
      }
      const subject = input.subject === undefined ? null : findSubject(book, input.subject);
      if (subject && isRefusal(subject)) return subject;
      const subjects = book.rows('subjects');
      const query = fold(input.query ?? '');
      const inRange = (row: { date: IsoDate }) =>
        (!input.from || row.date >= input.from) && (!input.to || row.date <= input.to);
      const blocks = book
        .rows('blocks')
        .filter(inRange)
        .filter((block) => !subject || block.subjectId === subject.id)
        .filter((block) =>
          [
            block.title,
            block.room ?? '',
            subjects.find((s) => s.id === block.subjectId)?.name ?? '',
          ].some((text) => fold(text).includes(query)),
        )
        .toSorted((a, b) => a.date.localeCompare(b.date) || byStart(a, b));
      const tasks =
        input.subject !== undefined
          ? []
          : book
              .rows('tasks')
              .filter(inRange)
              .filter(
                (task) =>
                  (input.done === undefined || task.done === input.done) &&
                  fold(task.title).includes(query),
              )
              .toSorted((a, b) => a.date.localeCompare(b.date) || byPlace(a, b));
      return {
        today: book.today,
        timeZone: book.timeZone,
        blocks: blocks.slice(0, MAX_BULK).map((block) => blockOut(block, subjects)),
        tasks: tasks.slice(0, MAX_BULK).map((task) => taskOut(task, book.today)),
        ...(blocks.length > MAX_BULK || tasks.length > MAX_BULK ? { truncated: true } : {}),
      };
    },
  }),
  tool({
    name: 'find_free_slots',
    title: 'Trouver du temps libre',
    description:
      'Les plages libres d’au moins « minutes » minutes, jour par jour, de « from » ' +
      `(aujourd’hui par défaut) à « to », ${MAX_FREE_DAYS} jours au maximum. Cherche dans ses heures ` +
      'visibles, ou entre « earliest » et « latest ». Les jours et heures déjà passés sont ' +
      'ignorés. Utilise-le avant de placer un nouveau créneau.',
    effect: 'read',
    input: z.strictObject({
      minutes: z.int().min(15).max(1440),
      from: isoDate.optional(),
      to: isoDate.optional(),
      earliest: clock.optional(),
      latest: clock.optional(),
    }),
    run(input, book) {
      const from = input.from ?? book.today;
      const to = input.to ?? from;
      const invalid = rangeRefusal(from, to, MAX_FREE_DAYS);
      if (invalid) return invalid;
      const settings = book.row('settings', 'me');
      const start =
        input.earliest === undefined ? (settings?.dayStart ?? 420) : toMinutes(input.earliest);
      const end = input.latest === undefined ? (settings?.dayEnd ?? 1320) : toMinutes(input.latest);
      if (start >= end) return refuse(END_AFTER_START);
      const blocks = book.rows('blocks', { from, to });
      const days = datesBetween(from, to)
        .filter((date) => date >= book.today)
        .map((date) => {
          const windowStart =
            date === book.today ? Math.max(start, Math.ceil(minuteNow(book) / 15) * 15) : start;
          const free = freeIntervals(
            blocks.filter((block) => block.date === date),
            { start: windowStart, end },
          )
            .filter((gap) => gap.end - gap.start >= input.minutes)
            .map((gap) => ({
              start: toClock(gap.start),
              end: toClock(gap.end),
              minutes: gap.end - gap.start,
            }));
          return { date, weekday: weekdayOf(date), free };
        })
        .filter((day) => day.free.length);
      return { today: book.today, timeZone: book.timeZone, minutes: input.minutes, days };
    },
  }),
  tool({
    name: 'get_workload',
    title: 'Voir la charge de travail',
    description:
      `Sa charge de travail sur une période (cette semaine par défaut, ${MAX_RANGE_DAYS} jours au maximum) ` +
      ': minutes prévues par jour et par matière, et ses tâches faites, à faire ou en ' +
      'retard. Deux créneaux qui se chevauchent comptent tous les deux.',
    effect: 'read',
    input: z.strictObject({ from: isoDate.optional(), to: isoDate.optional() }),
    run(input, book) {
      const from = input.from ?? mondayOf(book.today);
      const to = input.to ?? addDays(mondayOf(book.today), 6);
      const invalid = rangeRefusal(from, to, MAX_RANGE_DAYS);
      if (invalid) return invalid;
      const blocks = book.rows('blocks', { from, to });
      const tasks = book.rows('tasks', { from, to });
      const subjects = book.rows('subjects');
      const totals = new Map<string | null, number>();
      for (const block of blocks) {
        const name = subjects.find((s) => s.id === block.subjectId)?.name ?? null;
        totals.set(name, (totals.get(name) ?? 0) + block.end - block.start);
      }
      const days = datesBetween(from, to).map((date) => {
        const dayBlocks = blocks.filter((block) => block.date === date);
        const dayTasks = tasks.filter((task) => task.date === date);
        return {
          date,
          weekday: weekdayOf(date),
          minutes: dayBlocks.reduce((sum, block) => sum + block.end - block.start, 0),
          blocks: dayBlocks.length,
          tasks: dayTasks.length,
          done: dayTasks.filter((task) => task.done).length,
        };
      });
      const done = tasks.filter((task) => task.done).length;
      return {
        today: book.today,
        from,
        to,
        plannedMinutes: days.reduce((sum, day) => sum + day.minutes, 0),
        days,
        subjects: [...totals]
          .map(([subject, minutes]) => ({ subject, minutes }))
          .toSorted((a, b) => b.minutes - a.minutes),
        tasks: {
          total: tasks.length,
          done,
          open: tasks.length - done,
          late: tasks.filter((task) => !task.done && task.date < book.today).length,
        },
      };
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
    name: 'add_subject',
    title: 'Ajouter une matière',
    description:
      'Crée une matière. « color » est facultative. Si une matière porte déjà ce nom (sans ' +
      'tenir compte des accents ni des majuscules), elle est renvoyée telle quelle. ' +
      'Demande avant de créer une matière que la personne n’a pas nommée.',
    effect: 'write',
    input: z.strictObject({
      name: z.string().trim().min(1).max(80),
      color: z.enum(SUBJECT_COLORS).optional(),
    }),
    run(input, book) {
      const subjects = book.rows('subjects');
      const same = subjects.find((subject) => fold(subject.name) === fold(input.name));
      if (same) return { subject: subjectOut(same) };
      const subject: Subject = {
        id: book.newId(),
        name: input.name,
        color: input.color ?? SUBJECT_COLORS[subjects.length % SUBJECT_COLORS.length]!,
        createdAt: book.now,
      };
      book.put('subjects', subject);
      return { subject: subjectOut(subject) };
    },
  }),
  tool({
    name: 'update_subject',
    title: 'Modifier une matière',
    description:
      'Renomme une matière ou change sa couleur. « subject » : son nom actuel ou son ' +
      'identifiant. Refusé si le nouveau nom est déjà celui d’une autre matière.',
    effect: 'write',
    input: z.strictObject({
      subject: subjectName,
      name: z.string().trim().min(1).max(80).optional(),
      color: z.enum(SUBJECT_COLORS).optional(),
    }),
    run(input, book) {
      const subject = findSubject(book, input.subject);
      if (isRefusal(subject)) return subject;
      const name = input.name ?? subject.name;
      if (
        input.name !== undefined &&
        book
          .rows('subjects')
          .some((other) => other.id !== subject.id && fold(other.name) === fold(name))
      )
        return refuse('Une autre matière porte déjà ce nom.');
      const next = {
        ...subject,
        name,
        color: input.color ?? subject.color,
      };
      book.put('subjects', next);
      return { subject: subjectOut(next) };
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
    name: 'add_recurring_block',
    title: 'Répéter un créneau',
    description:
      'Ajoute le même créneau chaque semaine aux jours « weekdays », de « from » à « until ' +
      '» inclus. « everyWeeks: 2 » : une semaine sur deux, à partir de la semaine de « from ' +
      `». Au plus ${MAX_RECURRING} créneaux. Ce sont ensuite des créneaux indépendants : pour en changer ` +
      'ou en supprimer plusieurs, utilise batch_operations. Réessayer ne crée pas de ' +
      'doublon.',
    effect: 'write',
    input: blockFields.omit({ date: true }).extend({
      from: isoDate,
      until: isoDate,
      weekdays: z
        .array(z.enum(['lundi', 'mardi', 'mercredi', 'jeudi', 'vendredi', 'samedi', 'dimanche']))
        .min(1)
        .max(7)
        .refine((days) => new Set(days).size === days.length, 'Chaque jour doit être unique.'),
      everyWeeks: z.int().min(1).max(4).default(1),
    }),
    run({ from, until, weekdays, everyWeeks, ...fields }, book) {
      const invalid = rangeRefusal(from, until, MAX_RECURRING_DAYS);
      if (invalid) return invalid;
      const dates = occurrences(from, until, weekdays, everyWeeks);
      if (dates.length === 0) return refuse('Aucun de ces jours ne tombe dans la période.');
      if (dates.length > MAX_RECURRING) {
        return refuse(
          `Cela ferait ${dates.length} créneaux, ${MAX_RECURRING} au maximum. Raccourcis la période.`,
        );
      }
      const blocks = addAll(dates, 'Créneau', (date) => addBlock({ ...fields, date }, book));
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
      // One millisecond apart, so the day lists them in the order given.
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
        // As the app does when the user moves a task: a slot taken on the new day is dropped.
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
  tool({
    name: 'batch_operations',
    title: 'Faire plusieurs changements',
    description:
      `Fait plusieurs changements d’un coup (jusqu’à ${MAX_BULK}) : déplacer, cocher, renommer ou ` +
      'supprimer plusieurs créneaux ou tâches. Chaque opération nomme un outil de ' +
      'modification et ses arguments, et voit les changements des précédentes. Si une ' +
      'opération est refusée, rien n’est fait et le message dit laquelle corriger.',
    effect: 'delete',
    input: z.strictObject({
      operations: z
        .array(
          z.strictObject({ tool: z.string().min(1), arguments: z.record(z.string(), z.unknown()) }),
        )
        .min(1)
        .max(MAX_BULK),
    }),
    run({ operations }, book) {
      const results: JsonObject[] = [];
      for (const [index, operation] of operations.entries()) {
        const entry = TOOLS.find((candidate) => candidate.name === operation.tool);
        const result =
          !entry || entry.effect === 'read' || entry.name === 'batch_operations'
            ? refuse(`Outil non autorisé : ${operation.tool}.`)
            : invoke(entry, operation.arguments, book);
        if (isRefusal(result))
          return refuse(
            `Opération ${index + 1} (${operation.tool}) : ${result.message} Rien n’a été fait.`,
          );
        results.push({ tool: operation.tool, ...result });
      }
      return { results };
    },
  }),
];
