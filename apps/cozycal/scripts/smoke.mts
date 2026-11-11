/**
 * End-to-end regression check of every Worker route that touches a database: passkey sign-up,
 * login and recovery, the calendar feed, WebSocket sync and the signed-out guards.
 *
 * Run it against a dev server whose SETUP_CODE matches: `pnpm dev`, then `pnpm smoke`.
 * Each run creates a new account, so it works on fresh or already-used local state. The responses,
 * with random values replaced by stable labels, must equal `smoke.expected.jsonl`.
 * After an intended behavior change, `pnpm smoke --update` rewrites that file.
 */
import { createHash, generateKeyPairSync, randomBytes, sign } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';

const EXPECTED = new URL('smoke.expected.jsonl', import.meta.url);
const TIMEOUT = 15_000;

const update = process.argv.includes('--update');
const base = new URL(process.argv.find((arg) => /^https?:/.test(arg)) ?? 'http://localhost:5173');
const setupCode = process.env.SETUP_CODE ?? 'smoke-setup-code';

const transcript = [];
const cookies = new Map();
const labels = new Map();
const labelCounts = new Map();

const b64 = (bytes) => Buffer.from(bytes).toString('base64url');
const sha256 = (bytes) => createHash('sha256').update(bytes).digest();

/** Replaces a random value with a label that is the same on every run. */
function label(value, name) {
  if (typeof value !== 'string' || labels.has(value)) return;
  const count = (labelCounts.get(name) ?? 0) + 1;
  labelCounts.set(name, count);
  labels.set(value, `<${name}${count === 1 ? '' : `.${count}`}>`);
}

function normalize(value) {
  if (typeof value === 'string') {
    return (
      labels.get(value) ??
      value.replace(/^DTSTAMP:.*$/gm, 'DTSTAMP:<timestamp>').replace(/\r\n/g, '\n')
    );
  }
  if (Array.isArray(value)) return value.map(normalize);
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.keys(value)
        .toSorted()
        .map((key) => [key, normalize(value[key])]),
    );
  }
  return value;
}

const record = (step, value) => transcript.push(JSON.stringify({ step, ...normalize(value) }));

const cookieHeader = () => [...cookies].map(([key, value]) => `${key}=${value}`).join('; ');

async function http(
  step,
  path,
  method = 'GET',
  body = undefined,
  { anonymous = false, cookie } = {},
) {
  const headers = {};
  if (!anonymous) headers.Cookie = cookie ?? cookieHeader();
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
  const result = type.includes('application/json') ? await response.json() : await response.text();
  label(result?.challenge, `${step}.challenge`);
  label(result?.user?.id, 'encoded-user-id');
  label(result?.userId, 'user-id');
  label(result?.recoveryCode, `${step}.recovery-code`);
  label(result?.url, `${step}.feed-url`);
  const contentType = type.includes('text/calendar') ? { contentType: type } : {};
  record(step, { status: response.status, ...contentType, body: result });
  return result;
}

const head = (major, n) =>
  n < 24
    ? Buffer.from([(major << 5) | n])
    : n < 256
      ? Buffer.from([(major << 5) | 24, n])
      : Buffer.from([(major << 5) | 25, n >> 8, n & 255]);

/** Just enough CBOR to encode a passkey's public key and attestation. */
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

/** A software passkey on a P-256 key, answering the server's WebAuthn options. */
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

const sockets = new Set();

async function socket(step) {
  const url = new URL('/api/sync', base);
  url.protocol = base.protocol === 'https:' ? 'wss:' : 'ws:';
  const ws = new WebSocket(url, { headers: { Cookie: cookieHeader() } });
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
    ws.addEventListener('error', () => reject(new Error(`${step}: WebSocket refused`)), {
      once: true,
    });
  });
  record(step, { status: 101 });

  return {
    send: (message) => ws.send(JSON.stringify(message)),
    async next(name) {
      let timer;
      const arrival = inbox.length
        ? Promise.resolve(inbox.shift())
        : new Promise((resolve) => (waiting = resolve));
      const timeout = new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(`Timed out waiting for ${name}`)), TIMEOUT);
      });
      const message = await Promise.race([arrival, timeout]).finally(() => clearTimeout(timer));
      record(name, { body: message });
      return message;
    },
    close: () => ws.close(),
  };
}

