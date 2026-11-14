import assert from 'node:assert/strict';
import { createECDH, hkdfSync, createDecipheriv } from 'node:crypto';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { registerHooks, stripTypeScriptTypes } from 'node:module';
import { DatabaseSync } from 'node:sqlite';

import { COLLECTIONS, rowKey } from '../shared/records.ts';
import type { Block, DayNote, RowOf, Subject, Task } from '../shared/records.ts';
import { runTool } from './assistant.ts';
import type {
  AgentMessage,
  Book,
  ChangePage,
  DateFilter,
  Readable,
  ToolOutcome,
  Writable,
} from './assistant.ts';

type Rows = Partial<Record<Readable, Record<string, unknown>[]>>;

const inDay = (row: { date?: string }, on?: DateFilter) =>
  !on ||
  ('date' in on && row.date === on.date) ||
  ('until' in on && (row.date ?? '') <= on.until) ||
  ('from' in on && (row.date ?? '') >= on.from && (row.date ?? '') <= on.to);

/** Their notebook in memory. A call's writes land only when the call succeeds, as in the Notebook. */
function notebook(initial: Rows, today = '2026-11-14', now = 1000, hasReminderDevice = true) {
  const stored = new Map<string, Map<string, unknown>>();
  for (const [collection, rows] of Object.entries(initial)) {
    const name = collection as Readable;
    stored.set(name, new Map(rows.map((row) => [rowKey(name, row as never), row])));
  }
  let ids = 0;
  let messages: AgentMessage[] = [];

  function call(name: string, args?: unknown): ToolOutcome {
    const writes: Array<{ c: Writable; k: string; v: unknown }> = [];
    let pending = [...messages];
    const book: Book = {
      hasReminderDevice,
      lastSent: 0,
      messages: () => pending,
      notify(at, body) {
        const message = { id: book.newId(), at, body };
        pending.push(message);
        return message;
      },
      cancelMessage(id) {
        pending = pending.filter((message) => message.id !== id);
      },
      agent: { id: 'caller', name: 'Claude' },
      changes: () => ({ cursor: 0, more: false, changes: [] }),
      today,
      timeZone: 'Europe/Paris',
      now,
      rows<C extends Readable>(collection: C, on?: DateFilter) {
        const current = new Map(stored.get(collection));
        for (const write of writes) if (write.c === collection) current.set(write.k, write.v);
        return [...current.values()].filter(
          (row) => row && inDay(row as { date?: string }, on),
        ) as RowOf<C>[];
      },
      row<C extends Readable>(collection: C, key: string) {
        return (book.rows(collection).find((row) => rowKey(collection, row) === key) ??
          null) as RowOf<C> | null;
      },
      put(collection, row) {
        writes.push({
          c: collection,
          k: rowKey(collection, row),
          v: COLLECTIONS[collection].schema.parse(row),
        });
      },
      remove(collection, key) {
        writes.push({ c: collection, k: key, v: null });
      },
      newId: () => `new-${(ids += 1)}`,
    };
    const outcome = runTool(name, args, book);
    if (outcome.ok) {
      messages = pending;
      for (const write of writes) {
        const rows = stored.get(write.c) ?? new Map<string, unknown>();
        if (write.v === null) rows.delete(write.k);
        else rows.set(write.k, write.v);
        stored.set(write.c, rows);
      }
    }
    return outcome;
  }

  const all = <C extends Readable>(collection: C) =>
    [...(stored.get(collection)?.values() ?? [])] as RowOf<C>[];
  return { call, all };
}

function data(outcome: ToolOutcome): Record<string, unknown> {
  assert.ok(outcome.ok, outcome.ok ? '' : outcome.message);
  return outcome.data as Record<string, unknown>;
}

function refused(outcome: ToolOutcome): string {
  assert.ok(!outcome.ok, 'the call should have been refused');
  return outcome.message;
}

const maths: Subject = { id: 's-maths', name: 'Maths', color: 'mint', createdAt: 1 };
const french: Subject = { id: 's-fr', name: 'Français', color: 'pink', createdAt: 2 };
const block = (fields: Partial<Block>): Block => ({
  id: 'b1',
  date: '2026-11-14',
  start: 600,
  end: 660,
  title: '',
  subjectId: null,
  remind: false,
  ...fields,
});
const task = (fields: Partial<Task>): Task => ({
  id: 't1',
  date: '2026-11-14',
  title: 'Lire',
  done: false,
  priority: null,
  createdAt: 1,
  ...fields,
});

test('a day shows them blocks in order with clock times, priorities first, the note and today', () => {
  const { call } = notebook({
    subjects: [maths],
    blocks: [
      block({ id: 'late', start: 840, end: 900, subjectId: 's-maths', title: 'Révision' }),
      block({ id: 'early', start: 540, end: 570 }),
      block({ id: 'other-day', date: '2026-11-15' }),
    ],
    tasks: [
      task({ id: 'plain', createdAt: 1 }),
      task({ id: 'second', priority: 2, createdAt: 2 }),
      task({ id: 'first', priority: 1, createdAt: 3 }),
    ],
    dayNotes: [{ date: '2026-11-14', mood: 4, proud: 'Fini', grateful: '', brainDump: '' }],
  });
  const day = data(call('get_day', {}));
  assert.equal(day.today, '2026-11-14');
  assert.equal(day.timeZone, 'Europe/Paris');
  assert.equal(day.weekday, 'samedi');
  assert.deepEqual(day.blocks, [
    {
      id: 'early',
      date: '2026-11-14',
      start: '09:00',
      end: '09:30',
      title: '',
      subject: null,
      remind: false,
      room: null,
    },
    {
      id: 'late',
      date: '2026-11-14',
      start: '14:00',
      end: '15:00',
      title: 'Révision',
      subject: 'Maths',
      remind: false,
      room: null,
    },
  ]);
  assert.deepEqual(
    (day.tasks as Task[]).map((entry) => entry.id),
    ['first', 'second', 'plain'],
  );
  assert.deepEqual(day.note, { mood: 4, proud: 'Fini', grateful: '', brainDump: '' });
});

