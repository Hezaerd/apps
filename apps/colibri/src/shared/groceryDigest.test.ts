import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  BODY_BUDGET,
  classifyGroceryEdit,
  groceryDigestDue,
  groceryDigestPush,
} from './groceryDigest.ts';
import type { GroceryChange } from './groceryDigest.ts';
import { memberIdSchema } from './records.ts';
import type { Grocery } from './records.ts';

const needed: Grocery = {
  id: 'lait',
  name: 'Lait',
  status: 'needed',
  aisle: 'frais',
  by: memberIdSchema.parse('laura'),
};
const stocked = { ...needed, status: 'stocked' } as const;
const cart = { ...needed, status: 'cart' } as const;

for (const [name, before, after, expected] of [
  ['new item', null, needed, 'added'],
  ['back on the list', stocked, needed, 'added'],
  ['deleted from the list', needed, null, 'removed'],
  ['removed from the list', needed, stocked, 'removed'],
  ['quantity added', needed, { ...needed, qty: '2 L' }, 'edited'],
  ['quantity cleared', { ...needed, qty: '2 L' }, needed, 'edited'],
  ['aisle changed', needed, { ...needed, aisle: 'boissons' }, null],
  ['name changed', needed, { ...needed, name: 'Lait entier' }, null],
  ['added then removed', null, null, null],
  ['only stored in the pantry', null, stocked, null],
  ['forgotten from the pantry', stocked, null, null],
  ['moved into cart', needed, cart, null],
  ['returned from cart', cart, needed, null],
  ['put away from cart', cart, stocked, null],
] as const) {
  test(`grocery digest classification: ${name}`, () => {
    assert.equal(classifyGroceryEdit({ before, after }), expected);
  });
}

function adds(...names: string[]): GroceryChange[] {
  return names.map((name) => ({ before: null, after: { ...needed, id: name, name } }));
}

const removed: GroceryChange = {
  before: { ...needed, name: 'Riz' },
  after: { ...stocked, name: 'Riz basmati' },
};
const edited: GroceryChange = {
  before: needed,
  after: { ...needed, name: 'Lait entier', qty: '2 L' },
};
const exact = 'x'.repeat(BODY_BUDGET - 16) + '🍎';
const long = 'Alexandrine'.repeat(4);

for (const [name, authors, changes, body] of [
  ['no changes', ['Laura'], [{ before: needed, after: needed }], null],
  ['one addition', ['Laura'], adds('Œufs'), 'Laura a ajouté Œufs'],
  ['all names', ['Laura'], adds('Œufs', 'Lait', 'Beurre'), 'Laura a ajouté Œufs, Lait et Beurre'],
  [
    'several others',
    ['Laura'],
    adds('Œufs', 'Lait', ...Array.from({ length: 16 }, (_, idx) => `Tisane ${idx}`)),
    'Laura a ajouté Œufs, Lait et 16 autres',
  ],
  ['one other', ['Laura'], adds('Œufs', long), 'Laura a ajouté Œufs et 1 autre'],
  ['one article', ['Laura'], adds(long), 'Laura a ajouté 1 article'],
  ['exactly 40 code points', ['Laura'], adds(exact), `Laura a ajouté ${exact}`],
  ['41 code points', ['Laura'], adds(exact + 'x'), 'Laura a ajouté 1 article'],
  [
    'names before removal and after quantity edit',
    ['Laura'],
    [removed, edited],
    'Laura a retiré Riz, modifié Lait entier',
  ],
  [
    'largest clause loses detail first',
    ['Laura'],
    [removed, ...adds('Œufs', 'Lait', 'Beurre')],
    'Laura a ajouté 3 articles, retiré Riz',
  ],
  [
    'counting a short name would use more room',
    ['Laura'],
    [{ ...removed, before: { ...needed, name: long } }, ...adds('Riz')],
    'Laura a ajouté Riz, retiré 1 article',
  ],
  [
    'all counts exceed the budget',
    ['Laura'],
    [removed, edited, ...adds('Œufs')],
    'Laura a modifié 3 articles',
  ],
  ['long author exceeds the budget', [long], adds('Œufs'), `${long} a ajouté Œufs`],
  [
    'two authors',
    ['Laura', 'Jules'],
    adds('Œufs', 'Lait'),
    'Laura et Jules ont ajouté Œufs et Lait',
  ],
  ['three authors', ['Laura', 'Jules', 'Moi'], adds('Œufs'), 'Laura, Jules et Léo ont ajouté Œufs'],
  [
    'one clause drops item names under a plural subject',
    ['Laura', 'Jules'],
    adds('Œufs', 'Lait', 'Beurre', 'Riz', 'Sel'),
    'Laura et Jules ont ajouté 5 articles',
  ],
  [
    'multiple clauses collapse under a plural subject',
    ['Laura', 'Jules'],
    [removed, edited, ...adds('Œufs')],
    'Laura et Jules ont modifié 3 articles',
  ],
  ['no authors', [], adds('Œufs'), null],
] as const) {
  test(`grocery digest wording: ${name}`, () => {
    assert.deepEqual(
      groceryDigestPush(authors, changes),
      body === null ? null : { title: '🛒 Liste de courses', body, url: '/courses' },
    );
  });
}

const firstAt = Date.parse('2026-11-16T22:00:00Z');
const minute = 60_000;
for (const [name, first, last, trip, now, expected] of [
  ['idle', firstAt, firstAt + 2 * minute, false, firstAt, firstAt + 7 * minute],
  ['trip idle', firstAt, firstAt + 2 * minute, true, firstAt, firstAt + 3 * minute],
  ['cap', firstAt, firstAt + 28 * minute, false, firstAt, firstAt + 30 * minute],
  [
    'evening quiet',
    Date.parse('2026-11-17T01:55:00Z'),
    Date.parse('2026-11-17T01:55:00Z'),
    false,
    firstAt,
    Date.parse('2026-11-17T11:00:00Z'),
  ],
  [
    'morning quiet',
    Date.parse('2026-11-17T10:54:00Z'),
    Date.parse('2026-11-17T10:54:00Z'),
    false,
    firstAt,
    Date.parse('2026-11-17T11:00:00Z'),
  ],
  [
    'late wake during quiet',
    firstAt,
    firstAt,
    false,
    Date.parse('2026-11-17T02:10:00Z'),
    Date.parse('2026-11-17T11:00:00Z'),
  ],
] as const) {
  test(`grocery digest schedule: ${name}`, () => {
    assert.equal(
      groceryDigestDue({ firstAt: first, lastAt: last }, trip, now, 'America/Puerto_Rico'),
      expected,
    );
  });
}