async function auth() {
  await http('me.signed-out', '/api/auth/me');
  await http('register.wrong-code', '/api/auth/register/options', 'POST', {
    setupCode: 'definitely-wrong',
  });

  const first = passkey();
  const options = await http('register.options', '/api/auth/register/options', 'POST', {
    setupCode,
  });
  const challengeCookie = cookieHeader();
  const registration = { response: first.register(options) };
  const account = await http('register.verify', '/api/auth/register/verify', 'POST', registration);
  await http('me.registered', '/api/auth/me');
  await http('register.replay', '/api/auth/register/verify', 'POST', registration, {
    cookie: challengeCookie,
  });

  await http('logout', '/api/auth/logout', 'POST');
  await http('me.logged-out', '/api/auth/me');
  const login = await http('login.options', '/api/auth/login/options', 'POST', {});
  await http('login.verify', '/api/auth/login/verify', 'POST', { response: first.assert(login) });
  await http('me.logged-in', '/api/auth/me');

  const unknownOptions = await http('login.unknown.options', '/api/auth/login/options', 'POST', {});
  const unknown = first.assert(unknownOptions);
  unknown.id = unknown.rawId = b64(randomBytes(32));
  await http('login.unknown.verify', '/api/auth/login/verify', 'POST', { response: unknown });

  const recover = await http('recover.options', '/api/auth/register/options', 'POST', {
    recoveryCode: account.recoveryCode,
  });
  await http('recover.verify', '/api/auth/register/verify', 'POST', {
    response: passkey().register(recover),
  });
  await http('recover.reuse', '/api/auth/register/options', 'POST', {
    recoveryCode: account.recoveryCode,
  });
  await http('me.recovered', '/api/auth/me');
}

async function feed() {
  const anonymous = { anonymous: true };
  await http('feed.empty', '/api/feed');
  const created = await http('feed.create', '/api/feed', 'POST');
  await http('feed.read', '/api/feed');
  await http('feed.calendar.empty', created.url, 'GET', undefined, anonymous);
  const rotated = await http('feed.rotate', '/api/feed', 'POST');
  await http('feed.old-calendar', created.url, 'GET', undefined, anonymous);
  await http('feed.delete', '/api/feed', 'DELETE');
  await http('feed.deleted', '/api/feed');
  await http('feed.deleted-calendar', rotated.url, 'GET', undefined, anonymous);
}

async function sync() {
  const a = await socket('sync.connect.a');
  a.send({ t: 'hello', cursor: 0 });
  await a.next('sync.hello.a');
  const b = await socket('sync.connect.b');
  b.send({ t: 'hello', cursor: 0 });
  await b.next('sync.hello.b');

  const subject = {
    c: 'subjects',
    k: 'smoke-subject',
    v: { id: 'smoke-subject', name: 'Smoke Mathematics' },
    u: 2000,
  };
  const block = {
    c: 'blocks',
    k: 'smoke-block',
    v: {
      id: 'smoke-block',
      subjectId: 'smoke-subject',
      title: 'Practice, proofs; review',
      date: '2030-01-15',
      start: 600,
      end: 660,
    },
    u: 2000,
  };
  const doomed = {
    c: 'subjects',
    k: 'smoke-deleted',
    v: { id: 'smoke-deleted', name: 'Deleted' },
    u: 1000,
  };
  a.send({ t: 'push', id: 1, rows: [subject, block, doomed] });
  await a.next('sync.push.ack');
  await b.next('sync.push.broadcast');

  const tombstone = { ...doomed, v: null, u: 3000 };
  const stale = { ...subject, v: { id: 'smoke-subject', name: 'Stale' }, u: 1000 };
  a.send({ t: 'push', id: 2, rows: [tombstone, stale] });
  await a.next('sync.stale-and-tombstone.ack');
  await b.next('sync.tombstone.broadcast');
  a.close();
  b.close();

  const c = await socket('sync.reconnect');
  c.send({ t: 'hello', cursor: 0 });
  const pull = async () => {
    const page = await c.next('sync.pull');
    return page.more ? pull() : page;
  };
  const page = await pull();
  c.send({ t: 'hello', cursor: page.cursor });
  await c.next('sync.pull.up-to-date');
  c.close();

  const populated = await http('feed.populated.create', '/api/feed', 'POST');
  await http('feed.calendar.populated', populated.url, 'GET', undefined, { anonymous: true });
}

async function guards() {
  await http('push.invalid', '/api/push/subscribe', 'POST', {});
  await http('push.unsubscribe', '/api/push/unsubscribe', 'POST', {
    endpoint: 'https://example.invalid/smoke',
  });
  await http('feed.unauthenticated', '/api/feed', 'GET', undefined, { anonymous: true });
  await http('sync.unauthenticated', '/api/sync', 'GET', undefined, { anonymous: true });
}

function compare() {
  const actual = transcript.join('\n') + '\n';
  if (update) {
    writeFileSync(EXPECTED, actual);
    console.log(`Wrote ${transcript.length} steps to ${EXPECTED.pathname}`);
    return;
  }
  const expected = readFileSync(EXPECTED, 'utf8').split('\n').filter(Boolean);
  const mismatch = transcript.findIndex((line, index) => line !== expected[index]);
  if (mismatch === -1 && expected.length === transcript.length) {
    console.log(`smoke: ${transcript.length} steps match`);
    return;
  }
  const at = mismatch === -1 ? transcript.length : mismatch;
  console.error(`smoke: step ${at + 1} differs`);
  console.error(`expected: ${expected[at] ?? '(nothing)'}`);
  console.error(`actual:   ${transcript[at] ?? '(nothing)'}`);
  process.exitCode = 1;
}

try {
  await auth();
  await feed();
  await sync();
  await guards();
  compare();
} catch (error) {
  console.error(error);
  process.exitCode = 1;
} finally {
  for (const ws of sockets) ws.close();
}
