import { and, eq, gt, isNotNull, max } from 'drizzle-orm';
import type { DrizzleSqliteDODatabase } from 'drizzle-orm/durable-sqlite';
import { integer, primaryKey, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core';

import { PULL_PAGE, clientMessageSchema } from './protocol.ts';
import type { ServerMessage, ServerRow, SyncRow } from './protocol.ts';

/**
 * The server half of sync, for a Durable Object with SQLite storage. The object owns one `rows`
 * table that every device of its users syncs against, and hands its sockets to a `SyncServer`.
 *
 * The Worker authenticates; the object trusts the user it is given, and `refusalOf` checks every
 * row that user's devices send.
 */

/**
 * Synced rows, named like the wire protocol: collection, key, JSON value, update time, sequence,
 * and the user who wrote it (null for the server's own writes). Put it in the Durable Object's
 * Drizzle schema so its migrations create it.
 */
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

/** The columns that go over the wire. */
export const wireColumns = { c: rows.c, k: rows.k, v: rows.v, u: rows.u, s: rows.s };

/** A device clock this far ahead of the server cannot win against every later edit. */
export const MAX_CLOCK_LEAD_MS = 5 * 60_000;

/** Kept on each sync socket, so it survives hibernation. */
export interface SocketState {
  /** Its hello has been answered, so it may receive live updates. */
  caughtUp: boolean;
  user: string;
}

export type SyncDatabase = DrizzleSqliteDODatabase<Record<string, never>>;
export type SyncTransaction = Parameters<Parameters<SyncDatabase['transaction']>[0]>[0];

/** The result of a write by a user: what was stored, refused, or lost to a newer version. */
export interface WriteResult {
  accepted: ServerRow[];
  refused: ServerRow[];
  newer: ServerRow[];
}

export interface SyncServerOptions {
  /** Why `user`'s devices may not write this row, or null when they may. Default: they may. */
  refusalOf?(row: SyncRow, user: string): string | null;
  /** An allowed row as it will be stored. It must be what the device sent, once parsed. */
  clean?(row: SyncRow): SyncRow;
  /**
   * Stores a user's rows: a device push (`sender` is its socket) or a write on their behalf
   * (`sender` is null). Default: `screen`, then `commit` with `by` set to the user. Replace it to
   * do more around a write, such as notifications; it must still screen and commit the rows.
   */
  write?(user: string, rows: SyncRow[], sender: WebSocket | null): WriteResult;
  /** Runs inside the commit's transaction for each row it stores. */
  onStore?(
    tx: SyncTransaction,
    store: {
      row: Omit<SyncRow, 'u'>;
      stored: ServerRow | undefined;
      by: string | null;
      now: number;
    },
  ): void;
  /** Runs after every commit that stored rows, before they go out to other devices. */
  afterCommit?(accepted: ServerRow[]): void;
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

export class SyncServer {
  constructor(
    private readonly ctx: DurableObjectState,
    private readonly db: SyncDatabase,
    private readonly options: SyncServerOptions = {},
  ) {}

  /** Opens a sync socket for `user`. Call it from `fetch` once the request is a WebSocket upgrade. */
  accept(user: string): Response {
    const pair = new WebSocketPair();
    this.ctx.acceptWebSocket(pair[1]);
    pair[1].serializeAttachment({ caughtUp: false, user } satisfies SocketState);
    return new Response(null, { status: 101, webSocket: pair[0] });
  }

  /** Handles one message from a sync socket. Call it from `webSocketMessage`. */
  message(socket: WebSocket, raw: string | ArrayBuffer): void {
    const state = socket.deserializeAttachment() as SocketState | null;
    let json: unknown;
    try {
      json = typeof raw === 'string' ? JSON.parse(raw) : null;
    } catch {
      json = null;
    }
    const message = clientMessageSchema.safeParse(json);
    if (!state || !message.success) {
      socket.close(1003, 'Invalid message');
      return;
    }

    if (message.data.t === 'hello') {
      this.sendSince(socket, message.data.cursor);
      socket.serializeAttachment({ ...state, caughtUp: true } satisfies SocketState);
    } else {
      this.acceptPush(socket, state.user, message.data.id, message.data.rows);
    }
  }

  /** Call it from `webSocketClose`. */
  close(socket: WebSocket): void {
    socket.close();
  }

  /** Closes every sync socket of `user`, such as when they lose access. */
  disconnect(user: string, code: number, reason: string): void {
    for (const socket of this.ctx.getWebSockets()) {
      const state = socket.deserializeAttachment() as SocketState | null;
      if (state?.user === user) socket.close(code, reason);
    }
  }

  /** The row as the server holds it, deleted or not. */
  stored(collection: string, key: string): ServerRow | undefined {
    return this.db
      .select(wireColumns)
      .from(rows)
      .where(and(eq(rows.c, collection), eq(rows.k, key)))
      .get();
  }

  /** Every row of `collection` that is not deleted. */
  live(collection: string): (ServerRow & { v: Record<string, unknown> })[] {
    return this.db
      .select(wireColumns)
      .from(rows)
      .where(and(eq(rows.c, collection), isNotNull(rows.v)))
      .all() as (ServerRow & { v: Record<string, unknown> })[];
  }

  /** Stores a user's rows the way their device's push would. */
  write(user: string, incoming: SyncRow[], sender: WebSocket | null): WriteResult {
    if (this.options.write) return this.options.write(user, incoming, sender);
    const { allowed, refused } = this.screen(user, incoming);
    const { accepted, newer } = this.commit(allowed, sender, user);
    return { accepted, refused, newer };
  }

  /** Splits a user's rows into the ones they may write, cleaned, and replies to the others. */
  screen(user: string, incoming: SyncRow[]): { allowed: SyncRow[]; refused: ServerRow[] } {
    const allowed: SyncRow[] = [];
    const refused: ServerRow[] = [];
    for (const row of incoming) {
      const reason = this.options.refusalOf?.(row, user) ?? null;
      if (reason === null) allowed.push(this.options.clean ? this.options.clean(row) : row);
      else {
        console.warn('row refused', reason, user, row.c, row.k);
        refused.push(refusedReply(row, this.stored(row.c, row.k)));
      }
    }
    return { allowed, refused };
  }

  /**
   * The one write path, for device pushes and server writes alike. Last write wins by `u`;
   * every accepted row gets the next seq and goes live to every caught-up socket except
   * `sender`, which gets an ack instead. `by` is null for writes without a user.
   */
  commit(
    incoming: SyncRow[],
    sender: WebSocket | null,
    by: string | null,
  ): { accepted: ServerRow[]; newer: ServerRow[] } {
    const accepted: ServerRow[] = [];
    const newer: ServerRow[] = [];

    this.db.transaction((tx) => {
      let seq =
        tx
          .select({ s: max(rows.s) })
          .from(rows)
          .get()?.s ?? 0;
      const now = Date.now();
      const latest = now + MAX_CLOCK_LEAD_MS;
      for (const { u: pushed, ...row } of incoming) {
        const u = sender ? Math.min(pushed, latest) : pushed;
        const stored = tx
          .select(wireColumns)
          .from(rows)
          .where(and(eq(rows.c, row.c), eq(rows.k, row.k)))
          .get();
        if (stored && stored.u > u) {
          newer.push(stored);
          continue;
        }
        seq += 1;
        tx.insert(rows)
          .values({ c: row.c, k: row.k, v: row.v, u, s: seq, by })
          .onConflictDoUpdate({ target: [rows.c, rows.k], set: { v: row.v, u, s: seq, by } })
          .run();
        this.options.onStore?.(tx, { row, stored, by, now });
        accepted.push({ c: row.c, k: row.k, v: row.v, u, s: seq });
      }
    });

    const last = accepted.at(-1);
    if (!last) return { accepted, newer };
    this.options.afterCommit?.(accepted);
    // A device takes the cursor of a live update as its own. Before its catch-up it lacks rows
    // below that cursor, and would skip them for good after a reconnect.
    const update: ServerMessage = { t: 'rows', rows: accepted, cursor: last.s, more: false };
    for (const socket of this.ctx.getWebSockets()) {
      const state = socket.deserializeAttachment() as SocketState | null;
      if (socket === sender || !state?.caughtUp) continue;
      try {
        this.send(socket, update);
      } catch (error) {
        // A socket that is closing must not keep the change from the others; it catches up on
        // its next hello.
        console.error('live update failed', error);
      }
    }
    return { accepted, newer };
  }

  private send(socket: WebSocket, message: ServerMessage): void {
    socket.send(JSON.stringify(message));
  }

  private sendSince(socket: WebSocket, cursor: number): void {
    let from = cursor;
    for (;;) {
      const page = this.db
        .select(wireColumns)
        .from(rows)
        .where(gt(rows.s, from))
        .orderBy(rows.s)
        .limit(PULL_PAGE)
        .all();
      const more = page.length === PULL_PAGE;
      from = page.at(-1)?.s ?? from;
      this.send(socket, { t: 'rows', rows: page, cursor: from, more });
      if (!more) return;
    }
  }

  private acceptPush(sender: WebSocket, user: string, id: number, incoming: SyncRow[]): void {
    const { accepted, refused, newer } = this.write(user, incoming, sender);
    const first = accepted[0];
    const last = accepted.at(-1);
    this.send(sender, {
      t: 'ack',
      id,
      range: first && last ? { from: first.s, to: last.s } : null,
      newer: [...refused, ...newer],
    });
  }
}