test('a block from before reminders existed reads as having no reminder', () => {
  const { remind: _, ...legacy } = block({});
  const { call } = notebook({ blocks: [legacy] });
  const day = data(call('get_day', { date: '2026-11-14' }));
  assert.equal((day.blocks as { remind: boolean }[])[0]?.remind, false);
});

test('a week runs from Monday to Sunday around the given day', () => {
  const { call } = notebook({
    blocks: [block({ date: '2026-11-09' }), block({ id: 'b2', date: '2026-11-16' })],
  });
  const week = data(call('get_week', { date: '2026-11-14' }));
  const days = week.days as { date: string; weekday: string; blocks: unknown[] }[];
  assert.deepEqual(
    days.map((day) => `${day.weekday} ${day.date}`),
    [
      'lundi 2026-11-09',
      'mardi 2026-11-10',
      'mercredi 2026-11-11',
      'jeudi 2026-11-12',
      'vendredi 2026-11-13',
      'samedi 2026-11-14',
      'dimanche 2026-11-15',
    ],
  );
  assert.equal(days[0]?.blocks.length, 1);
  assert.equal(
    days.reduce((sum, day) => sum + day.blocks.length, 0),
    1,
  );
});

test('open tasks are the unticked ones up to today, oldest first, with the late ones marked', () => {
  const { call } = notebook({
    tasks: [
      task({ id: 'today', date: '2026-11-14' }),
      task({ id: 'old', date: '2026-11-10' }),
      task({ id: 'ticked', date: '2026-11-12', done: true }),
      task({ id: 'tomorrow', date: '2026-11-15' }),
    ],
  });
  const open = data(call('list_open_tasks', {}));
  assert.deepEqual(
    (open.tasks as { id: string; late?: true }[]).map((entry) => [entry.id, entry.late ?? false]),
    [
      ['old', true],
      ['today', false],
    ],
  );
});

test('adding a block stores minutes and finds their subject whatever the case or accents', () => {
  const { call, all } = notebook({ subjects: [maths, french] });
  const added = data(
    call('add_block', { date: '2026-11-15', start: '14:00', end: '15:30', subject: 'francais' }),
  );
  assert.deepEqual(added.block, {
    id: 'new-1',
    date: '2026-11-15',
    start: '14:00',
    end: '15:30',
    title: '',
    subject: 'Français',
    remind: false,
    room: null,
  });
  assert.deepEqual(all('blocks'), [
    {
      id: 'new-1',
      date: '2026-11-15',
      start: 840,
      end: 930,
      title: '',
      subjectId: 's-fr',
      remind: false,
      room: '',
    },
  ]);
});

test('adding the same block again returns the first one and adds nothing', () => {
  const { call, all } = notebook({ subjects: [maths] });
  const args = {
    date: '2026-11-15',
    start: '14:00',
    end: '15:00',
    title: 'Révision',
    subject: 'Maths',
  };
  const first = data(call('add_block', args));
  const again = data(call('add_block', args));
  assert.deepEqual(again, first);
  assert.equal(all('blocks').length, 1);
});

test('a block with an unknown subject, or ending before it starts, is refused and nothing changes', () => {
  const { call, all } = notebook({ subjects: [maths] });
  assert.match(
    refused(
      call('add_block', { date: '2026-11-15', start: '14:00', end: '15:00', subject: 'Chimie' }),
    ),
    /Chimie.*Maths/,
  );
  refused(call('add_block', { date: '2026-11-15', start: '15:00', end: '14:00' }));
  assert.deepEqual(all('blocks'), []);
});

test('arguments the tool does not know, or in the wrong shape, are explained in French', () => {
  const { call } = notebook({});
  assert.match(
    refused(call('add_block', { date: '2026-11-15', start: '14h', end: '15:00' })),
    /start/,
  );
  assert.match(refused(call('get_day', { day: 'demain' })), /Arguments invalides.*non reconnue/);
  assert.match(refused(call('get_day', { date: '2026-02-30' })), /date/);
  assert.match(refused(call('wipe_everything', {})), /Outil inconnu/);
});

test('updating a block changes only the given fields and keeps fields it does not know', () => {
  const stored = { ...block({ subjectId: 's-maths', title: 'Révision' }), sticker: 'star' };
  const { call, all } = notebook({ subjects: [maths], blocks: [stored] });
  data(call('update_block', { id: 'b1', start: '09:30', subject: null }));
  assert.deepEqual(all('blocks'), [{ ...stored, start: 570, subjectId: null }]);
  refused(call('update_block', { id: 'b1', end: '09:00' }));
  refused(call('update_block', { id: 'nope', title: 'x' }));
});

test('a block keeps its room, and null clears it', () => {
  const { call, all } = notebook({});
  const added = data(
    call('add_block', { date: '2026-11-15', start: '14:00', end: '15:00', room: ' B204 ' }),
  );
  assert.equal((added.block as { room: string | null }).room, 'B204');
  data(call('add_block', { date: '2026-11-15', start: '14:00', end: '15:00', room: 'C12' }));
  assert.equal(all('blocks').length, 2, 'same hours in another room is another block');
  const bulk = data(
    call('add_blocks', {
      blocks: [{ date: '2026-11-16', start: '08:00', end: '09:00', room: 'D1' }],
    }),
  );
  assert.equal((bulk.blocks as { room: string | null }[])[0]?.room, 'D1');
  const cleared = data(call('update_block', { id: 'new-1', room: null }));
  assert.equal((cleared.block as { room: string | null }).room, null);
  assert.equal(all('blocks')[0]?.room, '');
});

