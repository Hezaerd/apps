import { createCollection, createIndexedDB, indexedDBCollectionOptions } from '@tanstack/react-db';

import { COLLECTIONS } from '../../shared/records.ts';
import type {
  Chore,
  Grocery,
  Claim,
  CollectionName,
  Completion,
  Member,
  Nudge,
  Override,
} from '../../shared/records.ts';

export type HomeData = Awaited<ReturnType<typeof createHomeData>>;

async function createHomeData(userId: string) {
  // One database per account, so a device shared by two members never pushes one's rows as
  // the other's. Adding a store means bumping `version`.
  const db = await createIndexedDB({
    name: `colibri-${userId}`,
    version: 3,
    stores: Object.keys(COLLECTIONS) as CollectionName[],
  });
  return {
    groceries: createCollection(
      indexedDBCollectionOptions<Grocery>({ db, name: 'groceries', getKey: (row) => row.id }),
    ),
    claims: createCollection(
      indexedDBCollectionOptions<Claim>({ db, name: 'claims', getKey: (row) => row.aisle }),
    ),
    members: createCollection(
      indexedDBCollectionOptions<Member>({ db, name: 'members', getKey: (row) => row.id }),
    ),
    chores: createCollection(
      indexedDBCollectionOptions<Chore>({ db, name: 'chores', getKey: (row) => row.id }),
    ),
    overrides: createCollection(
      indexedDBCollectionOptions<Override>({ db, name: 'overrides', getKey: (row) => row.key }),
    ),
    completions: createCollection(
      indexedDBCollectionOptions<Completion>({ db, name: 'completions', getKey: (row) => row.key }),
    ),
    nudges: createCollection(
      indexedDBCollectionOptions<Nudge>({ db, name: 'nudges', getKey: (row) => row.key }),
    ),
  } satisfies Record<CollectionName, unknown>;
}

const opened = new Map<string, Promise<HomeData>>();

/** The account's collections, opened once per page load and kept across sign-outs. */
export function openHomeData(userId: string): Promise<HomeData> {
  let data = opened.get(userId);
  if (!data) {
    data = createHomeData(userId);
    opened.set(userId, data);
  }
  return data;
}
