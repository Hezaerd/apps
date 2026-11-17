import { index, integer, sqliteTable, text } from 'drizzle-orm/sqlite-core';

import { MEMBER_COLORS } from '../shared/records.ts';

/** One family. Its synced rows live in the `Home` Durable Object named by its id. */
export const households = sqliteTable('households', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  /** The member who may remove others, revoke the invitation and rename the household. */
  ownerId: text('owner_id').notNull(),
  createdAt: integer('created_at').notNull(),
});

export const users = sqliteTable(
  'users',
  {
    id: text('id').primaryKey(),
    householdId: text('household_id')
      .notNull()
      .references(() => households.id),
    name: text('name').notNull(),
    color: text('color', { enum: MEMBER_COLORS }).notNull(),
    recoveryHash: text('recovery_hash').notNull(),
    createdAt: integer('created_at').notNull(),
  },
  (table) => [index('users_household_idx').on(table.householdId)],
);

/** A household's one live invitation, shared as a code, a link or a QR code. */
export const invites = sqliteTable('invites', {
  householdId: text('household_id')
    .primaryKey()
    .references(() => households.id),
  code: text('code').notNull().unique(),
  createdBy: text('created_by').notNull(),
  expiresAt: integer('expires_at').notNull(),
});

export const credentials = sqliteTable('credentials', {
  id: text('id').primaryKey(),
  userId: text('user_id')
    .notNull()
    .references(() => users.id),
  publicKey: text('public_key').notNull(),
  counter: integer('counter').notNull(),
  transports: text('transports', { mode: 'json' }).$type<string[]>(),
  createdAt: integer('created_at').notNull(),
});

export const sessions = sqliteTable('sessions', {
  tokenHash: text('token_hash').primaryKey(),
  userId: text('user_id')
    .notNull()
    .references(() => users.id),
  expiresAt: integer('expires_at').notNull(),
});

export const challenges = sqliteTable('challenges', {
  id: text('id').primaryKey(),
  challenge: text('challenge').notNull(),
  purpose: text('purpose', { enum: ['create', 'join', 'recover', 'login'] }).notNull(),
  userId: text('user_id'),
  name: text('name'),
  color: text('color', { enum: MEMBER_COLORS }),
  householdId: text('household_id'),
  householdName: text('household_name'),
  timeZone: text('time_zone'),
  expiresAt: integer('expires_at').notNull(),
});
