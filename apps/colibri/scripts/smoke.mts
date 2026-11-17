/**
 * End-to-end check of passkey accounts and household sync against a running dev server.
 *
 * The household holds three members at most, so each run needs empty local state:
 * stop `pnpm dev`, delete `.cloudflare/state`, run `pnpm db:migrate:local`, start `pnpm dev`
 * with `SETUP_CODE=smoke-setup-code` in `.dev.vars`, then run `pnpm smoke`.
 */
import assert from 'node:assert/strict';

import { createHash, generateKeyPairSync, randomBytes, sign } from 'node:crypto';

const TIMEOUT = 15_000;
const base = new URL(process.argv.find((arg) => /^https?:/.test(arg)) ?? 'http://localhost:5173');
const setupCode = process.env.SETUP_CODE ?? 'smoke-setup-code';
// The auth rate limit counts per IP, so each run claims its own address.
const clientIp = `192.0.2.${randomBytes(1)[0]}`;

const b64 = (bytes) => Buffer.from(bytes).toString('base64url');
const sha256 = (bytes) => createHash('sha256').update(bytes).digest();

const head = (major, n) =>
  n < 24
    ? Buffer.from([(major << 5) | n])
    : n < 256
      ? Buffer.from([(major << 5) | 24, n])
      : Buffer.from([(major << 5) | 25, n >> 8, n & 255]);

function cbor(value) {
  if (typeof value === 'number') return head(value < 0 ? 1 : 0, value < 0 ? -1 - value : value);
  if (typeof value === 'string') {
    const bytes = Buffer.from(value);
    return Buffer.concat([head(3, bytes.length), bytes]);
  }
  if (Buffer.isBuffer(value)) return Buffer.concat([head(2, value.length), value]);
  if (value instanceof Map) {
    const entries = [...value].flatMap(([key, item]) => [cbor(key), cbor(item)]);
    return Buffer.concat([head(5, value.size), ...entries]);
  }
  throw new Error('Unsupported CBOR value');
}

const clientData = (type, challenge) =>
  Buffer.from(JSON.stringify({ type, challenge, origin: base.origin, crossOrigin: false }));

function authenticatorData(flags, signCount) {
  const tail = Buffer.alloc(5);
  tail[0] = flags;
  tail.writeUInt32BE(signCount, 1);
  return Buffer.concat([sha256(base.hostname), tail]);
}

function passkey() {
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const jwk = publicKey.export({ format: 'jwk' });
  const id = randomBytes(32);
  let counter = 0;

  const credential = (response) => ({
    id: b64(id),
    rawId: b64(id),
    type: 'public-key',
    clientExtensionResults: {},
    authenticatorAttachment: 'platform',
    response,
  });

  return {
    register(options) {
      const coseKey = cbor(
        new Map([
          [1, 2],
          [3, -7],
          [-1, 1],
          [-2, Buffer.from(jwk.x, 'base64url')],
          [-3, Buffer.from(jwk.y, 'base64url')],
        ]),
      );
      const idLength = Buffer.alloc(2);
      idLength.writeUInt16BE(id.length);
      const userPresentVerifiedWithKey = 0x45;
      const data = Buffer.concat([
        authenticatorData(userPresentVerifiedWithKey, 0),
        Buffer.alloc(16),
        idLength,
        id,
        coseKey,
      ]);
      const attestation = cbor(
        new Map([
          ['fmt', 'none'],
          ['attStmt', new Map()],
          ['authData', data],
        ]),
      );
      return credential({
        clientDataJSON: b64(clientData('webauthn.create', options.challenge)),
        attestationObject: b64(attestation),
        transports: ['internal'],
      });
    },
    assert(options) {
      const client = clientData('webauthn.get', options.challenge);
      const userPresentVerified = 0x05;
      const data = authenticatorData(userPresentVerified, ++counter);
      const signature = sign('sha256', Buffer.concat([data, sha256(client)]), privateKey);
      return credential({
        clientDataJSON: b64(client),
        authenticatorData: b64(data),
        signature: b64(signature),
      });
    },
  };
}

function browser() {
  const cookies = new Map();
  const cookieHeader = () => [...cookies].map(([key, value]) => `${key}=${value}`).join('; ');

  async function http(path, method = 'GET', body = undefined) {
    const headers = { Cookie: cookieHeader(), 'CF-Connecting-IP': clientIp };
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const response = await fetch(new URL(path, base), {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(TIMEOUT),
    });
    for (const header of response.headers.getSetCookie()) {
      const [name, ...parts] = header.split(';')[0].split('=');
      const value = parts.join('=');
      if (value) cookies.set(name, value);
      else cookies.delete(name);
    }
    const type = response.headers.get('content-type') ?? '';
    const json = type.includes('application/json') ? await response.json() : await response.text();
    return { status: response.status, body: json };
  }

  return { http, cookieHeader };
}

