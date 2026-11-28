import assert from 'node:assert/strict';
import { createDecipheriv, createECDH, hkdfSync } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { registerHooks, stripTypeScriptTypes } from 'node:module';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import type { TestContext } from 'node:test';

import { finishTrip } from '../shared/groceries.ts';
import { memberIdSchema } from '../shared/records.ts';
import type { Chore, Grocery, MemberId } from '../shared/records.ts';
import type { Home as HomeClass } from './home.ts';

const laura = memberIdSchema.parse('laura');
const jules = memberIdSchema.parse('jules');
const leo = memberIdSchema.parse('moi');

const table: Chore = {
  id: 'table',
  turns: 'each',
  title: 'Mettre la table',
  emoji: '🍴',
  days: [0, 1, 2, 3, 4, 5, 6],
  start: '2026-11-02' as Chore['start'],
  rotation: [leo, jules, laura],
  times: ['19:30'],
  remind: true,
  archived: false,
};
const today = 'table:2026-11-16';
const tomorrow = 'table:2026-11-17';
const reminderAt = Date.parse('2026-11-16T23:30:00Z');
const tomorrowAt = Date.parse('2026-11-17T23:30:00Z');
const tablePayload = {
  title: '🍴 Mettre la table',
  body: "C'est ton tour · 19:30",
  url: '/?open=table%3A2026-11-16',
};
const minute = 60_000;
const milk: Grocery = { id: 'lait', name: 'Lait', aisle: 'frais', status: 'needed', by: laura };
const butter: Grocery = { ...milk, id: 'beurre', name: 'Beurre' };
const grocery = (v: Grocery) => ({ c: 'groceries', k: v.id, v });
const digest = (body: string) => ({ title: '🛒 Liste de courses', body, url: '/courses' });

async function loadHome(): Promise<typeof HomeClass> {
  const hooks = registerHooks({
    resolve(specifier, context, next) {
      if (specifier === 'cloudflare:workers')
        return {
          url: 'data:text/javascript,export class DurableObject { constructor(ctx, env) { this.ctx = ctx; this.env = env; } }',
          shortCircuit: true,
        };
      return next(specifier, context);
    },
    load(url, context, next) {
      if (url.endsWith('/worker/home.ts'))
        return {
          format: 'module',
          source: stripTypeScriptTypes(readFileSync(new URL(url), 'utf8'), { mode: 'transform' }),
          shortCircuit: true,
        };
      if (url.endsWith('.sql'))
        return {
          format: 'module',
          source: `export default ${JSON.stringify(readFileSync(new URL(url), 'utf8'))}`,
          shortCircuit: true,
        };
      if (url.endsWith('/meta/_journal.json'))
        return {
          format: 'module',
          source: `export default ${readFileSync(new URL(url), 'utf8')}`,
          shortCircuit: true,
        };
      return next(url, context);
    },
  });
  const { Home } = await import('./home.ts');
  hooks.deregister();
  return Home;
}

const Home = await loadHome();

/** A browser on the other side of a push service, which can read what it is sent. */
function receiver(endpoint: string) {
  const ecdh = createECDH('prime256v1');
  ecdh.generateKeys();
  const auth = Buffer.alloc(16, endpoint.length);
  return {
    device: {
      endpoint,
      p256dh: ecdh.getPublicKey().toString('base64url'),
      auth: auth.toString('base64url'),
    },
    decrypt(encrypted: Buffer): unknown {
      const salt = encrypted.subarray(0, 16);
      const keyLength = encrypted[20]!;
      const key = encrypted.subarray(21, 21 + keyLength);
      const ikm = hkdfSync(
        'sha256',
        ecdh.computeSecret(key),
        auth,
        Buffer.concat([Buffer.from('WebPush: info\0'), ecdh.getPublicKey(), key]),
        32,
      );
      const cek = hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16);
      const nonce = hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0'), 12);
      const cipher = createDecipheriv('aes-128-gcm', Buffer.from(cek), Buffer.from(nonce));
      cipher.setAuthTag(encrypted.subarray(-16));
      const plain = Buffer.concat([
        cipher.update(encrypted.subarray(21 + keyLength, -16)),
        cipher.final(),
      ]);
      return JSON.parse(plain.subarray(0, plain.lastIndexOf(2)).toString());
    },
  };
}

type Receiver = ReturnType<typeof receiver>;

