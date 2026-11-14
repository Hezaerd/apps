import { createCollection, createIndexedDB, indexedDBCollectionOptions } from '@tanstack/react-db';

import type {
  Asset,
  Block,
  CollectionName,
  DayNote,
  Decoration,
  Session,
  Settings,
  Stroke,
  Subject,
  Task,
} from '../../shared/records.ts';
import { COLLECTIONS } from '../../shared/records.ts';
import type { IsoDate } from '../lib/dates.ts';

export { SUBJECT_COLORS, THEMES } from '../../shared/records.ts';
export type {
  Asset,
  Block,
  DayNote,
  Decoration,
  DecorationKind,
  Mood,
  PrioritySlot,
  Session,
  Settings,
  Stroke,
  Subject,
  SubjectColor,
  Task,
  Theme,
} from '../../shared/records.ts';

// One store per synced collection; adding one means bumping `version`.
const db = await createIndexedDB({
  name: 'cozycal',
  version: 5,
  stores: Object.keys(COLLECTIONS) as CollectionName[],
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