test('deleting a block removes it, and an unknown one is refused', () => {
  const { call, all } = notebook({ blocks: [block({})] });
  assert.deepEqual(data(call('delete_block', { id: 'b1' })), { deleted: 'b1' });
  assert.deepEqual(all('blocks'), []);
  refused(call('delete_block', { id: 'b1' }));
});

test('a task goes on today by default, and a retried add returns the same task', () => {
  const { call, all } = notebook({});
  const first = data(call('add_task', { title: '  Appeler mamie ' }));
  assert.deepEqual(first.task, {
    id: 'new-1',
    date: '2026-11-14',
    title: 'Appeler mamie',
    done: false,
    priority: null,
  });
  assert.deepEqual(data(call('add_task', { title: 'Appeler mamie' })), first);
  assert.equal(all('tasks').length, 1);
});

test('a priority place already taken that day is refused', () => {
  const { call, all } = notebook({ tasks: [task({ priority: 1 })] });
  assert.match(refused(call('add_task', { title: 'Autre', priority: 1 })), /priorité 1/);
  data(call('add_task', { title: 'Autre', priority: 2 }));
  assert.equal(all('tasks').length, 2);
});

test('ticking a task, and moving it to a day where its place is taken makes it a plain task', () => {
  const { call, all } = notebook({
    tasks: [
      task({ id: 'mine', priority: 1 }),
      task({ id: 'there', date: '2026-11-16', priority: 1 }),
    ],
  });
  data(call('update_task', { id: 'mine', done: true }));
  assert.equal(all('tasks').find((entry) => entry.id === 'mine')?.done, true);
  const moved = data(call('update_task', { id: 'mine', date: '2026-11-16' }));
  assert.equal((moved.task as Task).priority, null);
  refused(call('update_task', { id: 'mine', priority: 1 }));
  assert.equal(all('tasks').find((entry) => entry.id === 'mine')?.priority, null);
});

test('deleting a task removes it', () => {
  const { call, all } = notebook({ tasks: [task({})] });
  data(call('delete_task', { id: 't1' }));
  assert.deepEqual(all('tasks'), []);
});

test('the day note grows on a new line, never loses their words, and a retry adds nothing', () => {
  const note: DayNote = {
    date: '2026-11-14',
    mood: null,
    proud: 'Mon exposé',
    grateful: '',
    brainDump: '',
  };
  const { call, all } = notebook({ dayNotes: [note] });
  data(call('add_to_day_note', { proud: 'Trois pages lues', mood: 4 }));
  data(call('add_to_day_note', { proud: 'Trois pages lues' }));
  data(call('add_to_day_note', { grateful: 'Le soleil' }));
  assert.deepEqual(all('dayNotes'), [
    {
      date: '2026-11-14',
      mood: 4,
      proud: 'Mon exposé\nTrois pages lues',
      grateful: 'Le soleil',
      brainDump: '',
    },
  ]);
  refused(call('add_to_day_note', {}));
});

test('a note for a day with none yet is created', () => {
  const { call, all } = notebook({});
  data(call('add_to_day_note', { date: '2026-11-20', brainDump: 'Acheter des feutres' }));
  assert.deepEqual(all('dayNotes'), [
    { date: '2026-11-20', mood: null, proud: '', grateful: '', brainDump: 'Acheter des feutres' },
  ]);
});

test('several blocks are added in one call, and a retry adds nothing more', () => {
  const { call, all } = notebook({ subjects: [maths], blocks: [block({ id: 'there' })] });
  const args = {
    blocks: [
      { date: '2026-11-16', start: '09:00', end: '10:00', subject: 'maths' },
      { date: '2026-11-17', start: '14:00', end: '15:30', title: 'Révision', remind: true },
      { date: '2026-11-14', start: '10:00', end: '11:00' },
      { date: '2026-11-16', start: '09:00', end: '10:00', subject: 'maths' },
    ],
  };
  const added = data(call('add_blocks', args)).blocks as { id: string; subject: string | null }[];
  assert.deepEqual(
    added.map((entry) => [entry.id, entry.subject]),
    [
      ['new-1', 'Maths'],
      ['new-2', null],
      ['there', null],
      ['new-1', 'Maths'],
    ],
  );
  assert.equal(all('blocks').length, 3);
  assert.deepEqual(data(call('add_blocks', args)).blocks, added);
  assert.equal(all('blocks').length, 3);
});

test('one bad block refuses the whole call, names it, and adds none', () => {
  const { call, all } = notebook({ subjects: [maths] });
  const message = refused(
    call('add_blocks', {
      blocks: [
        { date: '2026-11-16', start: '09:00', end: '10:00' },
        { date: '2026-11-16', start: '11:00', end: '12:00', subject: 'Chimie' },
      ],
    }),
  );
  assert.match(message, /^Créneau 2 : .*Chimie.*Rien n’a été ajouté\.$/);
  assert.match(refused(call('add_blocks', { blocks: [] })), /blocks/);
  assert.match(
    refused(call('add_blocks', { blocks: [{ date: '2026-11-16', start: '9h', end: '10:00' }] })),
    /blocks\.0\.start/,
  );
  assert.deepEqual(all('blocks'), []);
});

