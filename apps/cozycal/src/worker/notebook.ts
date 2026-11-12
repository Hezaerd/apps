import { DurableObject } from 'cloudflare:workers';

import { buildPushPayload } from '@block65/webcrypto-web-push';
import { and, eq, gt, isNotNull, max } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/durable-sqlite';
import type { DrizzleSqliteDODatabase } from 'drizzle-orm/durable-sqlite';
import { migrate } from 'drizzle-orm/durable-sqlite/migrator';

import migrations from '../../migrations/notebook/migrations.js';
import { buildCalendar } from '../shared/calendar.ts';
import { PULL_PAGE } from '../shared/protocol.ts';
import type { ClientMessage, ServerMessage, ServerRow, SyncRow } from '../shared/protocol.ts';
import {
  blockReminder,
  dueReminders,
  nextReminderAt,
  sessionReminder,
} from '../shared/reminders.ts';
import type { PlannedBlock, Reminder, RunningSession } from '../shared/reminders.ts';
import { devices, facts, rows } from './notebookSchema.ts';

/** Kept on each sync socket, so it survives hibernation. */
interface SocketState {
  /** Its hello has been answered, so it may receive live updates. */
  caughtUp: boolean;
}

/** A device that asked for reminders, as its browser describes it. */
export type PushDevice = typeof devices.$inferSelect;

/** Collections whose changes can move a reminder. */
const REMINDING = new Set(['blocks', 'sessions', 'subjects']);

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
    const due = dueReminders(this.reminders(), Number(this.fact('lastSent') ?? now), now);
    this.setFact('lastSent', String(now));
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
    const fromSessions = this.stored<RunningSession>('sessions').map(sessionReminder);
    return [...fromBlocks, ...fromSessions].filter((reminder) => reminder !== null);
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
      if (message.rows.some((row) => REMINDING.has(row.c))) this.ctx.waitUntil(this.planAlarm());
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
        .select()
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
          .select()
          .from(rows)
          .where(and(eq(rows.c, row.c), eq(rows.k, row.k)))
          .get();
        if (stored && stored.u > row.u) {
          newer.push(stored);
          continue;
        }
        seq += 1;
        tx.insert(rows)
          .values({ ...row, s: seq })
          .onConflictDoUpdate({ target: [rows.c, rows.k], set: { v: row.v, u: row.u, s: seq } })
          .run();
        accepted.push({ ...row, s: seq });
      }
    });

    const first = accepted[0];
    const last = accepted.at(-1);
    this.send(sender, {
      t: 'ack',
      id,
      range: first && last ? { from: first.s, to: last.s } : null,
      newer,
    });

    if (!last) return;
    // A device takes the cursor of a live update as its own. Before its catch-up it lacks rows
    // below that cursor, and would skip them for good after a reconnect.
    const update: ServerMessage = { t: 'rows', rows: accepted, cursor: last.s, more: false };
    for (const socket of this.ctx.getWebSockets()) {
      const state = socket.deserializeAttachment() as SocketState | null;
      if (socket !== sender && state?.caughtUp) this.send(socket, update);
    }
  }
}
