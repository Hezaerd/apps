import {
  index,
  integer,
  primaryKey,
  sqliteTable,
  text,
  uniqueIndex,
} from 'drizzle-orm/sqlite-core';

import type { Grocery, MemberId } from '../shared/records.ts';

/** Synced rows, named like the wire protocol: collection, key, JSON value, update time, sequence. */
export const rows = sqliteTable(
  'rows',
  {
    c: text('c').notNull(),
    k: text('k').notNull(),
    v: text('v', { mode: 'json' }).$type<Record<string, unknown>>(),
    u: integer('u').notNull(),
    s: integer('s').notNull(),
    by: text('by'),
  },
  (table) => [primaryKey({ columns: [table.c, table.k] }), uniqueIndex('rows_by_seq').on(table.s)],
);

/** A browser that asked for notifications, as it describes itself, and the member it belongs to. */
export const devices = sqliteTable('devices', {
  endpoint: text('endpoint').primaryKey(),
  p256dh: text('p256dh').notNull(),
  auth: text('auth').notNull(),
  memberId: text('member_id').$type<MemberId>().notNull(),
  createdAt: integer('created_at').notNull(),
});

export const facts = sqliteTable('facts', {
  k: text('k').primaryKey(),
  v: text('v').notNull(),
});

export const groceryEdits = sqliteTable(
  'grocery_edits',
  {
    author: text('author').$type<MemberId>().notNull(),
    groceryId: text('grocery_id').notNull(),
    before: text('before', { mode: 'json' }).$type<Grocery>(),
    firstAt: integer('first_at').notNull(),
    lastAt: integer('last_at').notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.author, table.groceryId] }),
    index('grocery_edits_by_item').on(table.groceryId),
  ],
);
