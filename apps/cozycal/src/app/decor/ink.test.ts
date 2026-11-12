import assert from 'node:assert/strict';
import { test } from 'node:test';

import { eraserSweep, eraseStroke, extendStroke, strokePath } from './ink.ts';

test('a stroke keeps points that are far enough apart, rounded to a tenth', () => {
  let points = extendStroke([], { x: 10.04, y: 20.06 });
  points = extendStroke(points, { x: 10.5, y: 20.3 });
  points = extendStroke(points, { x: 14, y: 20 });
  assert.deepEqual(points, [10, 20.1, 14, 20]);
});

test('a tap draws a dot', () => {
  assert.equal(strokePath([10, 20]), 'M10 20l0 0');
  assert.equal(strokePath([]), '');
});

test('a stroke starts at its first point and ends at its last', () => {
  const path = strokePath([0, 0, 10, 0, 20, 10, 30, 10]);
  assert.ok(path.startsWith('M0 0'));
  assert.ok(path.endsWith('L30 10'));
  assert.ok(path.includes('Q10 0 15 5'));
});

test('erasing the middle of a two-point stroke leaves two pieces outside the reach', () => {
  const pieces = eraseStroke([0, 0, 100, 0], 4, { x: 50, y: 0 }, 12);
  assert.deepEqual(pieces, [
    [0, 0, 36, 0],
    [64, 0, 100, 0],
  ]);
  for (const piece of pieces!) {
    for (let index = 0; index < piece.length; index += 2) {
      assert.ok(Math.hypot(piece[index]! - 50, piece[index + 1]!) >= 12 + 2);
    }
  }
});

test('erasing an end shortens the stroke', () => {
  assert.deepEqual(eraseStroke([0, 0, 100, 0], 4, { x: 0, y: 0 }, 12), [[14, 0, 100, 0]]);
});

test('an eraser that misses leaves the stroke unchanged', () => {
  assert.equal(eraseStroke([0, 0, 100, 0], 4, { x: 50, y: 40 }, 12), null);
});

test('an eraser covering the whole stroke leaves no pieces', () => {
  assert.deepEqual(eraseStroke([0, 0, 10, 0], 4, { x: 5, y: 0 }, 12), []);
});

test('a dot is erased only when it is within reach', () => {
  assert.deepEqual(eraseStroke([10, 20], 4, { x: 10, y: 20 }, 12), []);
  assert.equal(eraseStroke([10, 20], 4, { x: 100, y: 20 }, 12), null);
});

test('clipping a bent stroke preserves connected pieces and allows another cut', () => {
  const pieces = eraseStroke([0, 0, 30, 0, 30, 60, 60, 60], 4, { x: 30, y: 30 }, 12);
  assert.deepEqual(pieces, [
    [0, 0, 30, 0, 30, 16],
    [30, 44, 30, 60, 60, 60],
  ]);
  assert.deepEqual(eraseStroke(pieces![0]!, 4, { x: 0, y: 0 }, 12), [[14, 0, 30, 0, 30, 16]]);
});

test('erasing drops pieces shorter than one page unit', () => {
  assert.deepEqual(eraseStroke([0, 0, 28.5, 0], 4, { x: 14.5, y: 0 }, 12), []);
});

test('a tangent eraser leaves a stroke unchanged', () => {
  assert.equal(eraseStroke([0, 0, 100, 0], 4, { x: 50, y: 14 }, 12), null);
});

test('the eraser sweep excludes the start, includes the end, and leaves no gaps', () => {
  const from = { x: 3, y: 7 };
  const to = { x: 103, y: 38 };
  const centres = eraserSweep(from, to, 12);
  assert.deepEqual(centres.at(-1), to);
  let previous = from;
  for (const centre of centres) {
    const distance = Math.hypot(centre.x - previous.x, centre.y - previous.y);
    assert.ok(distance > 0 && distance <= 12 / 2 + 1e-10);
    previous = centre;
  }
  assert.deepEqual(eraserSweep(from, from, 12), []);
});

test('a larger eraser radius leaves a wider gap', () => {
  const small = eraseStroke([0, 0, 100, 0], 4, { x: 50, y: 0 }, 6);
  const large = eraseStroke([0, 0, 100, 0], 4, { x: 50, y: 0 }, 24);
  assert.deepEqual(small, [
    [0, 0, 42, 0],
    [58, 0, 100, 0],
  ]);
  assert.deepEqual(large, [
    [0, 0, 24, 0],
    [76, 0, 100, 0],
  ]);
});
