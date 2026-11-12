import { createCollection, createIndexedDB, indexedDBCollectionOptions } from '@tanstack/react-db';

import type { IsoDate } from '../lib/dates.ts';

export const SUBJECT_COLORS = ['pink', 'lilac', 'mint', 'butter', 'sky', 'peach'] as const;
export type SubjectColor = (typeof SUBJECT_COLORS)[number];

export interface Subject {
  id: string;
  name: string;
  color: SubjectColor;
  createdAt: number;
}

/** A planned slot. `start` and `end` are minutes since local midnight. */
export interface Block {
  id: string;
  date: IsoDate;
  start: number;
  end: number;
  title: string;
  subjectId: string | null;
  /** Send a reminder a few minutes before the start. Absent on older blocks, meaning no. */
  remind?: boolean;
}

export type PrioritySlot = 1 | 2 | 3;

export interface Task {
  id: string;
  date: IsoDate;
  title: string;
  done: boolean;
  priority: PrioritySlot | null;
  createdAt: number;
}

export type Mood = 1 | 2 | 3 | 4 | 5;

export interface DayNote {
  date: IsoDate;
  mood: Mood | null;
  proud: string;
  grateful: string;
  brainDump: string;
}

/**
 * Time actually studied. Timestamps are epoch milliseconds, so the timer stays right when the app
 * is suspended. `title` is copied from the block so the record survives edits to the plan.
 */
export interface Session {
  id: string;
  date: IsoDate;
  subjectId: string | null;
  blockId: string | null;
  title: string;
  startedAt: number;
  endedAt: number | null;
  pausedAt: number | null;
  /** Total of the pauses that have already ended. */
  pausedMs: number;
  /** Wall-clock end of the planned block, or null for a free session. */
  targetEnd: number | null;
  done: boolean;
}

export type DecorationKind = 'sticker' | 'photo' | 'washi';

/**
 * Something stuck on a page. Positions and sizes are in page units (the page is 820 by 1180),
 * so a decoration keeps its place whatever the screen size.
 */
export interface Decoration {
  id: string;
  /** The page it is stuck on, such as `day:2026-11-10`, `week:2026-W46` or `month:2026-11`. */
  page: string;
  kind: DecorationKind;
  /** A starter sticker (`builtin:star`), the id of an imported image, or a washi pattern name. */
  source: string;
  /** Centre of the decoration. */
  x: number;
  y: number;
  width: number;
  height: number;
  /** Degrees, clockwise. */
  rotation: number;
  /** Stack order: higher is on top. */
  z: number;
}

/** An image they imported. The id is the SHA-256 of its bytes, which live outside this database. */
export interface Asset {
  id: string;
  kind: 'sticker' | 'photo';
  width: number;
  height: number;
  createdAt: number;
}

/** One line drawn on a page. Erasing replaces a row with its remaining pieces, never edits it. */
export interface Stroke {
  id: string;
  page: string;
  /** The line as a flat list of page coordinates: `[x0, y0, x1, y1, …]`. */
  points: number[];
  color: string;
  width: number;
  createdAt: number;
}

export const THEMES = ['rose', 'lavande', 'menthe', 'peche', 'ciel'] as const;
export type Theme = (typeof THEMES)[number];

/** One row, with the id `me`. */
export interface Settings {
  id: 'me';
  theme?: Theme;
  font?: 'lexend' | 'opendyslexic';
  /** Titles in the handwritten face. Some readers prefer them plain. */
  handTitles?: boolean;
  /** First and last minute shown on the schedule. */
  dayStart?: number;
  dayEnd?: number;
}

// Every store is declared here; adding one means bumping `version`.
const db = await createIndexedDB({
  name: 'cozycal',
  version: 5,
  stores: [
    'tasks',
    'subjects',
    'blocks',
    'dayNotes',
    'sessions',
    'decorations',
    'assets',
    'settings',
    'strokes',
  ],
});

export const tasks = createCollection(
  indexedDBCollectionOptions<Task>({ db, name: 'tasks', getKey: (task) => task.id }),
);

export const subjects = createCollection(
  indexedDBCollectionOptions<Subject>({ db, name: 'subjects', getKey: (subject) => subject.id }),
);

export const blocks = createCollection(
  indexedDBCollectionOptions<Block>({ db, name: 'blocks', getKey: (block) => block.id }),
);

export const dayNotes = createCollection(
  indexedDBCollectionOptions<DayNote>({ db, name: 'dayNotes', getKey: (note) => note.date }),
);

export const sessions = createCollection(
  indexedDBCollectionOptions<Session>({ db, name: 'sessions', getKey: (session) => session.id }),
);

export const decorations = createCollection(
  indexedDBCollectionOptions<Decoration>({ db, name: 'decorations', getKey: (item) => item.id }),
);

export const assets = createCollection(
  indexedDBCollectionOptions<Asset>({ db, name: 'assets', getKey: (asset) => asset.id }),
);

export const settings = createCollection(
  indexedDBCollectionOptions<Settings>({ db, name: 'settings', getKey: (row) => row.id }),
);

export const strokes = createCollection(
  indexedDBCollectionOptions<Stroke>({ db, name: 'strokes', getKey: (stroke) => stroke.id }),
);

export function patchDayNote(date: IsoDate, patch: Partial<Omit<DayNote, 'date'>>): void {
  if (dayNotes.has(date)) {
    dayNotes.update(date, (note) => {
      Object.assign(note, patch);
    });
    return;
  }
  dayNotes.insert({ date, mood: null, proud: '', grateful: '', brainDump: '', ...patch });
}