test('several tasks are added in order, and a retry adds nothing more', () => {
  const { call, all } = notebook({});
  const args = {
    tasks: [
      { title: 'Lire le chapitre 3' },
      { title: 'Exercices', priority: 1 },
      { title: 'Fiche', date: '2026-11-15', priority: 1 },
    ],
  };
  const added = data(call('add_tasks', args)).tasks;
  assert.deepEqual(added, [
    { id: 'new-1', date: '2026-11-14', title: 'Lire le chapitre 3', done: false, priority: null },
    { id: 'new-2', date: '2026-11-14', title: 'Exercices', done: false, priority: 1 },
    { id: 'new-3', date: '2026-11-15', title: 'Fiche', done: false, priority: 1 },
  ]);
  assert.deepEqual(data(call('add_tasks', args)).tasks, added);
  assert.equal(all('tasks').length, 3);
  const today = data(call('get_day', {})).tasks as Task[];
  assert.deepEqual(
    today.map((entry) => entry.title),
    ['Exercices', 'Lire le chapitre 3'],
  );
});

test('two new tasks in one call cannot share a priority place', () => {
  const { call, all } = notebook({});
  assert.match(
    refused(
      call('add_tasks', {
        tasks: [
          { title: 'Exercices', priority: 2 },
          { title: 'Fiche', priority: 2 },
        ],
      }),
    ),
    /^Tâche 2 : La priorité 2/,
  );
  assert.deepEqual(all('tasks'), []);
});

test('plain tasks added together keep the order given, whatever order the rows come back in', () => {
  const { call, all } = notebook({});
  data(call('add_tasks', { tasks: [{ title: 'C' }, { title: 'A' }, { title: 'B' }] }));
  // Their app and get_day order plain tasks by createdAt; stored rows come back in key order.
  assert.deepEqual(
    all('tasks')
      .toSorted((a, b) => a.createdAt - b.createdAt || b.id.localeCompare(a.id))
      .map((entry) => entry.title),
    ['C', 'A', 'B'],
  );
});

test('a block off the quarter hour, which their editor cannot show, is refused', () => {
  const { call, all } = notebook({});
  assert.match(
    refused(call('add_block', { date: '2026-11-15', start: '09:07', end: '09:08' })),
    /start/,
  );
  assert.deepEqual(all('blocks'), []);
});

test('a range shows only occupied days in order and refuses reversed or excessive periods', () => {
  const { call } = notebook({ blocks: [block({ date: '2026-11-16' })], tasks: [task({})] });
  const result = data(call('get_range', { from: '2026-11-14', to: '2026-11-17' }));
  assert.equal(result.today, '2026-11-14');
  assert.equal(result.timeZone, 'Europe/Paris');
  assert.deepEqual(
    result.days,
    [
      data(call('get_day', { date: '2026-11-14' })),
      data(call('get_day', { date: '2026-11-16' })),
    ].map(({ note: _note, today: _today, timeZone: _tz, ...day }) => day),
  );
  assert.match(refused(call('get_range', { from: '2026-11-14', to: '2027-01-15' })), /62/);
  assert.match(
    refused(call('get_range', { from: '2026-11-15', to: '2026-11-14' })),
    /après son début/,
  );
});

test('free slots honor their visible hours, merge overlaps and skip past dates and time today', () => {
  const { call } = notebook(
    {
      settings: [{ id: 'me', dayStart: 540, dayEnd: 1080 }],
      blocks: [
        block({ start: 600, end: 720 }),
        block({ id: 'overlap', start: 660, end: 750 }),
        block({ id: 'outside', start: 1050, end: 1200 }),
      ],
    },
    '2026-11-14',
    Date.parse('2026-11-14T09:07:00Z'),
  );
  assert.deepEqual(
    data(call('find_free_slots', { minutes: 30, from: '2026-11-13', to: '2026-11-15' })).days,
    [
      {
        date: '2026-11-14',
        weekday: 'samedi',
        free: [{ start: '12:30', end: '17:30', minutes: 300 }],
      },
      {
        date: '2026-11-15',
        weekday: 'dimanche',
        free: [{ start: '09:00', end: '18:00', minutes: 540 }],
      },
    ],
  );
  assert.deepEqual(
    data(call('find_free_slots', { minutes: 15, earliest: '13:00', latest: '14:00' })).days,
    [
      {
        date: '2026-11-14',
        weekday: 'samedi',
        free: [{ start: '13:00', end: '14:00', minutes: 60 }],
      },
    ],
  );
  assert.match(
    refused(call('find_free_slots', { minutes: 30, from: '2026-11-14', to: '2026-12-15' })),
    /31/,
  );
  assert.ok(refused(call('find_free_slots', { minutes: 30, earliest: '14:00', latest: '13:00' })));
});

test('free slots round the current local time up to a quarter hour and default to seven through twenty two', () => {
  const { call } = notebook({}, '2026-11-14', Date.parse('2026-11-14T09:07:00Z'));
  assert.deepEqual(data(call('find_free_slots', { minutes: 15 })).days, [
    {
      date: '2026-11-14',
      weekday: 'samedi',
      free: [{ start: '10:15', end: '22:00', minutes: 705 }],
    },
  ]);
});

test('search matches accents, rooms, subject names and task titles with date and done filters', () => {
  const { call } = notebook({
    subjects: [french],
    blocks: [block({ subjectId: french.id }), block({ id: 'room', room: 'Amphi É' })],
    tasks: [task({ title: 'Français' }), task({ id: 'done', title: 'Français', done: true })],
  });
  assert.equal((data(call('search', { query: 'FRANCAIS' })).blocks as unknown[]).length, 1);
  assert.equal((data(call('search', { query: 'amphi e' })).blocks as unknown[]).length, 1);
  assert.equal(
    (data(call('search', { query: 'francais', done: true })).tasks as unknown[]).length,
    1,
  );
  const result = data(call('search', { subject: 'francais' }));
  assert.deepEqual(result.tasks, []);
  assert.equal((result.blocks as unknown[]).length, 1);
  assert.deepEqual(data(call('search', { query: 'francais', from: '2026-11-15' })).blocks, []);
  assert.ok(refused(call('search', {})));
  assert.match(refused(call('search', { subject: 'unknown' })), /matière/);
});