async function household(t: TestContext, start: number) {
  let now = start;
  t.mock.method(Date, 'now', () => now);

  const receivers = new Map<string, Receiver>();
  const statuses = new Map<string, number>();
  const received: { endpoint: string; payload: unknown }[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    const target = receivers.get(url);
    assert.ok(target, `pushes go only to subscribed endpoints, not ${url}`);
    const body = Buffer.from(await new Response(init.body).arrayBuffer());
    received.push({ endpoint: url, payload: target.decrypt(body) });
    return new Response(null, { status: statuses.get(url) ?? 201 });
  });

  const db = new DatabaseSync(':memory:');
  let alarm: number | null = null;
  const pending: Promise<unknown>[] = [];
  const live: unknown[] = [];
  const socket = {
    deserializeAttachment: () => ({ caughtUp: true, memberId: laura }),
    serializeAttachment() {},
    send: (message: string) => live.push(JSON.parse(message)),
    close() {},
  };
  const sockets: unknown[] = [socket];
  let ready: Promise<unknown> | undefined;
  const ctx = {
    storage: {
      async setAlarm(at: number) {
        alarm = at;
      },
      async deleteAlarm() {
        alarm = null;
      },
      sql: {
        exec(query: string, ...params: (string | number | null)[]) {
          const values = db.prepare(query).all(...params);
          const arrays = values.map((value) => Object.values(value));
          return { toArray: () => values, raw: () => ({ toArray: () => arrays }) };
        },
      },
      transactionSync: <T>(run: () => T): T => run(),
    },
    waitUntil: (work: Promise<unknown>) => pending.push(work),
    blockConcurrencyWhile(run: () => Promise<unknown>) {
      ready = run();
    },
    getWebSockets: () => sockets,
  };
  const vapid = createECDH('prime256v1');
  vapid.generateKeys();
  const home = new Home(
    ctx as unknown as DurableObjectState,
    {
      VAPID_PUBLIC_KEY: vapid.getPublicKey().toString('base64url'),
      VAPID_PRIVATE_KEY: vapid.getPrivateKey().toString('base64url'),
    } as Env,
  );
  await ready;
  for (const [id, name, color] of [
    [laura, 'Laura', 'rose'],
    [jules, 'Jules', 'ciel'],
    [leo, 'Moi', 'menthe'],
  ] as const)
    home.upsertMember({ id, name, color });

  let pushId = 0;
  const h = {
    home,
    db,
    received,
    live,
    statuses,
    alarm: () => alarm,
    at(instant: number) {
      now = instant;
    },
    settle: () => Promise.all(pending.splice(0)),
    /** Writes rows as `member`'s device would, through the sync socket. */
    async sync(member: MemberId, rows: { c: string; k: string; v: unknown; u?: number }[]) {
      pushId += 1;
      const sender = {
        ...socket,
        deserializeAttachment: () => ({ caughtUp: true, memberId: member }),
      };
      home.webSocketMessage(
        sender as unknown as WebSocket,
        JSON.stringify({ t: 'push', id: pushId, rows: rows.map((row) => ({ u: now, ...row })) }),
      );
      await h.settle();
    },
    async subscribe(member: MemberId, endpoint: string) {
      const target = receivers.get(endpoint) ?? receiver(endpoint);
      receivers.set(endpoint, target);
      await home.subscribe(target.device, member);
      received.length = 0;
    },
    stored(c: string, k: string): unknown {
      const row = db.prepare('select v from rows where c = ? and k = ?').get(c, k) as
        | { v: string | null }
        | undefined;
      return row?.v == null ? null : JSON.parse(row.v);
    },
    owners: () =>
      db
        .prepare('select endpoint, member_id as member from devices order by endpoint')
        .all()
        .map((row) => `${row.endpoint} ${row.member}`),
    sentTo: () => received.map((push) => push.endpoint).toSorted(),
    /** Opens a caught-up sync socket for `member`, which records how the server closed it. */
    socketOf(member: MemberId) {
      const opened = {
        ...socket,
        closed: null as [number, string] | null,
        deserializeAttachment: () => ({ caughtUp: true, memberId: member }),
        close(code: number, reason: string) {
          opened.closed = [code, reason];
        },
      };
      sockets.push(opened);
      return opened;
    },
  };
  t.after(() => db.close());
  await h.sync(laura, [{ c: 'chores', k: table.id, v: table }]);
  return h;
}

