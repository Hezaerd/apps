import { integer, primaryKey, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core';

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