test('search sorts and caps each result list and signals truncation', () => {
  const { call } = notebook({
    tasks: Array.from({ length: 51 }, (_, i) =>
      task({ id: `t${i}`, priority: i === 50 ? 1 : null, createdAt: 51 - i }),
    ),
  });
  const result = data(call('search', { query: 'Lire' }));
  assert.equal(result.truncated, true);
  assert.equal((result.tasks as Task[]).length, 50);
  assert.equal((result.tasks as Task[])[0]?.id, 't50');
});

test('workload sums overlapping blocks, includes empty days and counts late open tasks', () => {
  const { call } = notebook({
    subjects: [maths],
    blocks: [block({ subjectId: maths.id }), block({ id: 'overlap', start: 630, end: 660 })],
    tasks: [task({ date: '2026-11-13' }), task({ id: 'done', done: true })],
  });
  const result = data(call('get_workload'));
  assert.equal(result.from, '2026-11-09');
  assert.equal(result.to, '2026-11-15');
  assert.equal(result.plannedMinutes, 90);
  assert.deepEqual(result.subjects, [
    { subject: 'Maths', minutes: 60 },
    { subject: null, minutes: 30 },
  ]);
  assert.deepEqual(result.tasks, { total: 2, done: 1, open: 1, late: 1 });
  const days = result.days as Array<Record<string, unknown>>;
  assert.equal(days.length, 7);
  assert.deepEqual(days[0], {
    date: '2026-11-09',
    weekday: 'lundi',
    minutes: 0,
    blocks: 0,
    tasks: 0,
    done: 0,
  });
  assert.deepEqual(days[5], {
    date: '2026-11-14',
    weekday: 'samedi',
    minutes: 90,
    blocks: 2,
    tasks: 1,
    done: 1,
  });
});

test('recurring blocks follow weekdays every two weeks from the first Monday and retries add nothing', () => {
  const { call, all } = notebook({ subjects: [maths] });
  const input = {
    from: '2026-11-11',
    until: '2026-12-01',
    weekdays: ['lundi', 'mercredi'],
    everyWeeks: 2,
    start: '09:00',
    end: '10:00',
    subject: 'Maths',
  };
  const first = data(call('add_recurring_block', input));
  assert.deepEqual(
    (first.blocks as Block[]).map((b) => b.date),
    ['2026-11-11', '2026-11-23', '2026-11-25'],
  );
  assert.equal(all('blocks').length, 3);
  assert.deepEqual(data(call('add_recurring_block', input)), first);
  assert.equal(all('blocks').length, 3);
});

test('recurring blocks refuse empty, excessive, duplicate and invalid schedules without writes', () => {
  const { call, all } = notebook({});
  const input = {
    from: '2026-11-14',
    until: '2026-11-14',
    weekdays: ['lundi'],
    start: '09:00',
    end: '10:00',
  };
  assert.match(refused(call('add_recurring_block', input)), /Aucun de ces jours/);
  assert.match(refused(call('add_recurring_block', { ...input, until: '2030-01-01' })), /366/);
  const everyDay = ['lundi', 'mardi', 'mercredi', 'jeudi', 'vendredi', 'samedi', 'dimanche'];
  assert.match(
    refused(call('add_recurring_block', { ...input, until: '2027-03-01', weekdays: everyDay })),
    /108 créneaux, 100 au maximum/,
  );
  assert.ok(refused(call('add_recurring_block', { ...input, weekdays: ['samedi', 'samedi'] })));
  assert.ok(refused(call('add_recurring_block', { ...input, weekdays: ['samedi'], end: '08:00' })));
  assert.deepEqual(all('blocks'), []);
});

test('a batch sees earlier edits and returns each result in order', () => {
  const { call, all } = notebook({ tasks: [task({})] });
  const result = data(
    call('batch_operations', {
      operations: [
        { tool: 'update_task', arguments: { id: 't1', title: 'Relire' } },
        { tool: 'update_task', arguments: { id: 't1', done: true } },
      ],
    }),
  );
  assert.deepEqual(all('tasks'), [task({ title: 'Relire', done: true })]);
  assert.deepEqual(
    (result.results as Array<{ tool: string; task: Task }>).map((r) => [
      r.tool,
      r.task.title,
      r.task.done,
    ]),
    [
      ['update_task', 'Relire', false],
      ['update_task', 'Relire', true],
    ],
  );
});

test('one invalid batch operation rolls back earlier edits and names its position', () => {
  const { call, all } = notebook({ tasks: [task({})] });
  const message = refused(
    call('batch_operations', {
      operations: [
        { tool: 'delete_task', arguments: { id: 't1' } },
        { tool: 'add_block', arguments: { start: 'bad' } },
      ],
    }),
  );
  assert.match(message, /Opération 2 \(add_block\).*Arguments invalides.*Rien n’a été fait/s);
  assert.deepEqual(all('tasks'), [task({})]);
  assert.deepEqual(all('blocks'), []);
});

test('a batch refuses read tools, itself and unknown tools', () => {
  const { call } = notebook({});
  for (const name of ['get_day', 'batch_operations', 'unknown']) {
    assert.ok(
      refused(call('batch_operations', { operations: [{ tool: name, arguments: {} }] })).includes(
        name,
      ),
    );
  }
});

test('adding a subject twice returns one subject with the next default color and creation time', () => {
  const { call, all } = notebook({ subjects: [maths] });
  const first = data(call('add_subject', { name: ' Français ' }));
  assert.deepEqual(first, { subject: { id: 'new-1', name: 'Français', color: 'lilac' } });
  assert.deepEqual(data(call('add_subject', { name: 'FRANCAIS', color: 'sky' })), first);
  assert.equal(all('subjects').length, 2);
  assert.deepEqual(all('subjects')[1], {
    id: 'new-1',
    name: 'Français',
    color: 'lilac',
    createdAt: 1000,
  });
  assert.equal(
    (data(call('add_subject', { name: 'Histoire', color: 'peach' })).subject as Subject).color,
    'peach',
  );
});