const sockets = new Set();

async function socket(client, extraHeaders = {}) {
  const url = new URL('/api/sync', base);
  url.protocol = base.protocol === 'https:' ? 'wss:' : 'ws:';
  const ws = new WebSocket(url, { headers: { Cookie: client.cookieHeader(), ...extraHeaders } });
  sockets.add(ws);
  const inbox = [];
  let waiting;
  ws.addEventListener('message', (event) => {
    const message = JSON.parse(event.data);
    if (waiting) waiting(message);
    else inbox.push(message);
    waiting = undefined;
  });
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve, { once: true });
    ws.addEventListener('error', () => reject(new Error('WebSocket refused')), { once: true });
  });

  async function next(what) {
    let timer;
    const arrival = inbox.length
      ? Promise.resolve(inbox.shift())
      : new Promise((resolve) => (waiting = resolve));
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(`Timed out waiting for ${what}`)), TIMEOUT);
    });
    return Promise.race([arrival, timeout]).finally(() => clearTimeout(timer));
  }

  return {
    send: (message) => ws.send(JSON.stringify(message)),
    next,
    async hello(cursor) {
      ws.send(JSON.stringify({ t: 'hello', cursor }));
      const pull = async (rows) => {
        const page = await next('catch-up');
        assert.equal(page.t, 'rows', 'a hello is answered with rows');
        const all = [...rows, ...page.rows];
        return page.more ? pull(all) : { rows: all, cursor: page.cursor };
      };
      return pull([]);
    },
    close: () => ws.close(),
  };
}

async function signUp(name, color) {
  const client = browser();
  const key = passkey();
  const options = await client.http('/api/auth/register/options', 'POST', {
    setupCode,
    name,
    color,
  });
  if (options.body?.error === 'household_full') {
    throw new Error('Local state already holds a household. Reset it as the header explains.');
  }
  assert.equal(options.status, 200, `${name} gets registration options`);
  assert.equal(options.body.rp.name, 'Colibri');
  assert.equal(options.body.user.name, name, 'the passkey is named after the member');
  assert.equal(options.body.user.displayName, name);

  const verify = await client.http('/api/auth/register/verify', 'POST', {
    response: key.register(options.body),
  });
  assert.equal(verify.status, 200, `${name} signs up`);
  assert.match(verify.body.recoveryCode, /^(?:[A-Z2-9]{4}-){4}[A-Z2-9]{4}$/);

  const me = await client.http('/api/auth/me');
  assert.equal(typeof me.body.userId, 'string', `${name} is signed in`);
  return { client, key, id: me.body.userId, name, color, recoveryCode: verify.body.recoveryCode };
}

const memberRow = (member) => ({ id: member.id, name: member.name, color: member.color });

function liveValue(rows, c, k) {
  return rows.findLast((row) => row.c === c && row.k === k)?.v;
}

