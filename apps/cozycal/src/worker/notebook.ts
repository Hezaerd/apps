import { DurableObject } from 'cloudflare:workers';

import { buildPushPayload } from '@block65/webcrypto-web-push';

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

type StoredRow = { c: string; k: string; v: string | null; u: number; s: number };

/** A device that asked for reminders, as its browser describes it. */
export interface PushDevice {
  endpoint: string;
  p256dh: string;
  auth: string;
}

type StoredDevice = PushDevice & Record<string, SqlStorageValue>;

/** Collections whose changes can move a reminder. */
const REMINDING = new Set(['blocks', 'sessions', 'subjects']);

/** Push services ask who is sending. A web address is enough; no personal contact is shared. */
const SENDER = 'https://cozycal.hezaerd.com';

/**
 * One notebook per person: the server-side source of truth their devices sync against.
 * Rows are opaque JSON; the notebook only orders changes and keeps the newest version of each row.
 */
export class Notebook extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.storage.sql.exec(`
      CREATE TABLE IF NOT EXISTS rows (
        c TEXT NOT NULL,
        k TEXT NOT NULL,
        v TEXT,
        u INTEGER NOT NULL,
        s INTEGER NOT NULL,
        PRIMARY KEY (c, k)
      );
      CREATE UNIQUE INDEX IF NOT EXISTS rows_by_seq ON rows (s);
      CREATE TABLE IF NOT EXISTS devices (
        endpoint TEXT PRIMARY KEY,
        p256dh TEXT NOT NULL,
        auth TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS facts (k TEXT PRIMARY KEY, v TEXT NOT NULL);
    `);
  }

  // ---------- Reminders ----------

  /** Registers a device for reminders and greets it, which also proves that sending works. */
  async addDevice(device: PushDevice, timeZone: string): Promise<void> {
    this.ctx.storage.sql.exec(
      'INSERT OR REPLACE INTO devices (endpoint, p256dh, auth) VALUES (?, ?, ?)',
      device.endpoint,
      device.p256dh,
      device.auth,
    );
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
    this.ctx.storage.sql.exec('DELETE FROM devices WHERE endpoint = ?', endpoint);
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
    const devices = this.devices();
    await Promise.all(
      due.flatMap((reminder) => devices.map((device) => this.deliver(device, reminder))),
    );
    await this.planAlarm();
  }

  private fact(key: string): string | null {
    const row = this.ctx.storage.sql
      .exec<{ v: string }>('SELECT v FROM facts WHERE k = ?', key)
      .toArray()[0];
    return row?.v ?? null;
  }

  private setFact(key: string, value: string): void {
    this.ctx.storage.sql.exec('INSERT OR REPLACE INTO facts (k, v) VALUES (?, ?)', key, value);
  }

  private devices(): PushDevice[] {
    return this.ctx.storage.sql
      .exec<StoredDevice>('SELECT endpoint, p256dh, auth FROM devices')
      .toArray();
  }

  /** The live rows of one collection. */
  private stored<T>(collection: string): T[] {
    return this.ctx.storage.sql
      .exec<{ v: string }>('SELECT v FROM rows WHERE c = ? AND v IS NOT NULL', collection)
      .toArray()
      .map((row) => JSON.parse(row.v) as T);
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
        this.ctx.storage.sql.exec('DELETE FROM devices WHERE endpoint = ?', device.endpoint);
      } else if (!response.ok) {
        console.error('push refused', response.status, await response.text());
      }
    } catch (error) {
      console.error('push failed', error);
    }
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
      const page = this.ctx.storage.sql
        .exec<StoredRow>(
          'SELECT c, k, v, u, s FROM rows WHERE s > ? ORDER BY s LIMIT ?',
          from,
          PULL_PAGE,
        )
        .toArray();
      const more = page.length === PULL_PAGE;
      from = page.at(-1)?.s ?? from;
      this.send(socket, { t: 'rows', rows: page.map(toServerRow), cursor: from, more });
      if (!more) return;
    }
  }

  private acceptPush(sender: WebSocket, id: number, rows: SyncRow[]): void {
    const sql = this.ctx.storage.sql;
    const accepted: ServerRow[] = [];
    const newer: ServerRow[] = [];

    this.ctx.storage.transactionSync(() => {
      let seq = sql.exec<{ s: number }>('SELECT COALESCE(MAX(s), 0) AS s FROM rows').one().s;
      for (const row of rows) {
        const stored = sql
          .exec<StoredRow>('SELECT c, k, v, u, s FROM rows WHERE c = ? AND k = ?', row.c, row.k)
          .toArray()[0];
        if (stored && stored.u > row.u) {
          newer.push(toServerRow(stored));
          continue;
        }
        seq += 1;
        const value = row.v === null ? null : JSON.stringify(row.v);
        sql.exec(
          'INSERT OR REPLACE INTO rows (c, k, v, u, s) VALUES (?, ?, ?, ?, ?)',
          row.c,
          row.k,
          value,
          row.u,
          seq,
        );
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
    const update: ServerMessage = { t: 'rows', rows: accepted, cursor: last.s, more: false };
    for (const socket of this.ctx.getWebSockets()) {
      if (socket !== sender) this.send(socket, update);
    }
  }
}

function toServerRow(stored: StoredRow): ServerRow {
  return {
    c: stored.c,
    k: stored.k,
    v: stored.v === null ? null : (JSON.parse(stored.v) as Record<string, unknown>),
    u: stored.u,
    s: stored.s,
  };
}