test('updating a subject preserves its identity and refuses another subject name', () => {
  const { call, all } = notebook({ subjects: [maths, french] });
  assert.deepEqual(
    data(call('update_subject', { subject: 'MATHS', name: 'Analyse', color: 'sky' })),
    { subject: { id: maths.id, name: 'Analyse', color: 'sky' } },
  );
  assert.deepEqual(all('subjects')[0], { ...maths, name: 'Analyse', color: 'sky' });
  assert.ok(refused(call('update_subject', { subject: maths.id, name: 'FRANCAIS' })));
  assert.ok(refused(call('update_subject', { subject: 'absente', color: 'mint' })));
  assert.deepEqual(all('subjects')[0], { ...maths, name: 'Analyse', color: 'sky' });
  assert.deepEqual(data(call('update_subject', { subject: maths.id, name: 'ANALYSE' })), {
    subject: { id: maths.id, name: 'ANALYSE', color: 'sky' },
  });
});

test('a batch can create a subject and use it immediately, with all collections rolled back on refusal', () => {
  const { call, all } = notebook({});
  const operations = [
    { tool: 'add_subject', arguments: { name: 'Physique' } },
    {
      tool: 'add_block',
      arguments: { date: '2026-11-16', start: '09:00', end: '10:00', subject: 'Physique' },
    },
  ];
  assert.ok(
    refused(
      call('batch_operations', {
        operations: [...operations, { tool: 'delete_task', arguments: { id: 'missing' } }],
      }),
    ),
  );
  assert.deepEqual(all('subjects'), []);
  assert.deepEqual(all('blocks'), []);
  const result = data(call('batch_operations', { operations }));
  assert.equal((result.results as unknown[]).length, 2);
  assert.equal(all('blocks')[0]?.subjectId, all('subjects')[0]?.id);
});

test('a range includes its last day at the upper calendar boundary', () => {
  const { call } = notebook({ tasks: [task({ date: '9999-12-31' })] });
  const result = data(call('get_range', { from: '9999-12-31', to: '9999-12-31' }));
  assert.equal((result.days as Array<{ date: string }>)[0]?.date, '9999-12-31');
});

test('get_changes starts here, remembers the cursor and attributes edits and deletions', async () => {
  const { call, edit, close } = await changeNotebook();
  edit('tasks', 'old', task({ id: 'old' }));
  const first = data(call('get_changes'));
  assert.deepEqual(
    { ...first, note: undefined },
    { cursor: 1, more: false, changes: [], note: undefined },
  );
  assert.match(String(first.note), /get_day.*get_week.*get_range/);
  edit('tasks', 'theirs', task({ id: 'theirs' }));
  data(call('add_task', { title: 'My own write' }));
  edit('tasks', 'other', task({ id: 'other' }), 'other');
  edit('tasks', 'gone', null);
  edit('decorations', 'sticker', {});
  edit('tasks', 'broken', { title: 123 });
  edit('tasks', 'unknown', task({ id: 'unknown' }), 'revoked');
  const page = data(call('get_changes')) as unknown as ChangePage;
  assert.equal(page.cursor, 8);
  assert.equal(page.more, false);
  assert.deepEqual(
    page.changes.map(({ id, by, deleted }) => ({ id, by, deleted })),
    [
      { id: 'theirs', by: 'propriétaire', deleted: false },
      { id: 'other', by: 'ChatGPT', deleted: false },
      { id: 'gone', by: 'propriétaire', deleted: true },
      { id: 'unknown', by: 'un assistant', deleted: false },
    ],
  );
  assert.deepEqual(page.changes[0]?.row, task({ id: 'theirs' }));
  assert.equal(page.changes[2]?.row, null);
  assert.deepEqual(data(call('get_changes')), { cursor: 8, more: false, changes: [] });
  assert.equal((data(call('get_changes', { since: 1 })).changes as unknown[]).length, 4);
  close();
});

test('get_changes pages at 200 and advances past excluded writes', async () => {
  const { call, edit, close } = await changeNotebook();
  for (let i = 0; i < 201; i++) edit('tasks', String(i), task({ id: String(i) }));
  const page = data(call('get_changes', { since: 0 })) as unknown as ChangePage;
  assert.equal(page.changes.length, 200);
  assert.equal(page.cursor, 200);
  assert.equal(page.more, true);
  assert.equal((data(call('get_changes')).changes as unknown[]).length, 1);
  data(call('add_task', { title: 'Mine' }));
  edit('decorations', 'last', {});
  assert.deepEqual(data(call('get_changes')), { cursor: 203, more: false, changes: [] });
  for (const since of [-1, 0.5, '1'])
    assert.match(refused(call('get_changes', { since })), /Arguments invalides/);
  close();
});

test('get_changes scans excluded pages, finishes exactly 200, and resets a forgotten connection', async () => {
  const { call, edit, forget, close } = await changeNotebook();
  assert.equal(data(call('get_changes')).cursor, 0);
  for (let i = 0; i < 250; i++) edit('decorations', String(i), {});
  for (let i = 0; i < 200; i++) edit('tasks', String(i), task({ id: String(i) }));
  const page = data(call('get_changes')) as unknown as ChangePage;
  assert.equal(page.cursor, 450);
  assert.equal(page.more, false);
  assert.equal(page.changes.length, 200);
  forget('caller');
  const fresh = data(call('get_changes'));
  assert.equal(fresh.cursor, 450);
  assert.deepEqual(fresh.changes, []);
  assert.ok(fresh.note);
  edit('tasks', 'other', task({ id: 'other' }), 'other');
  forget('other');
  assert.equal((data(call('get_changes')) as unknown as ChangePage).changes[0]?.by, 'un assistant');
  close();
});

