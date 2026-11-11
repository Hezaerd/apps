import assert from 'node:assert/strict';
import { test } from 'node:test';

import { eraserTouches, extendStroke, strokePath } from './ink.ts';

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

test('the eraser removes a stroke it touches and leaves a distant one', () => {
  const stroke = [100, 100, 200, 100];
  assert.equal(eraserTouches(stroke, 4, { x: 205, y: 108 }), true);
  assert.equal(eraserTouches(stroke, 4, { x: 150, y: 140 }), false);
});