test('a due reminder goes only to the assignee’s devices, and only once', async (t) => {
  const h = await household(t, Date.parse('2026-11-16T22:00:00Z'));
  await h.subscribe(laura, 'https://push.test/laura-phone');
  await h.subscribe(laura, 'https://push.test/laura-ipad');
  await h.subscribe(jules, 'https://push.test/jules-phone');
  assert.equal(h.alarm(), reminderAt, 'the alarm waits for 19:30 utc-4');

  h.at(reminderAt);
  await h.home.alarm();
  assert.deepEqual(
    h.received.toSorted((a, b) => a.endpoint.localeCompare(b.endpoint)),
    [
      { endpoint: 'https://push.test/laura-ipad', payload: tablePayload },
      { endpoint: 'https://push.test/laura-phone', payload: tablePayload },
    ],
  );
  assert.equal(h.alarm(), tomorrowAt);
  await h.home.alarm();
  assert.equal(h.received.length, 2, 'a second wake sends nothing again');
});

test('the reminder follows a swap and stops once someone ticks it', async (t) => {
  const h = await household(t, Date.parse('2026-11-16T22:00:00Z'));
  await h.subscribe(laura, 'https://push.test/laura-phone');
  await h.subscribe(jules, 'https://push.test/jules-phone');
  await h.sync(leo, [{ c: 'overrides', k: today, v: { key: today, assignee: jules, by: leo } }]);
  h.at(reminderAt);
  await h.home.alarm();
  assert.deepEqual(h.sentTo(), ['https://push.test/jules-phone']);

  h.at(tomorrowAt - 3_600_000);
  await h.sync(jules, [{ c: 'completions', k: tomorrow, v: { key: tomorrow, by: jules, at: 1 } }]);
  assert.equal(h.alarm(), Date.parse('2026-11-18T23:30:00Z'), 'a tick moves the alarm on');
});

test('accepted chore writes notify the newly assigned members’ devices once', async (t) => {
  const now = Date.parse('2026-11-16T22:00:00Z');
  const h = await household(t, now);
  await h.subscribe(laura, 'https://push.test/laura-phone');
  await h.subscribe(jules, 'https://push.test/jules-phone');
  await h.subscribe(leo, 'https://push.test/leo-phone');
  const chore: Chore = {
    ...table,
    id: 'plants',
    title: 'Arroser les plantes',
    emoji: '🌱',
    rotation: [laura, jules],
  };
  const row = { c: 'chores', k: chore.id, v: chore };
  await h.sync(laura, [row, row]);
  await h.sync(laura, [row]);

  const payload = {
    title: '🌱 Arroser les plantes',
    body: 'Laura te confie cette corvée',
    url: '/corvees',
  };
  assert.deepEqual(h.received, [{ endpoint: 'https://push.test/jules-phone', payload }]);

  const edit = { ...row, v: { ...chore, rotation: [laura, jules, leo] } };
  await h.sync(laura, [{ ...edit, u: now - 1 }]);
  assert.deepEqual(h.sentTo(), ['https://push.test/jules-phone'], 'a rejected edit sends nothing');

  await h.sync(laura, [{ ...edit, u: now + 1 }]);
  assert.deepEqual(h.received, [
    { endpoint: 'https://push.test/jules-phone', payload },
    { endpoint: 'https://push.test/leo-phone', payload },
  ]);
});

test('a new shopping trip reaches only members without a claim', async (t) => {
  const h = await household(t, Date.parse('2026-11-16T22:00:00Z'));
  await h.subscribe(laura, 'https://push.test/laura-phone');
  await h.subscribe(jules, 'https://push.test/jules-phone');
  await h.subscribe(leo, 'https://push.test/leo-phone');
  await h.sync(laura, [
    { c: 'claims', k: 'frais', v: { aisle: 'frais', by: laura } },
    { c: 'claims', k: 'boissons', v: { aisle: 'boissons', by: jules } },
    { c: 'claims', k: 'maison', v: { aisle: 'maison', by: laura } },
  ]);
  await h.sync(leo, [{ c: 'claims', k: 'maison', v: { aisle: 'maison', by: leo } }]);
  assert.deepEqual(h.received, [
    {
      endpoint: 'https://push.test/leo-phone',
      payload: {
        title: '🛒 Laura et Jules font les courses',
        body: 'Ajoute ce qui manque à la liste.',
        url: '/courses',
      },
    },
  ]);
});

