import assert from 'node:assert/strict';
import { test } from 'node:test';

import { buildCalendar } from './calendar.ts';
import { blockReminder, dueReminders, nextReminderAt, zonedTime } from './reminders.ts';
import type { PlannedBlock, Reminder } from './reminders.ts';

const at = (minutes: number): Reminder => ({
  at: minutes * 60_000,
  title: '',
  body: '',
  url: '',
});

const block: PlannedBlock = {
  id: 'b1',
  date: '2026-11-10',
  start: 13 * 60 + 30,
  end: 15 * 60,
  title: 'Chapitre 4',
  subjectId: 's1',
  remind: true,
};

test('a wall-clock time is placed in the user’s time zone, in winter and in summer', () => {
  assert.equal(
    zonedTime('2026-11-10', 13 * 60 + 30, 'Europe/Paris'),
    Date.UTC(2026, 10, 10, 12, 30),
  );
  assert.equal(zonedTime('2026-07-10', 9 * 60, 'Europe/Paris'), Date.UTC(2026, 6, 10, 7, 0));
  assert.equal(zonedTime('2026-11-10', 9 * 60, 'America/Montreal'), Date.UTC(2026, 10, 10, 14, 0));
});

test('the day the clocks change keeps the planned hour', () => {
  // Clocks go forward in Paris on 29 March 2026: 10 h is then UTC+2.
  assert.equal(zonedTime('2026-03-29', 10 * 60, 'Europe/Paris'), Date.UTC(2026, 2, 29, 8, 0));
});

test('a block reminder goes out five minutes before and names the hour', () => {
  const reminder = blockReminder(block, 'Biologie', 'Europe/Paris');
  assert.equal(reminder?.at, Date.UTC(2026, 10, 10, 12, 25));
  assert.equal(reminder?.body, 'Chapitre 4 commence à 13 h 30.');
  assert.equal(reminder?.url, '/day/2026-11-10');
});

test('a block without a reminder sends nothing, and an untitled one uses its subject', () => {
  assert.equal(blockReminder({ ...block, remind: false }, 'Biologie', 'Europe/Paris'), null);
  const untitled = blockReminder({ ...block, title: '' }, 'Biologie', 'Europe/Paris');
  assert.equal(untitled?.body, 'Biologie commence à 13 h 30.');
});

test('a block reminder says which room to go to', () => {
  const reminder = blockReminder({ ...block, room: 'B204' }, 'Biologie', 'Europe/Paris');
  assert.equal(reminder?.body, 'Chapitre 4 commence à 13 h 30. Salle : B204');
});

test('only reminders that came due since the last send go out, and never very late ones', () => {
  const all = [at(10), at(50), at(58), at(61)];
  const now = 60 * 60_000;
  assert.deepEqual(dueReminders(all, 55 * 60_000, now), [at(58)]);
  // After a long silence, a reminder more than a quarter of an hour late is dropped.
  assert.deepEqual(dueReminders(all, 0, now), [at(50), at(58)]);
  assert.equal(nextReminderAt(all, now, now), 61 * 60_000);
  assert.equal(nextReminderAt([at(10)], now, now), null);
});

test('the calendar lists blocks with the subject, at the planned hour', () => {
  const text = buildCalendar([block], new Map([['s1', 'Biologie']]), Date.UTC(2026, 10, 1));
  assert.ok(text.startsWith('BEGIN:VCALENDAR\r\n'));
  assert.ok(text.endsWith('END:VCALENDAR\r\n'));
  assert.ok(text.includes('UID:b1@cozycal\r\n'));
  assert.ok(text.includes('DTSTART:20261110T133000\r\n'));
  assert.ok(text.includes('DTEND:20261110T150000\r\n'));
  assert.ok(text.includes('SUMMARY:Biologie · Chapitre 4\r\n'));
  assert.ok(text.includes('DTSTAMP:20261101T000000Z\r\n'));
  assert.ok(!text.includes('LOCATION'));
});

test('the calendar puts the room in the event location', () => {
  const text = buildCalendar([{ ...block, room: 'Amphi A, bât. 2' }], new Map(), 0);
  // Not String.raw: Bun 1.4.5 turns non-ASCII in a raw template into a \u escape.
  assert.ok(text.includes('LOCATION:Amphi A\\, bât. 2\r\n'));
});

test('calendar text is escaped and long lines are folded', () => {
  const long = { ...block, title: `Lire; revoir, ${'très '.repeat(20)}long` };
  const text = buildCalendar([long], new Map(), 0);
  assert.ok(text.includes(String.raw`SUMMARY:Lire\; revoir\, `));
  const encoder = new TextEncoder();
  for (const line of text.split('\r\n')) assert.ok(encoder.encode(line).length <= 75);
});
