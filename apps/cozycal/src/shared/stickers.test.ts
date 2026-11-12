import assert from 'node:assert/strict';
import { test } from 'node:test';

import { STARTERS, acceptDrawing, bodyProblem, stickerSvg } from './stickers.ts';

const circle = '<circle cx="50" cy="50" r="30" fill="#fde28a"/>';

test('every starter sticker is a drawing a new sticker could be', () => {
  for (const starter of STARTERS) {
    assert.equal(bodyProblem(starter.body), null, starter.name);
  }
});

test('a body made of shapes in palette colours is accepted', () => {
  assert.equal(bodyProblem(circle), null);
  assert.equal(
    bodyProblem(`<g fill="none" stroke-width="5" transform="rotate(45 50 50)">${circle}</g>`),
    null,
  );
  assert.equal(bodyProblem('<path d="M10 10l5 5q4 4 8 0Z" fill="#FFF" stroke="none"/>'), null);
});

test('anything that is not a plain shape is refused', () => {
  const refused = [
    '<script>alert(1)</script>',
    `${circle}<text x="10" y="10">hi</text>`,
    '<image href="https://example.com/a.png"/>',
    '<circle cx="50" cy="50" r="30" onclick="alert(1)"/>',
    '<circle cx="50" cy="50" r="30" style="fill:red"/>',
    '<circle cx="50" cy="50" r="30" fill="url(#a)"/>',
    '<circle cx="50" cy="50" r="30" fill="red"/>',
    '<circle cx="50" cy="50" r="30" fill="#123456"/>',
    '<path d="M0 0" fill="none"></path>',
    `<g>${circle}`,
    `${circle}</g>`,
    `${circle} hello`,
    `<!-- note -->${circle}`,
    '<g fill="none"></g>',
    '',
  ];
  for (const body of refused) {
    assert.notEqual(bodyProblem(body), null, body);
  }
});

test('a body with too many shapes or too much text is refused', () => {
  assert.equal(bodyProblem(circle.repeat(41)), 'too many shapes');
  assert.equal(bodyProblem(`<path d="M${'1 '.repeat(4000)}" fill="none"/>`), 'too long');
});

test('accepting a drawing tidies its label and face', () => {
  assert.deepEqual(
    acceptDrawing({ label: '  Théière  ', body: circle, face: { cx: 49.6, cy: 52.2 } }),
    {
      label: 'Théière',
      body: circle,
      face: { cx: 50, cy: 52 },
    },
  );
  assert.equal(acceptDrawing({ label: '', body: circle, face: null })?.label, 'Autocollant');
  assert.equal(acceptDrawing({ label: 'x', body: circle, face: { cx: 500, cy: 50 } })?.face, null);
  assert.equal(acceptDrawing({ label: 'x', body: '<script/>', face: null }), null);
});

test('the face is drawn by the frame, after the body', () => {
  const plain = stickerSvg({ body: circle, face: null });
  const smiling = stickerSvg({ body: circle, face: { cx: 50, cy: 50 } });
  assert.ok(plain.endsWith(`${circle}</svg>`));
  assert.ok(smiling.includes(`${circle}<circle cx="41" cy="50" r="2.6"`));
  assert.ok(stickerSvg({ body: circle, face: null }, 900).includes(' width="900" height="900"'));
});