test('a completion reaches only the assignee after a swap in the same batch', async (t) => {
  const now = Date.parse('2026-11-16T22:00:00Z');
  const h = await household(t, now);
  await h.subscribe(laura, 'https://push.test/laura-phone');
  await h.subscribe(jules, 'https://push.test/jules-phone');
  await h.subscribe(leo, 'https://push.test/leo-phone');
  const completion = { c: 'completions', k: today, v: { key: today, by: jules, at: now } };
  await h.sync(jules, [
    completion,
    { c: 'overrides', k: today, v: { key: today, assignee: leo, by: jules } },
  ]);
  await h.sync(jules, [completion]);
  assert.deepEqual(h.received, [
    {
      endpoint: 'https://push.test/leo-phone',
      payload: { ...tablePayload, body: "Jules l'a fait à ta place" },
    },
  ]);
});

test('grocery changes wait for idle and send the first-edit order only once', async (t) => {
  const start = Date.parse('2026-11-16T22:00:00Z');
  const h = await household(t, start);
  await h.subscribe(laura, 'https://push.test/laura-phone');
  await h.subscribe(jules, 'https://push.test/jules-phone');
  await h.subscribe(leo, 'https://push.test/leo-phone');
  await h.sync(laura, [grocery(milk), grocery(butter)]);
  assert.equal(h.alarm(), start + 5 * minute);

  h.at(start + 2 * minute);
  await h.sync(laura, [grocery({ ...milk, qty: '2 L' })]);
  const due = start + 7 * minute;
  assert.equal(h.alarm(), due);
  h.at(due - 1);
  await h.home.alarm();
  assert.deepEqual(h.received, []);

  h.at(due);
  await h.home.alarm();
  assert.deepEqual(h.sentTo(), ['https://push.test/jules-phone', 'https://push.test/leo-phone']);
  for (const { payload } of h.received) {
    assert.deepEqual(payload, digest('Laura a ajouté Lait et Beurre'));
  }
  assert.equal(h.alarm(), reminderAt);
  await h.home.alarm();
  assert.equal(h.received.length, 2);
});

test('a later edit moves the household digest and one alarm sends each member their own summary', async (t) => {
  const start = Date.parse('2026-11-16T22:00:00Z');
  const h = await household(t, start);
  const lauraEndpoint = 'https://push.test/laura-phone';
  const julesEndpoint = 'https://push.test/jules-phone';
  const moiEndpoint = 'https://push.test/leo-phone';
  await h.subscribe(laura, lauraEndpoint);
  await h.subscribe(jules, julesEndpoint);
  await h.subscribe(leo, moiEndpoint);
  await h.sync(laura, [grocery({ ...milk, id: 'oeufs', name: 'Œufs' })]);
  assert.equal(h.alarm(), start + 5 * minute);

  h.at(start + 2 * minute);
  await h.sync(jules, [grocery({ ...milk, by: jules })]);
  const due = start + 7 * minute;
  assert.equal(h.alarm(), due);
  h.at(start + 5 * minute);
  await h.home.alarm();
  assert.deepEqual(h.received, []);

  h.at(due);
  await h.home.alarm();
  assert.deepEqual(
    h.received.toSorted((a, b) => a.endpoint.localeCompare(b.endpoint)),
    [
      { endpoint: julesEndpoint, payload: digest('Laura a ajouté Œufs') },
      { endpoint: lauraEndpoint, payload: digest('Jules a ajouté Lait') },
      { endpoint: moiEndpoint, payload: digest('Laura et Jules ont ajouté Œufs et Lait') },
    ],
  );
  assert.equal(h.alarm(), reminderAt);
  await h.home.alarm();
  assert.equal(h.received.length, 3);
});

test('the household grocery idle delay cannot run past the earliest edit’s cap', async (t) => {
  const start = Date.parse('2026-11-16T22:00:00Z');
  const h = await household(t, start);
  await h.subscribe(leo, 'https://push.test/leo-phone');
  await h.sync(laura, [grocery(milk)]);
  async function editAt(elapsed: number) {
    h.at(start + elapsed * minute);
    await h.sync(jules, [grocery({ ...milk, qty: `${elapsed} L` })]);
  }
  await editAt(4);
  await editAt(8);
  await editAt(12);
  await editAt(16);
  await editAt(20);
  await editAt(24);
  await editAt(28);
  const at = start + 30 * minute;
  assert.equal(h.alarm(), at);
  h.at(at);
  await h.home.alarm();
  assert.deepEqual(h.received, [
    { endpoint: 'https://push.test/leo-phone', payload: digest('Laura et Jules ont ajouté Lait') },
  ]);
});

