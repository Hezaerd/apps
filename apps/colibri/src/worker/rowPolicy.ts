import type { ServerRow, SyncRow } from '@hezaerd/sync/protocol';
import { COLLECTIONS } from '../shared/records.ts';
import type { CollectionName, MemberId } from '../shared/records.ts';

export type Refusal = 'unknown_collection' | 'server_only' | 'invalid' | 'wrong_key' | 'forged_by';

/** Why `member`'s device may not write this row, or null when it may. */
export function refusalOf(row: SyncRow, member: MemberId): Refusal | null {
  if (!Object.hasOwn(COLLECTIONS, row.c)) return 'unknown_collection';
  const collection = COLLECTIONS[row.c as CollectionName];
  if (collection.writer === 'server') return 'server_only';
  // Unticking is a delete, and anyone may untick.
  if (row.v === null) return null;

  const parsed = collection.schema.safeParse(row.v);
  if (!parsed.success) return 'invalid';
  const value: Record<string, unknown> = parsed.data;
  if (value[collection.key] !== row.k) return 'wrong_key';
  if (collection.writer === 'author' && value.by !== member) return 'forged_by';
  return null;
}

/** An allowed row as stored: fields its schema does not know are dropped. */
export function cleaned(row: SyncRow): SyncRow {
  if (row.v === null) return row;
  const collection = COLLECTIONS[row.c as CollectionName];
  return { ...row, v: collection.schema.parse(row.v) };
}

/**
 * The answer to a refused row: the version the server holds, or a delete when it holds none.
 * Its time is at least the refused row's, so the device takes it instead of pushing again.
 */
export function refusedReply(row: SyncRow, stored: ServerRow | undefined): ServerRow {
  return {
    c: row.c,
    k: row.k,
    v: stored?.v ?? null,
    u: Math.max(stored?.u ?? 0, row.u),
    s: stored?.s ?? 0,
  };
}
