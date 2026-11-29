import assert from 'node:assert/strict';
import { test } from 'node:test';

import { handleDragged, moved, pagePointAt, pinched } from './geometry.ts';

const sticker = { x: 400, y: 500, width: 100, height: 80, rotation: 0 };

test('dragging moves a decoration by the same distance as the finger', () => {
  const next = moved(sticker, { x: 10, y: 10 }, { x: 60, y: -20 });
  assert.deepEqual([next.x, next.y], [450, 470]);
});

test('the centre of a decoration cannot leave the page', () => {
  const next = moved(sticker, { x: 0, y: 0 }, { x: 5000, y: -5000 });
  assert.deepEqual([next.x, next.y], [820, 0]);
});

test('the handle resizes a sticker in proportion and turns it', () => {
  const next = handleDragged(sticker, { x: 400, y: 600 }, 'sticker');
  assert.equal(next.width, 200);
  assert.equal(next.height, 160);
  assert.equal(next.rotation, 90);
});

test('the handle changes the length of a washi tape, not its thickness', () => {
  const tape = { ...sticker, width: 200, height: 34 };
  const next = handleDragged(tape, { x: 550, y: 500 }, 'washi');
  assert.equal(next.width, 300);
  assert.equal(next.height, 34);
});

test('a decoration never gets too small to grab again', () => {
  const next = handleDragged(sticker, { x: 401, y: 500 }, 'sticker');
  assert.equal(next.width, 28);
});

test('spreading two fingers doubles the size, turning them rotates', () => {
  const next = pinched(
    sticker,
    [
      { x: 350, y: 500 },
      { x: 450, y: 500 },
    ],
    [
      { x: 400, y: 400 },
      { x: 400, y: 600 },
    ],
    'sticker',
  );
  assert.equal(next.width, 200);
  assert.equal(next.rotation, 90);
  assert.deepEqual([next.x, next.y], [400, 500]);
});

// The page drawn at half size, 100px from the left and 50px from the top of the screen.
const halfPage = { left: 100, top: 50, width: 410, height: 590 };

test('a point on the screen lands at the same spot on the page, whatever its scale', () => {
  assert.deepEqual(pagePointAt(halfPage, { x: 100, y: 50 }), { x: 0, y: 0 });
  assert.deepEqual(pagePointAt(halfPage, { x: 305, y: 345 }), { x: 410, y: 590 });
  assert.deepEqual(pagePointAt(halfPage, { x: 510, y: 640 }), { x: 820, y: 1180 });
});

test('a point beside the page lands nowhere', () => {
  assert.equal(pagePointAt(halfPage, { x: 99, y: 300 }), null);
  assert.equal(pagePointAt(halfPage, { x: 511, y: 300 }), null);
  assert.equal(pagePointAt(halfPage, { x: 300, y: 49 }), null);
  assert.equal(pagePointAt(halfPage, { x: 300, y: 641 }), null);
});