test('deletes and quantity edits by different authors share one digest', async (t) => {
  const start = Date.parse('2026-11-16T22:00:00Z');
  const h = await household(t, start);
  await h.sync(laura, [grocery(milk), grocery(butter)]);
  assert.equal(h.alarm(), start + 5 * minute, 'a digest is scheduled even without devices');
  h.at(start + 5 * minute);
  await h.home.alarm();
  assert.equal(h.alarm(), null);

  await h.subscribe(leo, 'https://push.test/leo-phone');
  await h.sync(jules, [grocery({ ...milk, qty: '2 L' })]);
  h.at(start + 7 * minute);
  await h.sync(laura, [{ c: 'groceries', k: butter.id, v: null }]);
  h.at(start + 10 * minute);
  await h.home.alarm();
  assert.deepEqual(h.received, []);
  assert.equal(h.alarm(), start + 12 * minute);
  h.at(start + 12 * minute);
  await h.home.alarm();
  assert.deepEqual(h.received, [
    {
      endpoint: 'https://push.test/leo-phone',
      payload: digest('Jules et Laura ont modifié 2 articles'),
    },
  ]);
});

test('co-edited groceries use the earliest snapshot even for its author’s digest', async (t) => {
  const start = Date.parse('2026-11-16T22:00:00Z');
  const h = await household(t, start);
  const lauraEndpoint = 'https://push.test/laura-phone';
  const moiEndpoint = 'https://push.test/leo-phone';
  await h.subscribe(laura, lauraEndpoint);
  await h.subscribe(leo, moiEndpoint);
  await h.sync(laura, [grocery(milk)]);
  await h.sync(jules, [grocery({ ...milk, qty: '2 L' })]);
  await h.sync(leo, [grocery(butter), { c: 'groceries', k: butter.id, v: null }]);

  h.at(start + 5 * minute);
  await h.home.alarm();
  assert.deepEqual(
    h.received.toSorted((a, b) => a.endpoint.localeCompare(b.endpoint)),
    [
      { endpoint: lauraEndpoint, payload: digest('Jules a ajouté Lait') },
      { endpoint: moiEndpoint, payload: digest('Laura et Jules ont ajouté Lait') },
    ],
  );
});

test('adding and removing a grocery by different authors before the digest cancels it', async (t) => {
  const start = Date.parse('2026-11-16T22:00:00Z');
  const h = await household(t, start);
  await h.subscribe(jules, 'https://push.test/jules-phone');
  await h.subscribe(leo, 'https://push.test/leo-phone');
  await h.sync(laura, [grocery(milk)]);
  h.at(start + minute);
  await h.sync(jules, [{ c: 'groceries', k: milk.id, v: null }]);

  h.at(start + 6 * minute);
  await h.home.alarm();
  assert.deepEqual(h.received, []);
  assert.equal(h.alarm(), reminderAt);
});

test('cart and end-trip moves cancel pending list edits by every author', async (t) => {
  const start = Date.parse('2026-11-16T22:00:00Z');
  const h = await household(t, start);
  await h.subscribe(leo, 'https://push.test/leo-phone');
  await h.sync(laura, [grocery(milk)]);
  await h.sync(jules, [grocery({ ...milk, qty: '2 L' })]);
  const claim = { aisle: milk.aisle, by: leo };
  const cart = { ...milk, qty: '2 L', status: 'cart' } as const;
  await h.sync(leo, [{ c: 'claims', k: claim.aisle, v: claim }, grocery(cart)]);
  const finished = finishTrip([cart], [claim]);
  await h.sync(leo, [
    ...finished.items.map(grocery),
    ...finished.deleteClaims.map((k) => ({ c: 'claims', k, v: null })),
  ]);

  h.at(start + 5 * minute);
  await h.home.alarm();
  assert.deepEqual(h.received, []);
  assert.equal(h.alarm(), reminderAt);
  await h.sync(jules, [grocery(milk)]);
  h.at(start + 10 * minute);
  await h.home.alarm();
  assert.deepEqual(h.received, [
    { endpoint: 'https://push.test/leo-phone', payload: digest('Jules a ajouté Lait') },
  ]);
});

test('claims move the same pending digest between the normal and trip idle delays', async (t) => {
  const start = Date.parse('2026-11-16T22:00:00Z');
  const h = await household(t, start);
  await h.subscribe(jules, 'https://push.test/jules-phone');
  await h.sync(laura, [grocery(milk)]);
  assert.equal(h.alarm(), start + 5 * minute);

  const claim = { c: 'claims', k: 'frais', v: { aisle: 'frais', by: jules } };
  await h.sync(jules, [claim]);
  assert.equal(h.alarm(), start + minute);
  await h.sync(jules, [{ ...claim, v: null }]);
  assert.equal(h.alarm(), start + 5 * minute);
  await h.sync(jules, [claim]);
  h.at(start + minute);
  await h.home.alarm();
  assert.deepEqual(h.received, [
    { endpoint: 'https://push.test/jules-phone', payload: digest('Laura a ajouté Lait') },
  ]);
});

