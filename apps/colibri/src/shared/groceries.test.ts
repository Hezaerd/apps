import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  AISLES,
  finishTrip,
  groceryId,
  guessAisle,
  shoppingSections,
  splitInTwo,
} from './groceries.ts';
import { memberIdSchema } from './records.ts';
import type { Grocery } from './records.ts';

const me = memberIdSchema.parse('me');
const other = memberIdSchema.parse('other');
const third = memberIdSchema.parse('third');
const item = (
  name: string,
  aisle: Grocery['aisle'] = 'autre',
  status: Grocery['status'] = 'needed',
): Grocery => ({ id: groceryId(name), name, aisle, status, by: me });

test('product keys converge across accents, case and whitespace', () => {
  assert.equal(groceryId('  CRÈME   fraîche '), 'creme fraiche');
  assert.equal(groceryId('Lait '), groceryId('LAIT'));
});

test('remembered aisles win over guesses and unknown products remain addable', () => {
  assert.equal(guessAisle('LAIT ', [item('Lait', 'boissons', 'stocked')]), 'boissons');
  assert.equal(guessAisle('Lait', []), 'frais');
  assert.equal(guessAisle('Un produit inconnu', []), 'autre');
  assert.equal(guessAisle('Painlevé', []), 'autre');
});

test('every shopper sees every needed item, including unclaimed additions during a trip', () => {
  const items = [
    item('Pomme', 'fruits-legumes'),
    item('Lait', 'frais'),
    item('Mystère'),
    item('Pain', 'boulangerie', 'cart'),
    item('Ancien', 'maison', 'stocked'),
  ];
  const claims = [
    { aisle: 'fruits-legumes' as const, by: me },
    { aisle: 'frais' as const, by: other },
  ];
  for (const member of [me, other, third]) {
    const sections = shoppingSections(items, claims, member);
    assert.deepEqual(
      sections
        .flatMap((section) => section.items)
        .map((row) => row.id)
        .toSorted(),
      items
        .filter((row) => row.status !== 'stocked')
        .map((row) => row.id)
        .toSorted(),
    );
    assert.equal(sections.find((section) => section.aisle.id === 'autre')?.taker, undefined);
  }
  assert.deepEqual(
    shoppingSections(items, claims, me).map((section) => section.aisle.id),
    ['fruits-legumes', 'boulangerie', 'autre', 'frais'],
  );
});

test('ticking keeps products in their alphabetical places', () => {
  const items = [item('Zeste'), item('Abricot')];
  const before = shoppingSections(items, [], me)[0]!.items.map((row) => row.id);
  assert.deepEqual(
    shoppingSections([{ ...items[0]!, status: 'cart' }, items[1]!], [], me)[0]!.items.map(
      (row) => row.id,
    ),
    before,
  );
});

test('splits cover needed aisles once, in two contiguous runs with the best attainable balance', () => {
  for (const counts of [[1, 1, 1, 1], [8, 1, 2], [1], [], [2, 7, 3, 1, 4]]) {
    const items = counts.flatMap((count, index) =>
      Array.from({ length: count }, (_, n) => item(index + '-' + n, AISLES[index]!.id)),
    );
    const claims = splitInTwo([...items, item('Stock', 'maison', 'stocked')], [me, other]);
    assert.deepEqual(
      claims.map((claim) => claim.aisle),
      AISLES.slice(0, counts.length).map((aisle) => aisle.id),
    );
    const owners = claims.map((claim) => claim.by);
    assert.ok(owners.every((owner, index) => owner === me || !owners.slice(index).includes(me)));
    const total = items.length;
    const left = claims
      .filter((claim) => claim.by === me)
      .reduce((sum, claim) => sum + items.filter((row) => row.aisle === claim.aisle).length, 0);
    const differences = counts.map((_, index) =>
      Math.abs(total - 2 * counts.slice(0, index + 1).reduce((a, b) => a + b, 0)),
    );
    if (counts.length > 1) differences.pop();
    if (counts.length) assert.equal(Math.abs(total - 2 * left), Math.min(...differences));
  }
});

test('finishing is idempotent, preserves needed rows and can finish late cart arrivals', () => {
  const needed = item('Pain', 'boulangerie');
  const cart = item('Lait', 'frais', 'cart');
  const claims = [{ aisle: 'frais' as const, by: other }];
  const writes = finishTrip([needed, cart], claims);
  assert.deepEqual(writes, { items: [{ ...cart, status: 'stocked' }], deleteClaims: ['frais'] });
  assert.deepEqual(finishTrip([needed, ...writes.items], []), { items: [], deleteClaims: [] });
  assert.equal(
    finishTrip([needed, ...writes.items, item('Pomme', 'fruits-legumes', 'cart')], []).items[0]
      ?.status,
    'stocked',
  );
});
