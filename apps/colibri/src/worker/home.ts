import { DurableObject } from 'cloudflare:workers';

import { buildPushPayload } from '@block65/webcrypto-web-push';
import { and, eq, gt, isNotNull, max, min, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/durable-sqlite';
import type { DrizzleSqliteDODatabase } from 'drizzle-orm/durable-sqlite';
import { migrate } from 'drizzle-orm/durable-sqlite/migrator';

import migrations from '../../migrations/home/migrations.js';
import { assignmentPushes } from '../shared/assignments.ts';
import { doneForYouPushes } from '../shared/doneForYou.ts';
import {
  classifyGroceryEdit,
  groceryDigestDue,
  groceryDigestPush,
} from '../shared/groceryDigest.ts';
import type { GroceryChange } from '../shared/groceryDigest.ts';
import { rowKey } from '../shared/notificationChange.ts';
import type { Delivery, Notifier } from '../shared/notificationChange.ts';
import { decideNudge } from '../shared/nudges.ts';
import type { NudgeRefusal } from '../shared/nudges.ts';
import { byKey } from '../shared/plan.ts';
import { PULL_PAGE, clientMessageSchema } from '@hezaerd/sync/protocol';
import type { ServerMessage, ServerRow, SyncRow } from '@hezaerd/sync/protocol';
import { choreSchema, memberIdSchema } from '../shared/records.ts';
import type {
  Chore,
  Claim,
  CollectionName,
  Completion,
  Grocery,
  Member,
  MemberId,
  Nudge,
  Override,
} from '../shared/records.ts';
import { DEFAULT_ZONE, planReminders } from '../shared/reminders.ts';
import type { Push, ReminderHousehold } from '../shared/reminders.ts';
import { tripStartedPushes } from '../shared/tripStarted.ts';
import { devices, facts, groceryEdits, rows } from './homeSchema.ts';
import { cleaned, refusalOf, refusedReply } from './rowPolicy.ts';

/** Set by the Worker after it checks the session. A client's own copy never reaches here. */
export const MEMBER_HEADER = 'X-Colibri-Member';

/** A browser's push subscription, as it describes itself. */
export type PushDevice = Pick<typeof devices.$inferSelect, 'endpoint' | 'p256dh' | 'auth'>;

export type NudgeResult = { ok: true; nudge: Nudge } | ({ ok: false } & NudgeRefusal);

export interface AgentSnapshot {
  household: ReminderHousehold;
  groceries: Grocery[];
  claims: Claim[];
  timeZone: string;
}

const ALARM_CHANGES = new Set<string>([
  'members',
  'chores',
  'overrides',
  'completions',
  'groceries',
  'claims',
]);

const NOTIFIERS: readonly Notifier[] = [assignmentPushes, tripStartedPushes, doneForYouPushes];
const NOTIFYING = new Set<string>(['chores', 'claims', 'completions']);

/** Push services ask who is sending. A web address is enough; no personal contact is shared. */
const SENDER = 'https://colibri.hezaerd.com';

/** Sent when a device turns notifications on, which also proves that sending works. */
const GREETING: Push = {
  title: 'Notifications activées',
  body: 'Tes rappels de corvées arriveront sur cet appareil.',
  url: '/',
};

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

  /**
   * Takes a member out of the household: their name leaves every device, their turns pass to the
   * others, their devices stop getting notifications and their open sockets close. Their
   * completions and swaps stay, as history. Repeating it changes nothing.
   */
  async removeMember(memberId: MemberId): Promise<void> {
    const now = Date.now();
    const changes: SyncRow[] = [];
    const member = this.storedRow('members', memberId);
    if (member?.v)
      changes.push({ c: 'members', k: memberId, v: null, u: Math.max(now, member.u + 1) });
    for (const row of this.liveRows('chores')) {
      const chore = choreSchema.safeParse(row.v);
      if (!chore.success) continue;
      const rotation = chore.data.rotation.filter((id) => id !== memberId);
      if (rotation.length === chore.data.rotation.length) continue;
      changes.push({
        c: 'chores',
        k: row.k,
        v: { ...row.v, rotation },
        u: Math.max(now, row.u + 1),
      });
    }
    this.commit(changes, null, null);

    this.db.delete(devices).where(eq(devices.memberId, memberId)).run();
    for (const socket of this.ctx.getWebSockets()) {
      const state = socket.deserializeAttachment() as SocketState | null;
      if (state?.memberId === memberId) socket.close(1008, 'Removed from the household');
    }
    await this.planAlarm();
  }

  /** Turns notifications on for a browser. An endpoint another member had moves to this one. */
  async subscribe(device: PushDevice, memberId: MemberId): Promise<void> {
    this.db
      .insert(devices)
      .values({ ...device, memberId, createdAt: Date.now() })
      .onConflictDoUpdate({
        target: devices.endpoint,
        set: { p256dh: device.p256dh, auth: device.auth, memberId },
      })
      .run();
    if (this.fact('lastSent') === null) this.setFact('lastSent', String(Date.now()));
    await this.deliver(device, GREETING);
    await this.planAlarm();
  }

  async unsubscribe(endpoint: string, memberId: MemberId): Promise<void> {
    this.db
      .delete(devices)
      .where(and(eq(devices.endpoint, endpoint), eq(devices.memberId, memberId)))
      .run();
    await this.planAlarm();
  }

  /**
   * Sends `from`'s « Relancer » to whoever holds the occurrence. The decision and its row are made
   * before the first await, so two taps at once cannot both pass the cooldown.
   */
  async nudge(key: string, from: MemberId): Promise<NudgeResult> {
    const now = Date.now();
    const decision = decideNudge(this.household(), {
      key,
      from,
      now,
      timeZone: this.timeZone(),
      reachable: new Set(this.devices().map((device) => device.memberId)),
      last: this.storedRow('nudges', key)?.v as Nudge | undefined,
    });
    if (!decision.ok) return decision;
    const { nudge, push } = decision;
    const stored = this.storedRow('nudges', nudge.key);
    this.commit(
      [{ c: 'nudges', k: nudge.key, v: nudge, u: Math.max(now, (stored?.u ?? 0) + 1) }],
      null,
      null,
    );
    await Promise.all(this.devicesOf(nudge.to).map((device) => this.deliver(device, push)));
    return { ok: true, nudge };
  }

  /** The zone this household's reminders, quiet hours and « today » follow. */
  getTimeZone(): string {
    return this.timeZone();
  }

  /** The zone that reminders and quiet hours follow. Devices never send theirs. */
  async setTimeZone(timeZone: string): Promise<void> {
    this.setFact('timeZone', timeZone);
    await this.planAlarm();
  }

  override async alarm(): Promise<void> {
    const now = Date.now();
    const home = this.household();
    const timeZone = this.timeZone();
    const haveDevices = this.devices().length > 0;
    const due = haveDevices ? planReminders(home, timeZone, now, this.lastSent(now)).due : [];
    const digests = this.flushGroceries(home.members, now, timeZone);
    if (haveDevices) this.setFact('lastSent', String(now));
    await this.deliverPushes([
      ...due.map((reminder) => ({ to: reminder.to, push: reminder })),
      ...digests,
    ]);
    await this.planAlarm();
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
    const { accepted, refused, newer } = this.writeRows(memberId, incoming, sender);
    const first = accepted[0];
    const last = accepted.at(-1);
    this.send(sender, {
      t: 'ack',
      id,
      range: first && last ? { from: first.s, to: last.s } : null,
      newer: [...refused, ...newer],
    });
  }

  writeAs(
    memberId: MemberId,
    writes: Omit<SyncRow, 'u'>[],
  ): {
    accepted: ServerRow[];
    refused: ServerRow[];
  } {
    const now = Date.now();
    const incoming = writes.map((row) => ({
      ...row,
      u: Math.max(now, (this.storedRow(row.c, row.k)?.u ?? 0) + 1),
    }));
    const { accepted, refused } = this.writeRows(memberId, incoming, null);
    return { accepted, refused };
  }

  snapshot(): AgentSnapshot {
    return {
      household: this.household(),
      groceries: this.live<Grocery>('groceries'),
      claims: this.live<Claim>('claims'),
      timeZone: this.timeZone(),
    };
  }

  private writeRows(memberId: MemberId, incoming: SyncRow[], sender: WebSocket | null) {
    const allowed: SyncRow[] = [];
    const refused: ServerRow[] = [];
    for (const row of incoming) {
      const reason = refusalOf(row, memberId);
      if (reason === null) allowed.push(cleaned(row));
      else {
        console.warn('row refused', reason, memberId, row.c, row.k);
        refused.push(refusedReply(row, this.storedRow(row.c, row.k)));
      }
    }

    const before = new Map<string, SyncRow['v']>();
    for (const row of allowed) {
      const key = rowKey(row);
      if (!before.has(key)) before.set(key, this.storedRow(row.c, row.k)?.v ?? null);
    }
    const touchesClaims = allowed.some((row) => row.c === 'claims');
    const hadClaims = touchesClaims && this.live<Claim>('claims').length > 0;

    const { accepted, newer } = this.commit(allowed, sender, memberId);
    if (accepted.some((row) => NOTIFYING.has(row.c))) {
      const trip = accepted.some((row) => row.c === 'claims')
        ? {
            hadClaims,
            holders: new Set(
              this.liveRows('claims')
                .toSorted((a, b) => a.s - b.s)
                .map(({ v }) => (v as Claim).by),
            ),
          }
        : null;
      const change = {
        home: this.household(),
        rows: accepted,
        before,
        memberId,
        trip,
        now: Date.now(),
        timeZone: this.timeZone(),
      };
      this.ctx.waitUntil(this.deliverPushes(NOTIFIERS.flatMap((notify) => notify(change))));
    }

    return { accepted, refused, newer };
  }

  private async deliverPushes(deliveries: readonly Delivery[]): Promise<void> {
    await Promise.all(
      deliveries.flatMap(({ to, push }) =>
        this.devicesOf(to).map((device) => this.deliver(device, push)),
      ),
    );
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

  private timeZone(): string {
    return this.fact('timeZone') ?? DEFAULT_ZONE;
  }

  private lastSent(now: number): number {
    return Number(this.fact('lastSent') ?? now);
  }

  private devices() {
    return this.db.select().from(devices).all();
  }

  private devicesOf(memberId: MemberId) {
    return this.db.select().from(devices).where(eq(devices.memberId, memberId)).all();
  }

  /** The live rows of one collection, which the row policy checked on the way in. */
  private live<T>(collection: CollectionName): T[] {
    return this.db
      .select({ v: rows.v })
      .from(rows)
      .where(and(eq(rows.c, collection), isNotNull(rows.v)))
      .all()
      .map((row) => row.v as T);
  }

  private liveRows(collection: CollectionName): (ServerRow & { v: Record<string, unknown> })[] {
    return this.db
      .select(wireColumns)
      .from(rows)
      .where(and(eq(rows.c, collection), isNotNull(rows.v)))
      .all() as (ServerRow & { v: Record<string, unknown> })[];
  }

  private household(): ReminderHousehold {
    return {
      members: this.live<Member>('members'),
      chores: this.live<Chore>('chores').map((row) => choreSchema.parse(row)),
      overrides: byKey(this.live<Override>('overrides')),
      completions: byKey(this.live<Completion>('completions')),
    };
  }

  private groceryDue(now: number, timeZone: string): number | null {
    const window = this.db
      .select({
        firstAt: min(groceryEdits.firstAt),
        lastAt: max(groceryEdits.lastAt),
      })
      .from(groceryEdits)
      .get();
    if (window?.firstAt == null || window.lastAt == null) return null;

    const tripActive = this.live<Claim>('claims').length > 0;
    return groceryDigestDue(
      { firstAt: window.firstAt, lastAt: window.lastAt },
      tripActive,
      now,
      timeZone,
    );
  }

  private flushGroceries(members: readonly Member[], now: number, timeZone: string): Delivery[] {
    const due = this.groceryDue(now, timeZone);
    if (due === null || due > now) return [];

    return this.db.transaction((tx) => {
      const edits = tx
        .select({
          groceryId: groceryEdits.groceryId,
          author: groceryEdits.author,
          before: groceryEdits.before,
          after: rows.v,
        })
        .from(groceryEdits)
        .leftJoin(rows, and(eq(rows.c, 'groceries'), eq(rows.k, groceryEdits.groceryId)))
        .orderBy(groceryEdits.firstAt, sql`${groceryEdits}.rowid`)
        .all();
      tx.delete(groceryEdits).run();

      const items = new Map<string, { change: GroceryChange; authors: MemberId[] }>();
      const authorOrder = new Set<MemberId>();
      for (const { groceryId, author, before, after } of edits) {
        authorOrder.add(author);
        const item = items.get(groceryId);
        if (item) item.authors.push(author);
        else
          items.set(groceryId, {
            change: { before, after: after as Grocery | null },
            authors: [author],
          });
      }

      const changedItems = [...items.values()].filter(({ change }) => classifyGroceryEdit(change));
      const names = new Map(members.map(({ id, name }) => [id, name]));
      const authorsByFirstEdit = [...authorOrder];
      return members.flatMap(({ id }) => {
        const changes: GroceryChange[] = [];
        const authors = new Set<MemberId>();
        for (const { change, authors: editors } of changedItems) {
          const others = editors.filter((author) => author !== id);
          if (others.length === 0) continue;
          changes.push(change);
          for (const author of others) authors.add(author);
        }
        const authorNames = authorsByFirstEdit
          .filter((author) => authors.has(author))
          .map((author) => names.get(author) ?? "Quelqu'un");
        const push = groceryDigestPush(authorNames, changes);
        return push ? [{ to: id, push }] : [];
      });
    });
  }

  private async planAlarm(): Promise<void> {
    const now = Date.now();
    const timeZone = this.timeZone();
    const reminder =
      this.devices().length > 0
        ? planReminders(this.household(), timeZone, now, this.lastSent(now)).next
        : null;
    const next = Math.min(this.groceryDue(now, timeZone) ?? Infinity, reminder ?? Infinity);
    if (next === Infinity) await this.ctx.storage.deleteAlarm();
    else await this.ctx.storage.setAlarm(Math.max(next, now));
  }

  private async deliver(device: PushDevice, push: Push): Promise<void> {
    try {
      const payload = await buildPushPayload(
        {
          data: JSON.stringify({ title: push.title, body: push.body, url: push.url }),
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
   * `sender`, which gets an ack instead. `by` is null for writes without a member.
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
        if (row.c === 'groceries' && by !== null) {
          const before = (stored?.v ?? null) as Grocery | null;
          if (before?.status === 'cart' || row.v?.status === 'cart') {
            tx.delete(groceryEdits).where(eq(groceryEdits.groceryId, row.k)).run();
          } else {
            tx.insert(groceryEdits)
              .values({ author: by, groceryId: row.k, before, firstAt: now, lastAt: now })
              .onConflictDoUpdate({
                target: [groceryEdits.author, groceryEdits.groceryId],
                set: { lastAt: now },
              })
              .run();
          }
        }
        accepted.push({ c: row.c, k: row.k, v: row.v, u, s: seq });
      }
    });

    const last = accepted.at(-1);
    if (!last) return { accepted, newer };
    if (accepted.some((row) => ALARM_CHANGES.has(row.c))) this.ctx.waitUntil(this.planAlarm());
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

/** A device clock this far ahead of the server cannot win against every later edit. */
const MAX_CLOCK_LEAD_MS = 5 * 60_000;

const wireColumns = { c: rows.c, k: rows.k, v: rows.v, u: rows.u, s: rows.s };