test('a grocery digest due in quiet hours waits until 07:00 in the household zone', async (t) => {
  const h = await household(t, Date.parse('2026-11-17T02:57:00Z'));
  await h.home.setTimeZone('America/New_York');
  await h.subscribe(jules, 'https://push.test/jules-phone');
  await h.sync(laura, [grocery(milk)]);

  const morning = Date.parse('2026-11-17T12:00:00Z');
  assert.equal(h.alarm(), morning);
  h.at(morning - 1);
  await h.home.alarm();
  assert.deepEqual(h.received, []);
  assert.equal(h.alarm(), morning);
  h.at(morning);
  await h.home.alarm();
  assert.deepEqual(h.received, [
    { endpoint: 'https://push.test/jules-phone', payload: digest('Laura a ajouté Lait') },
  ]);
});

test('agent writes beat a future device timestamp and reach caught-up sockets', async (t) => {
  const now = Date.parse('2026-11-16T22:00:00Z');
  const h = await household(t, now);
  await h.sync(laura, [{ ...grocery(milk), u: now + minute }]);
  h.live.length = 0;

  const moved = { ...milk, status: 'cart' as const, by: leo };
  const { accepted, refused } = h.home.writeAs(leo, [grocery(moved)]);
  assert.deepEqual(refused, []);
  assert.equal(accepted[0]?.u, now + minute + 1);
  assert.deepEqual(h.home.snapshot().groceries, [moved]);
  assert.deepEqual(h.live, [{ t: 'rows', rows: accepted, cursor: accepted[0]?.s, more: false }]);
  await h.settle();
});

test('agent writes refuse a forged completion author', async (t) => {
  const now = Date.parse('2026-11-16T22:00:00Z');
  const h = await household(t, now);
  h.live.length = 0;
  const { accepted, refused } = h.home.writeAs(jules, [
    { c: 'completions', k: today, v: { key: today, by: laura, at: now } },
  ]);
  assert.deepEqual(accepted, []);
  assert.deepEqual(refused, [{ c: 'completions', k: today, v: null, u: now, s: 0 }]);
  assert.deepEqual(h.live, []);
});

test('an agent completion notifies the assignee once', async (t) => {
  const now = Date.parse('2026-11-16T22:00:00Z');
  const h = await household(t, now);
  await h.sync(jules, [{ c: 'overrides', k: today, v: { key: today, assignee: leo, by: jules } }]);
  await h.subscribe(leo, 'https://push.test/leo-phone');
  await h.subscribe(jules, 'https://push.test/jules-phone');
  const write = { c: 'completions', k: today, v: { key: today, by: jules, at: now } };
  h.home.writeAs(jules, [write]);
  h.home.writeAs(jules, [write]);
  await h.settle();
  assert.deepEqual(h.received, [
    {
      endpoint: 'https://push.test/leo-phone',
      payload: { ...tablePayload, body: "Jules l'a fait à ta place" },
    },
  ]);
});

test('the alarm sends a reminder and a digest due together before the next digest', async (t) => {
  const h = await household(t, reminderAt - 7 * minute);
  const endpoint = 'https://push.test/laura-phone';
  await h.subscribe(laura, endpoint);
  await h.sync(jules, [grocery({ ...milk, by: jules })]);
  h.at(reminderAt - 5 * minute);
  await h.sync(leo, [grocery({ ...butter, by: leo })]);
  assert.equal(h.alarm(), reminderAt);

  h.at(reminderAt);
  await h.home.alarm();
  assert.deepEqual(
    new Set(h.received.map(({ payload }) => payload)),
    new Set([tablePayload, digest('Jules et Léo ont ajouté Lait et Beurre')]),
  );
  assert.deepEqual(h.sentTo(), [endpoint, endpoint]);
  h.at(reminderAt + minute);
  await h.sync(leo, [grocery({ ...butter, by: leo, qty: '2 kg' })]);
  const next = reminderAt + 6 * minute;
  assert.equal(h.alarm(), next);
  h.at(next);
  await h.home.alarm();
  assert.deepEqual(h.received.at(-1), { endpoint, payload: digest('Moi a modifié Beurre') });
  assert.equal(h.alarm(), tomorrowAt);
});

