import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  addDays,
  addMonths,
  formatWeekRange,
  isIsoDate,
  isoWeek,
  monthGrid,
  weekId,
  weekMonday,
} from './dates.ts';
import { assignLanes } from './lanes.ts';
import { DAY_END, DAY_START, formatDuration, formatTime, moveRange, resizeRange } from './time.ts';

test('blocks that do not overlap each take the full width', () => {
  const lanes = assignLanes([
    { id: 'a', start: 540, end: 600 },
    { id: 'b', start: 600, end: 660 },
  ]);
  assert.deepEqual(lanes.get('a'), { lane: 0, lanes: 1 });
  assert.deepEqual(lanes.get('b'), { lane: 0, lanes: 1 });
});

test('overlapping blocks sit side by side and share the width', () => {
  const lanes = assignLanes([
    { id: 'a', start: 540, end: 660 },
    { id: 'b', start: 600, end: 720 },
    { id: 'c', start: 660, end: 700 },
  ]);
  assert.deepEqual(lanes.get('a'), { lane: 0, lanes: 2 });
  assert.deepEqual(lanes.get('b'), { lane: 1, lanes: 2 });
  assert.deepEqual(lanes.get('c'), { lane: 0, lanes: 2 });
});

test('moving a block snaps to a quarter hour and keeps its length', () => {
  assert.deepEqual(moveRange(540, 630, 22), { start: 555, end: 645 });
});

test('a block cannot be moved outside the visible day', () => {
  assert.deepEqual(moveRange(540, 630, -600), { start: DAY_START, end: DAY_START + 90 });
  assert.deepEqual(moveRange(540, 630, 2000), { start: DAY_END - 90, end: DAY_END });
});

test('a block cannot be resized below a quarter hour or past the end of the day', () => {
  assert.deepEqual(resizeRange(540, 600, -500), { start: 540, end: 555 });
  assert.deepEqual(resizeRange(540, 600, 5000), { start: 540, end: DAY_END });
});

test('times and durations read the French way', () => {
  assert.equal(formatTime(540), '9 h');
  assert.equal(formatTime(570), '9 h 30');
  assert.equal(formatTime(545), '9 h 05');
  assert.equal(formatDuration(45), '45 min');
  assert.equal(formatDuration(90), '1 h 30');
});

test('days roll over months and years', () => {
  assert.equal(addDays('2026-12-31', 1), '2027-01-01');
  assert.equal(addDays('2027-03-01', -1), '2027-02-28');
});

test('impossible dates are rejected', () => {
  assert.equal(isIsoDate('2026-11-10'), true);
  assert.equal(isIsoDate('2026-13-01'), false);
  assert.equal(isIsoDate('2026-02-30'), false);
  assert.equal(isIsoDate('today'), false);
});

test('week numbers follow the ISO calendar used in France', () => {
  assert.equal(isoWeek('2026-11-10'), 46);
  assert.equal(isoWeek('2027-01-01'), 53);
  assert.equal(isoWeek('2027-01-04'), 1);
});

test('a week id uses the ISO week-year around New Year', () => {
  assert.equal(weekId('2026-11-10'), '2026-W46');
  assert.equal(weekId('2027-01-01'), '2026-W53');
  assert.equal(weekId('2024-12-30'), '2025-W01');
});

test('a week id leads back to its Monday, and unreal weeks are rejected', () => {
  assert.equal(weekMonday('2026-W46'), '2026-11-09');
  assert.equal(weekMonday('2026-W53'), '2026-12-28');
  assert.equal(weekMonday('2025-W53'), null);
  assert.equal(weekMonday('semaine'), null);
});

test('a month page shows whole weeks from Monday', () => {
  const november = monthGrid('2026-11');
  assert.equal(november[0], '2026-10-26');
  assert.equal(november.at(-1), '2026-12-06');
  assert.equal(november.length, 42);

  const february = monthGrid('2027-02');
  assert.equal(february[0], '2027-02-01');
  assert.equal(february.length, 28);
});

test('months roll over years', () => {
  assert.equal(addMonths('2026-12', 1), '2027-01');
  assert.equal(addMonths('2027-01', -1), '2026-12');
});

test('a week range names the month once unless it spans two', () => {
  assert.equal(formatWeekRange('2026-11-09'), 'du 9 au 15 novembre');
  assert.equal(formatWeekRange('2026-11-30'), 'du 30 novembre au 6 décembre');
});
