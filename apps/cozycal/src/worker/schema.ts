import { integer, sqliteTable, text } from 'drizzle-orm/sqlite-core';

export const users = sqliteTable('users', {
  id: text('id').primaryKey(),
  recoveryHash: text('recovery_hash').notNull(),
  createdAt: integer('created_at').notNull(),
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

export const authSessions = sqliteTable('auth_sessions', {
  tokenHash: text('token_hash').primaryKey(),
  userId: text('user_id')
    .notNull()
    .references(() => users.id),
  expiresAt: integer('expires_at').notNull(),
});

export const challenges = sqliteTable('challenges', {
  id: text('id').primaryKey(),
  challenge: text('challenge').notNull(),
  purpose: text('purpose', { enum: ['signup', 'recover', 'login'] }).notNull(),
  userId: text('user_id'),
  expiresAt: integer('expires_at').notNull(),
});

/** One secret calendar address per person. Apple Calendar cannot sign in, so the address is the key. */
export const feeds = sqliteTable('feeds', {
  userId: text('user_id')
    .primaryKey()
    .references(() => users.id, { onDelete: 'cascade' }),
  token: text('token').notNull().unique(),
});

/**
 * Assistants that registered themselves: RFC 7591 registrations (random id) and client ID
 * metadata documents (the id is the document URL, fetched again after a day). Every row's
 * redirect URIs were trusted when it was written.
 */
export const oauthClients = sqliteTable('oauth_clients', {
  id: text('id').primaryKey(),
  kind: text('kind', { enum: ['registered', 'metadata'] }).notNull(),
  name: text('name'),
  redirectUris: text('redirect_uris', { mode: 'json' }).$type<string[]>().notNull(),
  fetchedAt: integer('fetched_at').notNull(),
});

/**
 * One connection the user approved: first its code, then its tokens. Deleting the row disconnects the
 * assistant at once. Secrets are stored as SHA-256 hashes, like `auth_sessions`.
 */
export const oauthGrants = sqliteTable('oauth_grants', {
  id: text('id').primaryKey(),
  userId: text('user_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  clientId: text('client_id').notNull(),
  /** Fixed at consent time, so Réglages lists each connection by the name the user approved. */
  assistant: text('assistant').notNull(),
  redirectUri: text('redirect_uri').notNull(),
  resource: text('resource').notNull(),
  codeHash: text('code_hash').unique(),
  codeChallenge: text('code_challenge').notNull(),
  codeExpiresAt: integer('code_expires_at').notNull(),
  accessHash: text('access_hash').unique(),
  accessExpiresAt: integer('access_expires_at'),
  refreshHash: text('refresh_hash').unique(),
  refreshExpiresAt: integer('refresh_expires_at'),
  createdAt: integer('created_at').notNull(),
});

/** Refresh tokens already exchanged. One presented again means it leaked: the grant ends. */
export const oauthSpentRefreshTokens = sqliteTable('oauth_spent_refresh_tokens', {
  hash: text('hash').primaryKey(),
  grantId: text('grant_id')
    .notNull()
    .references(() => oauthGrants.id, { onDelete: 'cascade' }),
});
