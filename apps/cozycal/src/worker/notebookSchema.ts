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

export const devices = sqliteTable('devices', {
  endpoint: text('endpoint').primaryKey(),
  p256dh: text('p256dh').notNull(),
  auth: text('auth').notNull(),
});

export const facts = sqliteTable('facts', {
  k: text('k').primaryKey(),
  v: text('v').notNull(),
});

export const agents = sqliteTable('agents', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  cursor: integer('cursor'),
});

export const messages = sqliteTable('messages', {
  id: text('id').primaryKey(),
  agent: text('agent').notNull(),
  at: integer('at').notNull(),
  body: text('body').notNull(),
});