async function main() {
  const anonymous = browser();
  const signedOut = await anonymous.http('/api/sync');
  assert.equal(signedOut.status, 401, '/api/sync without a session is refused');
  assert.deepEqual(signedOut.body, { error: 'signed_out' });

  const wrong = await anonymous.http('/api/auth/register/options', 'POST', {
    setupCode: 'definitely-wrong',
    name: 'Intrus',
    color: 'rose',
  });
  assert.equal(wrong.status, 403);
  assert.equal(wrong.body.error, 'wrong_code');

  const a = await signUp('Alice', 'rose');
  const b = await signUp('Bruno', 'ciel');

  const socketA = await socket(a.client, { 'X-Colibri-Member': b.id });
  const socketB = await socket(b.client);
  const helloA = await socketA.hello(0);
  const helloB = await socketB.hello(0);
  for (const hello of [helloA, helloB]) {
    assert.deepEqual(liveValue(hello.rows, 'members', a.id), memberRow(a), 'A is a member');
    assert.deepEqual(liveValue(hello.rows, 'members', b.id), memberRow(b), 'B is a member');
  }

  const doneKey = 'vaisselle:2030-01-15';
  const done = { c: 'completions', k: doneKey, v: { key: doneKey, by: a.id, at: 2000 }, u: 2000 };
  socketA.send({ t: 'push', id: 1, rows: [done] });
  const ackDone = await socketA.next('ack of the completion');
  assert.equal(ackDone.t, 'ack');
  assert.equal(ackDone.id, 1);
  assert.ok(ackDone.range, "the completion is accepted, B's member header from A ignored");
  assert.equal(ackDone.range.to - ackDone.range.from, 0);
  assert.deepEqual(ackDone.newer, []);
  const liveDone = await socketB.next('the completion on B');
  assert.equal(liveDone.t, 'rows');
  assert.deepEqual(
    liveDone.rows.map(({ c, k, v, u }) => ({ c, k, v, u })),
    [done],
    'B receives the completion as A sent it',
  );
  assert.equal(liveDone.rows[0].s, ackDone.range.from);

  const forgedKey = 'linge:2030-01-15';
  const forged = {
    c: 'completions',
    k: forgedKey,
    v: { key: forgedKey, by: b.id, at: 3000 },
    u: 3000,
  };
  const rename = { c: 'members', k: a.id, v: { ...memberRow(a), name: 'Reine' }, u: 9e12 };
  socketA.send({ t: 'push', id: 2, rows: [forged, rename] });
  const ackForged = await socketA.next('ack of the forged rows');
  assert.equal(ackForged.id, 2);
  assert.equal(ackForged.range, null, 'nothing is accepted');
  assert.deepEqual(ackForged.newer[0], { c: 'completions', k: forgedKey, v: null, u: 3000, s: 0 });
  assert.equal(ackForged.newer[1].c, 'members');
  assert.deepEqual(ackForged.newer[1].v, memberRow(a), 'the stored member comes back');
  assert.equal(ackForged.newer[1].u, 9e12);

  const chore = {
    id: 'vaisselle',
    title: 'Vaisselle',
    emoji: '🍽️',
    days: [0, 1, 2, 3, 4, 5, 6],
    start: '2030-01-01',
    rotation: [a.id, b.id],
    remind: false,
    archived: false,
  };
  const sentinel = { c: 'chores', k: chore.id, v: chore, u: 4000 };
  socketA.send({ t: 'push', id: 3, rows: [sentinel] });
  const ackSentinel = await socketA.next('ack of the chore');
  assert.equal(ackSentinel.id, 3);
  assert.ok(ackSentinel.range);
  const afterForged = await socketB.next('the next update on B');
  assert.deepEqual(
    afterForged.rows.map(({ c, k }) => ({ c, k })),
    [{ c: 'chores', k: 'vaisselle' }],
    'B receives nothing from the forged push',
  );

  const c = await signUp('Chloé', 'menthe');
  const joined = await socketB.next('the new member on B');
  assert.deepEqual(
    joined.rows.map((row) => row.v),
    [memberRow(c)],
    'a new member reaches connected devices',
  );

  const fourth = browser();
  const full = await fourth.http('/api/auth/register/options', 'POST', {
    setupCode,
    name: 'Denis',
    color: 'lilas',
  });
  assert.equal(full.status, 403, 'a fourth member is refused');
  assert.deepEqual(full.body, { error: 'household_full' });

  const phone = browser();
  const recover = await phone.http('/api/auth/register/options', 'POST', {
    recoveryCode: a.recoveryCode.toLowerCase(),
  });
  assert.equal(recover.status, 200, 'recovery still works in a full household');
  assert.equal(recover.body.user.name, 'Alice');
  const recovered = await phone.http('/api/auth/register/verify', 'POST', {
    response: passkey().register(recover.body),
  });
  assert.equal(recovered.status, 200);
  assert.notEqual(recovered.body.recoveryCode, a.recoveryCode, 'a recovery code works once');
  assert.equal((await phone.http('/api/auth/me')).body.userId, a.id);

  const tablet = browser();
  const login = await tablet.http('/api/auth/login/options', 'POST', {});
  const loggedIn = await tablet.http('/api/auth/login/verify', 'POST', {
    response: b.key.assert(login.body),
  });
  assert.equal(loggedIn.status, 200, 'B signs in with the passkey');
  assert.equal((await tablet.http('/api/auth/me')).body.userId, b.id);

  socketA.close();
  socketB.close();
  const again = await socket(tablet);
  const caughtUp = await again.hello(0);
  assert.deepEqual(liveValue(caughtUp.rows, 'completions', doneKey), done.v);
  assert.deepEqual(liveValue(caughtUp.rows, 'chores', chore.id), chore);
  for (const member of [a, b, c]) {
    assert.deepEqual(liveValue(caughtUp.rows, 'members', member.id), memberRow(member));
  }
  assert.equal(
    liveValue(caughtUp.rows, 'completions', forgedKey),
    undefined,
    'refused rows stay out',
  );
  assert.equal(caughtUp.cursor, ackSentinel.range.to + 1, 'B catches up on every accepted row');
  again.close();

  console.log('smoke: passed');
}

try {
  await main();
} catch (error) {
  console.error(error);
  process.exitCode = 1;
} finally {
  for (const ws of sockets) ws.close();
}