test('a reminder due before a pending digest keeps the earlier alarm', async (t) => {
  const h = await household(t, reminderAt - 2 * minute);
  const endpoint = 'https://push.test/laura-phone';
  await h.subscribe(laura, endpoint);
  await h.sync(jules, [grocery({ ...milk, by: jules })]);
  assert.equal(h.alarm(), reminderAt);

  h.at(reminderAt);
  await h.home.alarm();
  assert.deepEqual(h.received, [{ endpoint, payload: tablePayload }]);
  assert.equal(h.alarm(), reminderAt + 3 * minute);
});

test('a digest alarm before the first subscription does not enable past reminders', async (t) => {
  const h = await household(t, reminderAt - 6 * minute);
  await h.sync(jules, [grocery(milk)]);
  h.at(reminderAt - minute);
  await h.home.alarm();
  assert.equal(h.alarm(), null);

  h.at(reminderAt + minute);
  await h.subscribe(laura, 'https://push.test/laura-phone');
  assert.equal(h.alarm(), tomorrowAt);
});

test('a nudge reaches only the target’s devices and every device sees it', async (t) => {
  const at = Date.parse('2026-11-16T22:02:00Z');
  const h = await household(t, at);
  await h.subscribe(laura, 'https://push.test/laura-phone');
  await h.subscribe(laura, 'https://push.test/laura-ipad');
  await h.subscribe(jules, 'https://push.test/jules-phone');
  h.live.length = 0;

  const nudge = { key: today, from: jules, to: laura, at };
  assert.deepEqual(await h.home.nudge(today, jules), { ok: true, nudge });
  const payload = {
    title: '🍴 Mettre la table',
    body: 'Jules te relance',
    url: tablePayload.url,
  };
  assert.deepEqual(
    h.received.toSorted((a, b) => a.endpoint.localeCompare(b.endpoint)),
    [
      { endpoint: 'https://push.test/laura-ipad', payload },
      { endpoint: 'https://push.test/laura-phone', payload },
    ],
  );
  assert.deepEqual(
    h.live.flatMap((message) =>
      (message as { rows: { c: string; k: string; v: unknown }[] }).rows.map(({ c, k, v }) => ({
        c,
        k,
        v,
      })),
    ),
    [{ c: 'nudges', k: today, v: nudge }],
    'the nudge goes live to every synced device',
  );
});

test('each refused nudge says why', async (t) => {
  const h = await household(t, Date.parse('2026-11-16T22:02:00Z'));
  await h.subscribe(laura, 'https://push.test/laura-phone');
  const poubelles: Chore = {
    ...table,
    id: 'poubelles',
    schedule: { kind: 'days', days: [1, 4], every: 1 },
  };
  await h.sync(laura, [{ c: 'chores', k: poubelles.id, v: poubelles }]);

  const unknown = ['nope', 'table:2026-13-40', 'poubelles:2026-11-15', 'ailleurs:2026-11-16'];
  assert.deepEqual(
    await Promise.all(unknown.map((key) => h.home.nudge(key, jules))),
    unknown.map(() => ({ ok: false, code: 'unknown_occurrence' })),
  );
  assert.deepEqual(await h.home.nudge(today, laura), { ok: false, code: 'self' });
  assert.deepEqual(await h.home.nudge(tomorrow, jules), { ok: false, code: 'no_devices' });
  assert.deepEqual(
    await h.home.nudge('table:2026-11-19', jules),
    { ok: false, code: 'not_today' },
    'only today’s chores can be nudged',
  );

  const quiet = { ok: false, code: 'quiet_hours' };
  h.at(Date.parse('2026-11-17T02:00:00Z'));
  assert.deepEqual(await h.home.nudge(today, jules), quiet, '22:00 utc-4 is quiet');
  h.at(Date.parse('2026-11-17T10:59:00Z'));
  assert.deepEqual(await h.home.nudge(today, jules), quiet, '06:59 utc-4 is quiet');
  const sent = Date.parse('2026-11-16T11:00:00Z');
  h.at(sent);
  assert.equal((await h.home.nudge(today, jules)).ok, true, '07:00 utc-4 is allowed');
  h.at(sent + 59 * 60_000);
  assert.deepEqual(await h.home.nudge(today, leo), {
    ok: false,
    code: 'cooldown',
    until: sent + 3_600_000,
  });
  h.at(sent + 3_600_000);
  assert.equal((await h.home.nudge(today, leo)).ok, true, 'an hour later it is allowed again');

  await h.sync(laura, [{ c: 'completions', k: today, v: { key: today, by: laura, at: 1 } }]);
  assert.deepEqual(await h.home.nudge(today, jules), { ok: false, code: 'done' });
  assert.equal(h.received.length, 2, 'only the two accepted nudges were sent');
});