async function changeNotebook() {
  const hooks = registerHooks({
    resolve(specifier, context, next) {
      if (specifier === 'cloudflare:workers')
        return {
          url: 'data:text/javascript,export class DurableObject { constructor(ctx, env) { this.ctx = ctx; this.env = env; } }',
          shortCircuit: true,
        };
      return next(specifier, context);
    },
    load(url, context, next) {
      if (url.endsWith('/worker/notebook.ts'))
        return {
          format: 'module',
          source: stripTypeScriptTypes(readFileSync(new URL(url), 'utf8'), { mode: 'transform' }),
          shortCircuit: true,
        };
      if (url.endsWith('.sql'))
        return {
          format: 'module',
          source: `export default ${JSON.stringify(readFileSync(new URL(url), 'utf8'))}`,
          shortCircuit: true,
        };
      if (url.endsWith('/meta/_journal.json'))
        return {
          format: 'module',
          source: `export default ${readFileSync(new URL(url), 'utf8')}`,
          shortCircuit: true,
        };
      return next(url, context);
    },
  });
  const { Notebook } = await import('./notebook.ts');
  hooks.deregister();
  const db = new DatabaseSync(':memory:');
  let alarm: number | null = null;
  const pending: Promise<unknown>[] = [];
  const storage = {
    async setAlarm(at: number) {
      alarm = at;
    },
    async deleteAlarm() {
      alarm = null;
    },
    sql: {
      exec(query: string, ...params: (string | number | null)[]) {
        const stmt = db.prepare(query);
        const values = stmt.all(...params);
        const arrays = values.map((value) => Object.values(value));
        return { toArray: () => values, raw: () => ({ toArray: () => arrays }) };
      },
    },
    transactionSync<T>(run: () => T): T {
      return run();
    },
  };
  let ready: Promise<unknown> | undefined;
  const ctx = {
    storage,
    waitUntil(work: Promise<unknown>) {
      pending.push(work);
    },
    blockConcurrencyWhile(run: () => Promise<unknown>) {
      ready = run();
    },
    getWebSockets: () => [],
  };
  const vapid = createECDH('prime256v1');
  vapid.generateKeys();
  const book = new Notebook(
    ctx as unknown as DurableObjectState,
    {
      VAPID_PUBLIC_KEY: vapid.getPublicKey().toString('base64url'),
      VAPID_PRIVATE_KEY: vapid.getPrivateKey().toString('base64url'),
    } as Env,
  );
  await ready;
  const agent = { id: 'caller', name: 'Claude' };
  book.callTool('get_day', {}, { id: 'other', name: 'ChatGPT' });
  let seq = 0;
  return {
    call: (name: string, args?: unknown, caller = agent) => book.callTool(name, args, caller),
    book,
    db,
    alarm: () => alarm,
    settle: () => Promise.all(pending),
    edit(c: string, k: string, v: unknown, by: string | null = null) {
      seq =
        Math.max(seq, Number(db.prepare('select coalesce(max(s), 0) as s from rows').get()?.s)) + 1;
      db.prepare(
        'insert into rows (c,k,v,u,s,by) values (?,?,?,?,?,?) on conflict(c,k) do update set v=excluded.v,u=excluded.u,s=excluded.s,by=excluded.by',
      ).run(c, k, v === null ? null : JSON.stringify(v), seq, seq, by);
    },
    forget: (id: string) => book.forgetAgent(id),
    close: () => db.close(),
  };
}

test('notifications explain each refusal and accept today when only a time is given', () => {
  const now = Date.parse('2026-11-14T11:00:00Z');
  const { call } = notebook({}, '2026-11-14', now);
  assert.match(
    refused(notebook({}, '2026-11-14', now, false).call('notify_user', { message: 'Bonjour' })),
    /Réglages → Rappels/,
  );
  for (const message of ['', ' '.repeat(5), 'x'.repeat(161)])
    assert.match(refused(call('notify_user', { message })), /Arguments invalides/);
  assert.match(refused(call('notify_user', { message: 'A', date: '2026-11-15' })), /heure/);
  assert.match(refused(call('notify_user', { message: 'A', time: '11:58' })), /passée/);
  assert.match(
    refused(call('notify_user', { message: 'A', date: '2026-11-29', time: '12:00' })),
    /14 prochains/,
  );
  for (const time of ['22:00', '06:59'])
    assert.match(refused(call('notify_user', { message: 'A', date: '2026-11-15', time })), /07:00/);
  const first = data(call('notify_user', { message: ' A ', time: '13:00' }));
  assert.equal(first.date, '2026-11-14');
  assert.equal(first.message, 'A');
  assert.deepEqual(data(call('notify_user', { message: 'A', time: '13:00' })), first);
  data(call('notify_user', { message: 'B', time: '14:00' }));
  data(call('notify_user', { message: 'C', time: '15:00' }));
  assert.match(refused(call('notify_user', { message: 'D', time: '16:00' })), /3 messages/);
  data(call('notify_user', { message: 'D', date: '2026-11-15', time: '07:00' }));
  data(call('cancel_notification', { id: first.id }));
  assert.match(refused(call('cancel_notification', { id: first.id })), /n’existe pas/);
});

