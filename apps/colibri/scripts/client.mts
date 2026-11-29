/**
 * A scripted member for `bun run smoke` and `bun run seed`: a software passkey, a cookie jar, and the
 * sync socket, against the dev server named on the command line or http://localhost:5173.
 */
import assert from 'node:assert/strict';

import { createHash, generateKeyPairSync, randomBytes, sign } from 'node:crypto';

const TIMEOUT = 15_000;
export const base = new URL(
  process.argv.find((arg) => /^https?:/.test(arg)) ?? 'http://localhost:5173',
);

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

export function passkey() {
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

export function browser() {
  // The auth rate limit counts per IP, so each scripted browser claims its own address.
  const clientIp = `192.0.2.${randomBytes(1)[0]}`;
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

export function closeSockets() {
  for (const ws of sockets) ws.close();
}

export async function socket(client, extraHeaders = {}) {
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

/**
 * Signs up a scripted member, who either starts a household (`{ householdName }`) or joins one
 * (`{ inviteCode }`).
 */
export async function signUp(name, color, household) {
  const client = browser();
  const key = passkey();
  const options = await client.http('/api/auth/register/options', 'POST', {
    ...household,
    name,
    color,
  });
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

/** The invitation code of `member`'s household, as « Inviter quelqu'un » shows it. */
export async function inviteCode(member) {
  const response = await member.client.http('/api/household/invite', 'POST', {});
  assert.equal(response.status, 200, `${member.name} gets an invitation`);
  assert.match(response.body.invite.code, /^[A-Z2-9]{4}-[A-Z2-9]{4}$/);
  return response.body.invite.code;
}