test('an endpoint subscribed by another member moves to them, and unsubscribing is per member', async (t) => {
  const h = await household(t, Date.parse('2026-11-16T22:00:00Z'));
  await h.subscribe(laura, 'https://push.test/ipad');
  await h.subscribe(jules, 'https://push.test/ipad');
  assert.deepEqual(h.owners(), ['https://push.test/ipad jules']);

  h.at(reminderAt);
  await h.home.alarm();
  assert.deepEqual(h.received, [], 'Laura’s reminder no longer reaches the iPad');

  await h.home.unsubscribe('https://push.test/ipad', laura);
  assert.deepEqual(h.owners(), ['https://push.test/ipad jules'], 'Laura cannot remove it now');
  await h.home.unsubscribe('https://push.test/ipad', jules);
  assert.deepEqual(h.owners(), []);
  assert.equal(h.alarm(), null, 'no device, no alarm');
});

test('a push service answering 410 removes the device', async (t) => {
  const h = await household(t, Date.parse('2026-11-16T22:02:00Z'));
  await h.subscribe(laura, 'https://push.test/gone');
  await h.subscribe(laura, 'https://push.test/kept');
  h.statuses.set('https://push.test/gone', 410);
  assert.equal((await h.home.nudge(today, jules)).ok, true);
  assert.deepEqual(h.sentTo(), ['https://push.test/gone', 'https://push.test/kept']);
  assert.deepEqual(h.owners(), ['https://push.test/kept laura']);
});

test('a device clock far ahead cannot outlast later edits', async (t) => {
  const start = Date.parse('2026-11-16T22:02:00Z');
  const h = await household(t, start);
  const done = { key: today, by: laura, at: start };
  await h.sync(laura, [{ c: 'completions', k: today, v: done, u: start + 86_400_000 }]);
  h.at(start + 10 * 60_000);
  await h.sync(jules, [{ c: 'completions', k: today, v: null }]);
  assert.equal(h.stored('completions', today), null, 'an untick ten minutes later wins');
});

test('fields a schema does not know are not stored', async (t) => {
  const h = await household(t, Date.parse('2026-11-16T22:02:00Z'));
  const done = { key: today, by: laura, at: 1, extra: 'dropped' };
  await h.sync(laura, [{ c: 'completions', k: today, v: done }]);
  assert.deepEqual(h.stored('completions', today), { key: today, by: laura, at: 1 });
});

test('removing a member passes on their turns, drops their devices and closes their sockets', async (t) => {
  const h = await household(t, Date.parse('2026-11-16T22:00:00Z'));
  const solo = { ...table, id: 'solo', rotation: [jules] };
  await h.sync(laura, [{ c: 'chores', k: solo.id, v: solo }]);
  await h.subscribe(laura, 'https://push.test/laura-phone');
  await h.subscribe(jules, 'https://push.test/jules-phone');
  const julesSocket = h.socketOf(jules);
  const lauraSocket = h.socketOf(laura);

  await h.home.removeMember(jules);
  await h.settle();
  assert.equal(h.stored('members', jules), null, 'their name leaves every device');
  assert.deepEqual((h.stored('chores', table.id) as Chore).rotation, [leo, laura]);
  assert.deepEqual(
    (h.stored('chores', solo.id) as Chore).rotation,
    [],
    'a chore only they did becomes unassigned',
  );
  assert.deepEqual(h.owners(), ['https://push.test/laura-phone laura']);
  assert.deepEqual(julesSocket.closed, [1008, 'Removed from the household']);
  assert.equal(lauraSocket.closed, null);

  assert.notEqual(h.alarm(), null, 'reminders are still planned for the others');
  h.at(Date.parse('2026-11-17T23:30:00Z'));
  await h.home.alarm();
  assert.deepEqual(
    h.received.map(({ endpoint, payload }) => `${endpoint} ${(payload as { url: string }).url}`),
    ['https://push.test/laura-phone /?open=table%3A2026-11-17'],
    'the table now turns between Léo and Laura, and Jules’s own chore reminds nobody',
  );

  const seq = () => (h.db.prepare('select max(s) as s from rows').get() as { s: number }).s;
  const before = seq();
  await h.home.removeMember(jules);
  assert.equal(seq(), before, 'removing them again changes nothing');
});
