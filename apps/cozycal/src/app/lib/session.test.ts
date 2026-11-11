import assert from 'node:assert/strict';
import { test } from 'node:test';

import { formatClock, pickNow, progress, remainingMs, studiedMs } from './session.ts';
import type { SessionClock } from './session.ts';

const MIN = 60_000;
const running: SessionClock = {
  startedAt: 0,
  endedAt: null,
  pausedAt: null,
  pausedMs: 0,
  targetEnd: 60 * MIN,
};

test('a running session counts the time since it started', () => {
  assert.equal(studiedMs(running, 25 * MIN), 25 * MIN);
});

test('time spent paused is not counted as study time', () => {
  const paused = { ...running, pausedAt: 20 * MIN };
  assert.equal(studiedMs(paused, 50 * MIN), 20 * MIN);

  const resumed = { ...running, pausedMs: 10 * MIN };
  assert.equal(studiedMs(resumed, 50 * MIN), 40 * MIN);
});

test('a finished session keeps its total however late it is read', () => {
  const finished = { ...running, endedAt: 45 * MIN, pausedMs: 5 * MIN };
  assert.equal(studiedMs(finished, 500 * MIN), 40 * MIN);
});

test('the countdown follows the planned end and a pause does not move it', () => {
  assert.equal(remainingMs(running, 45 * MIN), 15 * MIN);
  assert.equal(remainingMs({ ...running, pausedAt: 20 * MIN }, 45 * MIN), 15 * MIN);
  assert.equal(remainingMs(running, 70 * MIN), -10 * MIN);
});

test('a free session has no countdown and no progress', () => {
  const free = { ...running, targetEnd: null };
  assert.equal(remainingMs(free, 10 * MIN), null);
  assert.equal(progress(free, 10 * MIN), null);
});

test('progress runs from 0 to 1 across the planned slot', () => {
  assert.equal(progress(running, 0), 0);
  assert.equal(progress(running, 30 * MIN), 0.5);
  assert.equal(progress(running, 90 * MIN), 1);
});

test('the clock reads as minutes and seconds, with hours when needed', () => {
  assert.equal(formatClock(22 * MIN + 48_000), '22:48');
  assert.equal(formatClock(65 * MIN + 9000), '1:05:09');
  assert.equal(formatClock(-(2 * MIN + 10_000)), '2:10');
});

test('the block in progress wins over the next one', () => {
  const blocks = [
    { id: 'later', start: 900, end: 960 },
    { id: 'now', start: 540, end: 600 },
  ];
  assert.deepEqual(pickNow(blocks, 570), { kind: 'current', block: blocks[1] });
  assert.deepEqual(pickNow(blocks, 700), { kind: 'next', block: blocks[0] });
  assert.equal(pickNow(blocks, 1000), null);
});