test('the next alarm sends a message due now once with the agent name, and forget cancels pending messages', async (t) => {
  const now = Date.parse('2026-11-14T11:00:00Z');
  t.mock.method(Date, 'now', () => now);
  const h = await changeNotebook();
  t.after(h.close);
  const receiver = createECDH('prime256v1');
  receiver.generateKeys();
  const auth = Buffer.alloc(16, 7);
  const received: unknown[] = [];
  t.mock.method(globalThis, 'fetch', async (_url: unknown, init: RequestInit) => {
    const encrypted = Buffer.from(await new Response(init.body).arrayBuffer());
    const salt = encrypted.subarray(0, 16);
    const key = encrypted.subarray(21, 21 + encrypted[20]!);
    const secret = receiver.computeSecret(key);
    const ikm = hkdfSync(
      'sha256',
      secret,
      auth,
      Buffer.concat([Buffer.from('WebPush: info\0'), receiver.getPublicKey(), key]),
      32,
    );
    const cek = hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16);
    const nonce = hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0'), 12);
    const cipher = createDecipheriv('aes-128-gcm', cek, nonce);
    cipher.setAuthTag(encrypted.subarray(-16));
    const plain = Buffer.concat([
      cipher.update(encrypted.subarray(21 + encrypted[20]!, -16)),
      cipher.final(),
    ]);
    received.push(JSON.parse(plain.subarray(0, plain.lastIndexOf(2)).toString()));
    return new Response(null, { status: 201 });
  });
  await h.book.addDevice(
    {
      endpoint: 'https://push.example.test/send',
      p256dh: receiver.getPublicKey().toString('base64url'),
      auth: auth.toString('base64url'),
    },
    'Europe/Paris',
  );
  received.length = 0;
  const message = data(h.call('notify_user', { message: 'Tu peux souffler.' }));
  const retry = t.mock.method(Date, 'now', () => now + 30_000);
  assert.deepEqual(
    data(h.call('notify_user', { message: 'Tu peux souffler.' })),
    message,
    'a retry a few seconds apart sends nothing more',
  );
  retry.mock.restore();
  await h.settle();
  assert.equal(h.alarm(), now + 1);
  t.mock.method(Date, 'now', () => now + 1);
  await h.book.alarm();
  assert.deepEqual(received, [{ title: 'Claude', body: 'Tu peux souffler.', url: '/' }]);
  await h.book.alarm();
  assert.equal(received.length, 1);
  assert.match(refused(h.call('cancel_notification', { id: message.id })), /déjà été envoyé/);
  const future = data(
    h.call('notify_user', { message: 'Demain', date: '2026-11-15', time: '07:00' }),
  );
  assert.match(
    refused(h.call('cancel_notification', { id: future.id }, { id: 'other', name: 'ChatGPT' })),
    /autre connexion/,
  );
  assert.match(refused(h.call('cancel_notification', { id: 'unknown' })), /n’existe pas/);
  data(h.call('cancel_notification', { id: future.id }));
  h.call('notify_user', { message: 'À oublier', date: '2026-11-15', time: '07:00' });
  h.forget('caller');
  await h.settle();
  assert.equal(h.alarm(), null);
  t.mock.method(Date, 'now', () => Date.parse('2026-11-15T06:00:00Z'));
  await h.book.alarm();
  assert.equal(received.length, 1);
});

test('the cap follows their local day across UTC midnight and a refused batch leaves no messages', async (t) => {
  const now = Date.parse('2026-11-14T21:00:00Z');
  t.mock.method(Date, 'now', () => now);
  const h = await changeNotebook();
  t.after(h.close);
  h.book.noteTimeZone('America/La_Paz');
  h.db
    .prepare('insert into devices values (?, ?, ?)')
    .run('https://push.example.test', 'key', 'auth');
  for (const time of ['18:00', '19:00', '20:00'])
    data(h.call('notify_user', { message: time, time }));
  assert.match(
    refused(h.call('notify_user', { message: 'Quatrième', time: '21:00' })),
    /3 messages/,
  );
  data(h.call('notify_user', { message: 'Demain', date: '2026-11-15', time: '07:00' }));
  data(
    h.call(
      'notify_user',
      { message: 'Autre connexion', time: '21:00' },
      { id: 'other', name: 'ChatGPT' },
    ),
  );
  const count = h.db.prepare('select count(*) as n from messages').get()?.n;
  assert.match(
    refused(
      h.call('batch_operations', {
        operations: [
          {
            tool: 'notify_user',
            arguments: { message: 'À annuler', date: '2026-11-15', time: '08:00' },
          },
          { tool: 'cancel_notification', arguments: { id: 'unknown' } },
        ],
      }),
    ),
    /Rien n’a été fait/,
  );
  assert.equal(h.db.prepare('select count(*) as n from messages').get()?.n, count);
  t.mock.method(Date, 'now', () => now + 3 * 86400_000);
  await h.book.alarm();
  assert.equal(h.db.prepare('select count(*) as n from messages').get()?.n, 0);
});

test('a late alarm never brings an assistant message into their quiet hours, but block reminders still go', async (t) => {
  let now = Date.parse('2026-11-14T20:00:00Z');
  t.mock.method(Date, 'now', () => now);
  const h = await changeNotebook();
  t.after(h.close);
  const receiver = createECDH('prime256v1');
  receiver.generateKeys();
  let pushes = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    pushes++;
    return new Response(null, { status: 201 });
  });
  await h.book.addDevice(
    {
      endpoint: 'https://push.example.test/send',
      p256dh: receiver.getPublicKey().toString('base64url'),
      auth: Buffer.alloc(16, 7).toString('base64url'),
    },
    'Europe/Paris',
  );
  data(h.call('notify_user', { message: 'Bonne soirée', time: '21:59' }));
  data(
    h.call('add_block', {
      date: '2026-11-14',
      start: '22:00',
      end: '23:00',
      title: 'Relire',
      remind: true,
    }),
  );
  await h.settle();
  pushes = 0;
  now = Date.parse('2026-11-14T21:01:00Z');
  await h.book.alarm();
  assert.equal(pushes, 1, 'only the block reminder, at 22:01 Paris');
});
