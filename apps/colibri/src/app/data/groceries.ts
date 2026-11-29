import { useLiveQuery } from '@tanstack/react-db';

import { finishTrip, groceryId, guessAisle } from '../../shared/groceries.ts';
import type { AisleId } from '../../shared/groceries.ts';
import { claimSchema, grocerySchema } from '../../shared/records.ts';
import type { Claim, Grocery, MemberId } from '../../shared/records.ts';
import type { HomeData } from './db.ts';

export function useGroceries(data: HomeData) {
  const items = useLiveQuery(data.groceries);
  const claims = useLiveQuery(data.claims);
  return { items: items.data, claims: claims.data, ready: items.isReady && claims.isReady };
}

export function saveGrocery(data: HomeData, grocery: Grocery): void {
  const row = grocerySchema.parse({ ...grocery, qty: grocery.qty?.trim() || undefined });
  if (!data.groceries.has(row.id)) {
    data.groceries.insert(row);
    return;
  }
  data.groceries.update(row.id, (draft) => {
    Object.assign(draft, row);
    if (row.qty === undefined) delete draft.qty;
  });
}

export function addGrocery(
  data: HomeData,
  name: string,
  me: MemberId,
  aisle?: AisleId,
  qty?: string,
): void {
  const id = groceryId(name);
  const current = data.groceries.get(id);
  // Someone already listed it: their quantity and aisle stand.
  if (current?.status === 'needed' && qty === undefined) return;
  const known = [...data.groceries.values()];
  saveGrocery(data, {
    id,
    name: name.trim(),
    aisle: aisle ?? guessAisle(name, known),
    qty,
    status: 'needed',
    by: me,
  });
}

export function moveGrocery(
  data: HomeData,
  id: string,
  status: Grocery['status'],
  me: MemberId,
): void {
  const current = data.groceries.get(id);
  if (current && current.status !== status) saveGrocery(data, { ...current, status, by: me });
}

export function editGrocery(
  data: HomeData,
  id: string,
  changes: Pick<Grocery, 'qty' | 'aisle'>,
): void {
  const current = data.groceries.get(id);
  if (current) saveGrocery(data, { ...current, ...changes });
}

export function forgetGrocery(data: HomeData, id: string): void {
  if (data.groceries.has(id)) data.groceries.delete(id);
}

export function saveClaim(data: HomeData, claim: Claim): void {
  const row = claimSchema.parse(claim);
  if (!data.claims.has(row.aisle)) {
    data.claims.insert(row);
    return;
  }
  data.claims.update(row.aisle, (draft) => {
    draft.by = row.by;
  });
}

export function releaseAisle(data: HomeData, aisle: AisleId): void {
  const row = claimSchema.shape.aisle.parse(aisle);
  if (data.claims.has(row)) data.claims.delete(row);
}

export function endTrip(data: HomeData): void {
  const writes = finishTrip([...data.groceries.values()], [...data.claims.values()]);
  for (const item of writes.items) saveGrocery(data, item);
  for (const aisle of writes.deleteClaims) releaseAisle(data, aisle);
}
