import { DurableObject } from 'cloudflare:workers';

import { buildPushPayload } from '@block65/webcrypto-web-push';
import { and, eq, gt, isNotNull, lt, lte, max, sql } from 'drizzle-orm';
import type { SQL } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/durable-sqlite';
import type { DrizzleSqliteDODatabase } from 'drizzle-orm/durable-sqlite';
import { migrate } from 'drizzle-orm/durable-sqlite/migrator';

import migrations from '../../migrations/notebook/migrations.js';
import { buildCalendar } from '../shared/calendar.ts';
import { COLLECTIONS, dayIn, rowKey } from '../shared/records.ts';
import type { RowOf } from '../shared/records.ts';
import { PULL_PAGE } from '../shared/protocol.ts';
import type { ClientMessage, ServerMessage, ServerRow, SyncRow } from '../shared/protocol.ts';
import { blockReminder, dueReminders, nextReminderAt } from '../shared/reminders.ts';
import type { PlannedBlock, Reminder } from '../shared/reminders.ts';
import { inQuietHours, runTool } from './assistant.ts';
import type {
  Agent,
  AgentMessage,
  Book,
  ChangePage,
  DateFilter,
  Readable,
  ToolOutcome,
  Writable,
} from './assistant.ts';
import { agents, devices, facts, messages, rows } from './notebookSchema.ts';

/** Kept on each sync socket, so it survives hibernation. */
interface SocketState {
  /** Its hello has been answered, so it may receive live updates. */
  caughtUp: boolean;
}

/** A device that asked for reminders, as its browser describes it. */
export type PushDevice = typeof devices.$inferSelect;

/** Collections whose changes can move a reminder. */
const REMINDING = new Set(['blocks', 'subjects']);

/** Their zone for "today" until a device or the consent page tells the Notebook theirs. */
const DEFAULT_ZONE = 'Europe/Paris';

/** Push services ask who is sending. A web address is enough; no personal contact is shared. */
const SENDER = 'https://cozycal.hezaerd.com';

/**
 * One notebook per person: the server-side source of truth their devices sync against.
 * Rows are opaque JSON; the notebook only orders changes and keeps the newest version of each row.
 */
