import { DurableObject } from 'cloudflare:workers';

import { and, eq, gt, max } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/durable-sqlite';
import type { DrizzleSqliteDODatabase } from 'drizzle-orm/durable-sqlite';
import { migrate } from 'drizzle-orm/durable-sqlite/migrator';

import migrations from '../../migrations/home/migrations.js';
import { PULL_PAGE, clientMessageSchema } from '../shared/protocol.ts';
import type { ServerMessage, ServerRow, SyncRow } from '../shared/protocol.ts';
import { memberIdSchema } from '../shared/records.ts';
import type { Member, MemberId } from '../shared/records.ts';
import { rows } from './homeSchema.ts';
import { refusalOf, refusedReply } from './rowPolicy.ts';

/** Set by the Worker after it checks the session. A client's own copy never reaches here. */
export const MEMBER_HEADER = 'X-Colibri-Member';

/** Kept on each sync socket, so it survives hibernation. */
interface SocketState {
  /** Its hello has been answered, so it may receive live updates. */
  caughtUp: boolean;
  memberId: MemberId;
}

/**
 * The household's one server-side copy, which every member's devices sync against.
 * The Worker authenticates; this object trusts the member it is given and checks every row.
 */
export class Home extends DurableObject<Env> {
  private readonly db: DrizzleSqliteDODatabase;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.db = drizzle(ctx.storage);
    void ctx.blockConcurrencyWhile(() => migrate(this.db, migrations));
  }

  /** Publishes a member's name and colour to every device. Repeating it changes nothing. */
  upsertMember(member: Member): void {
    const stored = this.storedRow('members', member.id);
    if (stored?.v?.name === member.name && stored.v.color === member.color) return;
    this.commit(
      [{ c: 'members', k: member.id, v: member, u: Math.max(Date.now(), (stored?.u ?? 0) + 1) }],
      null,
      null,
    );
  }

  override fetch(request: Request): Response {
    if (request.headers.get('Upgrade') !== 'websocket') {
      return new Response('Expected a WebSocket', { status: 426 });
    }
    const memberId = memberIdSchema.safeParse(request.headers.get(MEMBER_HEADER));
    if (!memberId.success) return new Response('No member', { status: 400 });
    const pair = new WebSocketPair();
    this.ctx.acceptWebSocket(pair[1]);
    pair[1].serializeAttachment({
      caughtUp: false,
      memberId: memberId.data,
    } satisfies SocketState);
    return new Response(null, { status: 101, webSocket: pair[0] });
  }

  override webSocketMessage(socket: WebSocket, raw: string | ArrayBuffer): void {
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
      this.acceptPush(socket, state.memberId, message.data.id, message.data.rows);
    }
  }

  override webSocketClose(socket: WebSocket): void {
    socket.close();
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

  private acceptPush(sender: WebSocket, memberId: MemberId, id: number, incoming: SyncRow[]): void {
    const allowed: SyncRow[] = [];
    const refused: ServerRow[] = [];
    for (const row of incoming) {
      const reason = refusalOf(row, memberId);
      if (reason === null) allowed.push(row);
      else {
        console.warn('row refused', reason, memberId, row.c, row.k);
        refused.push(refusedReply(row, this.storedRow(row.c, row.k)));
      }
    }

    const { accepted, newer } = this.commit(allowed, sender, memberId);
    const first = accepted[0];
    const last = accepted.at(-1);
    this.send(sender, {
      t: 'ack',
      id,
      range: first && last ? { from: first.s, to: last.s } : null,
      newer: [...refused, ...newer],
    });
  }

  private storedRow(collection: string, key: string): ServerRow | undefined {
    return this.db
      .select(wireColumns)
      .from(rows)
      .where(and(eq(rows.c, collection), eq(rows.k, key)))
      .get();
  }

  /**
   * The one write path, for device pushes and server writes alike. Last write wins by `u`;
   * every accepted row gets the next seq and goes live to every caught-up socket except
   * `sender`, which gets an ack instead. `sender` and `by` are null for a write made on the server.
   */
  private commit(
    incoming: SyncRow[],
    sender: WebSocket | null,
    by: MemberId | null,
  ): { accepted: ServerRow[]; newer: ServerRow[] } {
    const accepted: ServerRow[] = [];
    const newer: ServerRow[] = [];

    this.db.transaction((tx) => {
      let seq =
        tx
          .select({ s: max(rows.s) })
          .from(rows)
          .get()?.s ?? 0;
      for (const row of incoming) {
        const stored = tx
          .select(wireColumns)
          .from(rows)
          .where(and(eq(rows.c, row.c), eq(rows.k, row.k)))
          .get();
        if (stored && stored.u > row.u) {
          newer.push(stored);
          continue;
        }
        seq += 1;
        tx.insert(rows)
          .values({ c: row.c, k: row.k, v: row.v, u: row.u, s: seq, by })
          .onConflictDoUpdate({ target: [rows.c, rows.k], set: { v: row.v, u: row.u, s: seq, by } })
          .run();
        accepted.push({ c: row.c, k: row.k, v: row.v, u: row.u, s: seq });
      }
    });

    const last = accepted.at(-1);
    if (!last) return { accepted, newer };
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
}

const wireColumns = { c: rows.c, k: rows.k, v: rows.v, u: rows.u, s: rows.s };
