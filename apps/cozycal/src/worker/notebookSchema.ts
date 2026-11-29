import { integer, sqliteTable, text } from 'drizzle-orm/sqlite-core';

/** Synced rows: the table `SyncServer` reads and writes. `by` is null for the owner's own edits. */
export { rows } from '@hezaerd/sync/server';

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