export class Notebook extends DurableObject<Env> {
  private readonly db: DrizzleSqliteDODatabase;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.db = drizzle(ctx.storage);
    void ctx.blockConcurrencyWhile(() => migrate(this.db, migrations));
  }

  // ---------- Reminders ----------

  /** Registers a device for reminders and greets it, which also proves that sending works. */
  async addDevice(device: PushDevice, timeZone: string): Promise<void> {
    this.db
      .insert(devices)
      .values(device)
      .onConflictDoUpdate({
        target: devices.endpoint,
        set: { p256dh: device.p256dh, auth: device.auth },
      })
      .run();
    this.setFact('timeZone', timeZone);
    if (this.fact('lastSent') === null) this.setFact('lastSent', String(Date.now()));
    await this.deliver(device, {
      at: Date.now(),
      title: 'Les rappels sont activés',
      body: 'Je te préviendrai un peu avant tes créneaux.',
      url: '/',
    });
    await this.planAlarm();
  }

  async removeDevice(endpoint: string): Promise<void> {
    this.db.delete(devices).where(eq(devices.endpoint, endpoint)).run();
    await this.planAlarm();
  }

  /** Their planned blocks as a calendar file. */
  calendar(): string {
    return buildCalendar(this.stored<PlannedBlock>('blocks'), this.subjectNames(), Date.now());
  }

  override async alarm(): Promise<void> {
    const now = Date.now();
    const quiet = inQuietHours(now, this.fact('timeZone') ?? DEFAULT_ZONE);
    const due = dueReminders(this.reminders(), Number(this.fact('lastSent') ?? now), now).filter(
      (reminder) => !(quiet && reminder.fromAgent),
    );
    this.setFact('lastSent', String(now));
    this.db
      .delete(messages)
      .where(lt(messages.at, now - 2 * 86400_000))
      .run();
    const targets = this.devices();
    await Promise.all(
      due.flatMap((reminder) => targets.map((device) => this.deliver(device, reminder))),
    );
    await this.planAlarm();
  }

  private fact(key: string): string | null {
    return this.db.select().from(facts).where(eq(facts.k, key)).get()?.v ?? null;
  }

  private setFact(key: string, value: string): void {
    this.db
      .insert(facts)
      .values({ k: key, v: value })
      .onConflictDoUpdate({ target: facts.k, set: { v: value } })
      .run();
  }

  private devices(): PushDevice[] {
    return this.db.select().from(devices).all();
  }

  /** The live rows of one collection. */
  private stored<T>(collection: string): T[] {
    return this.db
      .select({ v: rows.v })
      .from(rows)
      .where(and(eq(rows.c, collection), isNotNull(rows.v)))
      .all()
      .map((row) => row.v as T);
  }

  private subjectNames(): Map<string, string> {
    return new Map(
      this.stored<{ id: string; name: string }>('subjects').map((subject) => [
        subject.id,
        subject.name,
      ]),
    );
  }

  private reminders(): Reminder[] {
    const timeZone = this.fact('timeZone') ?? 'UTC';
    const names = this.subjectNames();
    const fromBlocks = this.stored<PlannedBlock>('blocks').map((block) =>
      blockReminder(block, block.subjectId ? names.get(block.subjectId) : undefined, timeZone),
    );
    return [
      ...fromBlocks.filter((reminder) => reminder !== null),
      ...this.db
        .select({ at: messages.at, title: agents.name, body: messages.body })
        .from(messages)
        .innerJoin(agents, eq(messages.agent, agents.id))
        .all()
        .map((message) => ({
          at: message.at,
          title: message.title,
          body: message.body,
          url: '/',
          fromAgent: true as const,
        })),
    ];
  }

  /** Sets the one alarm to the next reminder, or clears it when nothing is planned. */
  private async planAlarm(): Promise<void> {
    const now = Date.now();
    const next =
      this.devices().length > 0
        ? nextReminderAt(this.reminders(), Number(this.fact('lastSent') ?? now), now)
        : null;
    if (next === null) await this.ctx.storage.deleteAlarm();
    else await this.ctx.storage.setAlarm(Math.max(next, now));
  }

  private async deliver(device: PushDevice, reminder: Reminder): Promise<void> {
    try {
      const payload = await buildPushPayload(
        {
          data: JSON.stringify({ title: reminder.title, body: reminder.body, url: reminder.url }),
          options: { ttl: 900, urgency: 'high' },
        },
        {
          endpoint: device.endpoint,
          expirationTime: null,
          keys: { p256dh: device.p256dh, auth: device.auth },
        },
        {
          subject: SENDER,
          publicKey: this.env.VAPID_PUBLIC_KEY,
          privateKey: this.env.VAPID_PRIVATE_KEY,
        },
      );
      const response = await fetch(device.endpoint, payload);
      // The browser has dropped this subscription: stop sending to it.
      if (response.status === 404 || response.status === 410) {
        this.db.delete(devices).where(eq(devices.endpoint, device.endpoint)).run();
      } else if (!response.ok) {
        console.error('push refused', response.status, await response.text());
      }
    } catch (error) {
      console.error('push failed', error);
    }
  }

  // ---------- Stickers ----------

  /** Counts one sticker request against today's allowance. False once the day is used up. */
  spendStickerRequest(limit: number): boolean {
    const today = new Date().toISOString().slice(0, 10);
    const [day, used] = (this.fact('stickerRequests') ?? '').split(' ');
    const count = day === today ? Number(used) : 0;
    if (count >= limit) return false;
    this.setFact('stickerRequests', `${today} ${count + 1}`);
    return true;
  }

  // ---------- Assistant ----------

  /** Their zone from the consent page, kept only until a device gives one: reminders use that. */
  noteTimeZone(timeZone: string): void {
    if (this.fact('timeZone') === null) this.setFact('timeZone', timeZone);
  }

  forgetAgent(id: string): void {
    this.db.delete(messages).where(eq(messages.agent, id)).run();
    this.db.delete(agents).where(eq(agents.id, id)).run();
    this.ctx.waitUntil(this.planAlarm());
  }

  /**
   * Runs one assistant tool. Parse, run and commit happen in this one turn with no await, so no
   * device push can land between what the tool read and what it writes.
   */
  callTool(name: string, args: unknown, agent: Agent): ToolOutcome {
    this.db
      .insert(agents)
      .values(agent)
      .onConflictDoUpdate({
        target: agents.id,
        set: { name: agent.name },
      })
      .run();
    const book = new ToolBook(
      this.db,
      this.fact('timeZone') ?? DEFAULT_ZONE,
      Date.now(),
      agent,
      Number(this.fact('lastSent') ?? 0),
    );
    const outcome = runTool(name, args, book);
    if (outcome.ok) {
      for (const [id, message] of book.messageWrites) {
        if (message)
          this.db
            .insert(messages)
            .values({ ...message, agent: agent.id })
            .run();
        else
          this.db
            .delete(messages)
            .where(and(eq(messages.id, id), eq(messages.agent, agent.id)))
            .run();
      }
      if (book.messageWrites.size > 0) this.ctx.waitUntil(this.planAlarm());
      if (book.writes.size > 0) this.commit(book.syncRows(), null, agent.id);
      if (book.cursor !== undefined) {
        this.db.update(agents).set({ cursor: book.cursor }).where(eq(agents.id, agent.id)).run();
      }
    }
    return outcome;
  }

  // ---------- Sync ----------

  ping(): { ok: true; storageBytes: number } {
    return { ok: true, storageBytes: this.ctx.storage.sql.databaseSize };
  }

  override fetch(request: Request): Response {
    if (request.headers.get('Upgrade') !== 'websocket') {
      return new Response('Expected a WebSocket', { status: 426 });
    }
    const pair = new WebSocketPair();
    this.ctx.acceptWebSocket(pair[1]);
    return new Response(null, { status: 101, webSocket: pair[0] });
  }

  override webSocketMessage(socket: WebSocket, raw: string | ArrayBuffer): void {
    if (typeof raw !== 'string') return;
    let message: ClientMessage;
    try {
      message = JSON.parse(raw) as ClientMessage;
    } catch {
      socket.close(1003, 'Invalid message');
      return;
    }

    if (message.t === 'hello') {
      this.sendSince(socket, message.cursor);
      socket.serializeAttachment({ caughtUp: true } satisfies SocketState);
    } else if (message.t === 'push') {
      this.acceptPush(socket, message.id, message.rows);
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

  private acceptPush(sender: WebSocket, id: number, incoming: SyncRow[]): void {
    const { accepted, newer } = this.commit(incoming, sender, null);
    const first = accepted[0];
    const last = accepted.at(-1);
    this.send(sender, {
      t: 'ack',
      id,
      range: first && last ? { from: first.s, to: last.s } : null,
      newer,
    });
  }

  /**
   * The one write path, for device pushes and assistant writes alike. Last write wins by `u`;
   * every accepted row gets the next seq and goes live to every caught-up socket except
   * `sender`, which gets an ack instead. `sender` is null for a write made on the server.
   */
  private commit(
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

    if (accepted.some((row) => REMINDING.has(row.c))) this.ctx.waitUntil(this.planAlarm());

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

type StoredRow = { v: unknown; u: number };

const writeKey = (collection: string, key: string) => JSON.stringify([collection, key]);

function dateClause(on: DateFilter | undefined): SQL | undefined {
  if (!on) return undefined;
  const date = sql`json_extract(${rows.v}, '$.date')`;
  if ('date' in on) return eq(date, on.date);
  if ('until' in on) return lte(date, on.until);
  return and(sql`${date} >= ${on.from}`, lte(date, on.to));
}

/**
 * The `Book` one tool call sees. Reads parse through the shared schemas and skip a row that
 * fails, so a broken row is shown to nobody and rewritten by no one. Writes wait here until the
 * call succeeds.
 */
class ToolBook implements Book {
  readonly today: string;
  readonly messageWrites = new Map<string, AgentMessage | null>();
  cursor: number | undefined;
  readonly writes = new Map<
    string,
    { c: Writable; k: string; v: Record<string, unknown> | null }
  >();

  constructor(
    private readonly db: DrizzleSqliteDODatabase,
    readonly timeZone: string,
    readonly now: number,
    readonly agent: Agent,
    readonly lastSent: number,
  ) {
    this.today = dayIn(now, timeZone);
  }

  get hasReminderDevice(): boolean {
    return this.db.select().from(devices).get() !== undefined;
  }

  messages(): AgentMessage[] {
    const found = new Map<string, AgentMessage>(
      this.db
        .select()
        .from(messages)
        .where(eq(messages.agent, this.agent.id))
        .all()
        .map((message) => [message.id, message]),
    );
    for (const [id, message] of this.messageWrites) {
      if (message) found.set(id, message);
      else found.delete(id);
    }
    return [...found.values()];
  }

  notify(at: number, body: string): AgentMessage {
    const message = { id: this.newId(), at: Math.max(at, this.now, this.lastSent + 1), body };
    this.messageWrites.set(message.id, message);
    return message;
  }

  cancelMessage(id: string): void {
    this.messageWrites.set(id, null);
  }

  changes(since: number | undefined): ChangePage {
    const from =
      since ?? this.db.select().from(agents).where(eq(agents.id, this.agent.id)).get()?.cursor;
    if (from === undefined || from === null) {
      this.cursor =
        this.db
          .select({ s: max(rows.s) })
          .from(rows)
          .get()?.s ?? 0;
      return {
        cursor: this.cursor,
        more: false,
        changes: [],
        note: 'Cette connexion suit désormais les changements à partir d’ici. Utilise get_day, get_week ou get_range pour voir l’état actuel.',
      };
    }
    const changes: ChangePage['changes'] = [];
    let cursor = from;
    for (;;) {
      const page = this.db
        .select()
        .from(rows)
        .where(gt(rows.s, cursor))
        .orderBy(rows.s)
        .limit(201)
        .all();
      for (const stored of page) {
        if (changes.length === 200) {
          this.cursor = cursor;
          return { cursor, more: true, changes };
        }
        cursor = stored.s;
        if (stored.by === this.agent.id || !isReadable(stored.c)) continue;
        const row = stored.v === null ? null : this.parse(stored.c, stored.k, stored.v);
        if (stored.v !== null && row === null) continue;
        const by =
          stored.by === null
            ? 'propriétaire'
            : (this.db.select().from(agents).where(eq(agents.id, stored.by)).get()?.name ??
              'un assistant');
        changes.push({ collection: stored.c, id: stored.k, deleted: stored.v === null, by, row });
      }
      if (page.length < 201) {
        this.cursor = cursor;
        return { cursor, more: false, changes };
      }
    }
  }

  rows<C extends Readable>(collection: C, on?: DateFilter): RowOf<C>[] {
    const found = new Map<string, RowOf<C>>();
    const stored = this.db
      .select({ k: rows.k, v: rows.v })
      .from(rows)
      .where(and(eq(rows.c, collection), isNotNull(rows.v), dateClause(on)))
      .all();
    for (const row of stored) {
      const parsed = this.parse(collection, row.k, row.v);
      if (parsed) found.set(row.k, parsed);
    }
    for (const write of this.writes.values()) {
      if (write.c !== collection) continue;
      const row = write.v as RowOf<C> | null;
      if (row && matches(row, on)) found.set(write.k, row);
      else found.delete(write.k);
    }
    return [...found.values()];
  }

  row<C extends Readable>(collection: C, key: string): RowOf<C> | null {
    const write = this.writes.get(writeKey(collection, key));
    if (write) return write.v as RowOf<C> | null;
    const stored = this.stored(collection, key);
    return stored?.v ? this.parse(collection, key, stored.v) : null;
  }

  put<C extends Writable>(collection: C, row: RowOf<C>): void {
    const value = COLLECTIONS[collection].schema.parse(row) as Record<string, unknown>;
    const key = rowKey(collection, row);
    this.writes.set(writeKey(collection, key), { c: collection, k: key, v: value });
  }

  remove<C extends Writable>(collection: C, key: string): void {
    this.writes.set(writeKey(collection, key), { c: collection, k: key, v: null });
  }

  newId(): string {
    return crypto.randomUUID();
  }

  /**
   * The writes as sync rows, each strictly newer than the version the tool read, even when the
   * device that wrote that version has a clock ahead of the server's. A later edit on a device
   * still wins by plain last-write-wins.
   */
  syncRows(): SyncRow[] {
    return [...this.writes.values()].map(({ c, k, v }) => {
      const storedU = this.stored(c, k)?.u;
      return { c, k, v, u: storedU === undefined ? this.now : Math.max(this.now, storedU + 1) };
    });
  }

  private stored(collection: string, key: string): StoredRow | undefined {
    return this.db
      .select({ v: rows.v, u: rows.u })
      .from(rows)
      .where(and(eq(rows.c, collection), eq(rows.k, key)))
      .get();
  }

  private parse<C extends Readable>(collection: C, key: string, value: unknown): RowOf<C> | null {
    const parsed = COLLECTIONS[collection].schema.safeParse(value);
    if (parsed.success) return parsed.data as RowOf<C>;
    console.warn('row skipped', collection, key);
    return null;
  }
}

function matches(row: object, on: DateFilter | undefined): boolean {
  if (!on) return true;
  const date = (row as { date?: unknown }).date;
  if (typeof date !== 'string') return false;
  if ('date' in on) return date === on.date;
  if ('until' in on) return date <= on.until;
  return date >= on.from && date <= on.to;
}

function isReadable(collection: string): collection is Readable {
  return (
    collection === 'tasks' ||
    collection === 'subjects' ||
    collection === 'blocks' ||
    collection === 'dayNotes' ||
    collection === 'settings'
  );
}
