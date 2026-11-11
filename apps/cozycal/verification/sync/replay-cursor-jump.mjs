// Replays the ConvergedReconnect counterexample against the real Notebook in `pnpm dev`, over raw
// WebSockets. The device side follows engine.ts onMessage: a 'rows' message moves the cursor to
// message.cursor. Prints REPRODUCED while the bug is there, and exits 1 then.
//
//   pnpm db:migrate:local && pnpm dev     (in another terminal)
//   node verification/sync/replay-cursor-jump.mjs [ws://localhost:5173/api/sync]
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const url = process.argv[2] ?? 'ws://localhost:5173/api/sync';
const TOKEN = 'replay-token';

/** Signs a throwaway user in, straight in the local D1 file that `pnpm dev` reads. */
async function seedSession() {
  const dir = join(import.meta.dirname, '../../.cloudflare/state/v3/d1/miniflare-D1DatabaseObject');
  const files = readdirSync(dir).filter(
    (name) => name.endsWith('.sqlite') && name !== 'metadata.sqlite',
  );
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(TOKEN));
  const hash = [...new Uint8Array(digest)]
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('');
  for (const file of files) {
    const db = new DatabaseSync(join(dir, file));
    const hasSessions = db
      .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'auth_sessions'")
      .get();
    if (hasSessions) {
      db.prepare(
        "INSERT OR REPLACE INTO users (id, recovery_hash, created_at) VALUES ('replay-user', 'x', 0)",
      ).run();
      db.prepare(
        'INSERT OR REPLACE INTO auth_sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)',
      ).run(hash, 'replay-user', 9_999_999_999_999);
    }
    db.close();
  }
}

function open(name) {
  const ws = new WebSocket(url, { headers: { Cookie: `cz_session=${TOKEN}` } });
  const inbox = [];
  const waiters = [];
  ws.addEventListener('message', (event) => {
    const message = JSON.parse(event.data);
    const what = message.rows ? message.rows.map((row) => row.k) : message.range;
    console.log(
      `  ${name} <- ${message.t} ${JSON.stringify(what)} cursor=${message.cursor ?? '-'}`,
    );
    const waiter = waiters.shift();
    if (waiter) waiter(message);
    else inbox.push(message);
  });
  const opened = new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve);
    ws.addEventListener('error', () =>
      reject(new Error(`cannot open ${url}; is pnpm dev running?`)),
    );
  });
  return {
    ws,
    opened,
    next: () =>
      inbox.length > 0
        ? Promise.resolve(inbox.shift())
        : new Promise((resolve) => waiters.push(resolve)),
    send(message) {
      const what =
        message.t === 'hello' ? `cursor=${message.cursor}` : message.rows.map((row) => row.k);
      console.log(`  ${name} -> ${message.t} ${what}`);
      ws.send(JSON.stringify(message));
    },
  };
}

async function catchUp(device, from) {
  device.send({ t: 'hello', cursor: from });
  let cursor = from;
  const keys = [];
  for (;;) {
    // Pages arrive in order; each one says whether another follows.
    // oxlint-disable-next-line no-await-in-loop
    const message = await device.next();
    keys.push(...message.rows.map((row) => row.k));
    cursor = Math.max(cursor, message.cursor);
    if (!message.more) return { cursor, keys };
  }
}

await seedSession();
const run = Date.now().toString(36);
const A = `replay-${run}-A`;
const B = `replay-${run}-B`;
const task = (k) => ({ c: 'tasks', k, v: { id: k, title: k }, u: Date.now() });

console.log('1. The iPad is online and caught up; they adds task A on the iPad.');
const ipad = open('ipad');
await ipad.opened;
const before = (await catchUp(ipad, 0)).cursor;
ipad.send({ t: 'push', id: 1, rows: [task(A)] });
await ipad.next();

console.log(
  `2. The iPhone (cursor ${before}, from before A) opens its socket; its hello is on the way.`,
);
const iphone = open('iphone');
await iphone.opened;

console.log('3. They adds task B on the iPad.');
ipad.send({ t: 'push', id: 2, rows: [task(B)] });
await ipad.next();
const quiet = new Promise((resolve) => setTimeout(() => resolve(null), 1000));
const live = (await Promise.race([iphone.next(), quiet])) ?? { rows: [], cursor: before };
const stored = Math.max(before, live.cursor);
console.log(
  live.rows.length > 0
    ? `   The Notebook forwards B to the iPhone, which stores cursor ${stored}.`
    : `   The Notebook holds B back until the iPhone has caught up; its cursor stays ${stored}.`,
);

console.log('4. The iPhone loses the connection before its hello is answered.');
iphone.ws.close();
await new Promise((resolve) => setTimeout(resolve, 200));

console.log(`5. The iPhone reconnects and says hello with cursor ${stored}.`);
const again = open('iphone');
await again.opened;
const resumed = await catchUp(again, stored);

const received = new Set([...live.rows.map((row) => row.k), ...resumed.keys]);
for (const device of [ipad, again]) device.ws.close();
if (received.has(A)) {
  console.log('\nNOT REPRODUCED: the iPhone received task A.');
} else {
  console.log(
    '\nREPRODUCED: the iPhone has B but never receives task A, and has nothing left to fetch.',
  );
  process.exitCode = 1;
}
