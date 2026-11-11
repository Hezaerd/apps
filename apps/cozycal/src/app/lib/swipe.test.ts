import assert from 'node:assert/strict';
import { test } from 'node:test';

import { axisOf, turnBetween, turnOf, velocityOf } from './swipe.ts';

const PHONE = 390;

/** A drag that moves at a steady speed for its last 100 ms, in pixels per second. */
function dragEndingAt(offset: number, speed: number) {
  const samples = Array.from({ length: 7 }, (_, index) => ({
    x: offset - (speed * (6 - index) * 16) / 1000,
    t: 1000 + index * 16,
  }));
  return { offset, velocity: velocityOf(samples) };
}

test('a short fast flick turns the page', () => {
  const left = dragEndingAt(-40, -1200);
  assert.equal(turnOf(left.offset, left.velocity, PHONE), 'next');
  const right = dragEndingAt(40, 1200);
  assert.equal(turnOf(right.offset, right.velocity, PHONE), 'prev');
});

test('a slow drag short of halfway puts the page back', () => {
  const slow = dragEndingAt(-100, -150);
  assert.equal(turnOf(slow.offset, slow.velocity, PHONE), 'stay');
});

test('a slow drag past halfway turns the page', () => {
  const far = dragEndingAt(-230, -50);
  assert.equal(turnOf(far.offset, far.velocity, PHONE), 'next');
});

test('a finger that stops before lifting does not fling the page', () => {
  const samples = [
    { x: -40, t: 1000 },
    { x: -120, t: 1050 },
    { x: -120, t: 1400 },
  ];
  assert.equal(velocityOf(samples), 0);
  assert.equal(turnOf(-120, velocityOf(samples), PHONE), 'stay');
});

test('a flick against the drag puts the page back instead of turning the other way', () => {
  const back = dragEndingAt(150, -1500);
  assert.equal(turnOf(back.offset, back.velocity, PHONE), 'stay');
  const pastHalfway = dragEndingAt(-250, 800);
  assert.equal(turnOf(pastHalfway.offset, pastHalfway.velocity, PHONE), 'stay');
});

test('a wide tablet page needs a longer or faster swipe than a phone', () => {
  const swipe = dragEndingAt(-100, -500);
  assert.equal(turnOf(swipe.offset, swipe.velocity, PHONE), 'next');
  assert.equal(turnOf(swipe.offset, swipe.velocity, 1100), 'stay');
});

test('small movements stay a tap, then the dominant axis wins', () => {
  assert.equal(axisOf(6, 5), null);
  assert.equal(axisOf(12, 4), 'x');
  assert.equal(axisOf(-4, 12), 'y');
  assert.equal(axisOf(8, -8), 'y');
});

test('arrows slide the page the same way as a swipe, and switching view does not', () => {
  assert.equal(turnBetween('day:2026-11-10', 'day:2026-11-11'), 'next');
  assert.equal(turnBetween('day:2026-12-01', 'day:2026-11-30'), 'prev');
  assert.equal(turnBetween('week:2026-W53', 'week:2027-W01'), 'next');
  assert.equal(turnBetween('month:2026-12', 'month:2027-01'), 'next');
  assert.equal(turnBetween('day:2026-11-10', 'week:2026-W46'), null);
  assert.equal(turnBetween('day:2026-11-10', 'day:2026-11-10'), null);
});
