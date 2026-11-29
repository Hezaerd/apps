/**
 * End-to-end regression check of every Worker route that touches a database: passkey sign-up,
 * login and recovery, the calendar feed, WebSocket sync, connecting an assistant over OAuth, its
 * MCP tools and the signed-out guards.
 *
 * Run it against a dev server whose SETUP_CODE matches: `bun dev`, then `bun run smoke`.
 * Each run creates a new account, so it works on fresh or already-used local state. The responses,
 * with random values replaced by stable labels, must equal `smoke.expected.jsonl`.
 * After an intended behavior change, `bun run smoke --update` rewrites that file.
 */
import assert from 'node:assert/strict';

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
      value
        .replaceAll(base.origin, 'http://localhost:5173')
        .replace(/^DTSTAMP:.*$/gm, 'DTSTAMP:<timestamp>')
        .replace(/\r\n/g, '\n')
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
    async next(name, shape = (message) => message) {
      let timer;
      const arrival = inbox.length
        ? Promise.resolve(inbox.shift())
        : new Promise((resolve) => (waiting = resolve));
      const timeout = new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(`Timed out waiting for ${name}`)), TIMEOUT);
      });
      const message = await Promise.race([arrival, timeout]).finally(() => clearTimeout(timer));
      for (const row of [...(message.rows ?? []), ...(message.newer ?? [])]) {
        assert.deepEqual(Object.keys(row).toSorted(), ['c', 'k', 's', 'u', 'v']);
      }
      record(name, { body: shape(message) });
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
  return first;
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

const REDIRECT = 'http://127.0.0.1:9/callback';
// The dev server takes this header as given, so each run has its own OAuth rate-limit bucket.
const CLIENT_IP = { 'CF-Connecting-IP': `192.0.2.${randomBytes(1)[0]}` };
const RESOURCE = new URL('/mcp', base).href;

function pkce() {
  const verifier = b64(randomBytes(32));
  return { verifier, challenge: b64(sha256(verifier)) };
}

function place(location) {
  const url = new URL(location, base);
  const query = Object.fromEntries(url.searchParams);
  label(query.code, 'code');
  return { url: url.origin === base.origin ? url.pathname : `${url.origin}${url.pathname}`, query };
}

/** A request as an OAuth client or the /connect page makes it, redirects not followed. */
async function call(
  step,
  path,
  { method = 'GET', form, json, headers = {}, signedIn, shape } = {},
) {
  const init = {
    method,
    redirect: 'manual',
    headers: { ...CLIENT_IP, ...headers },
    signal: AbortSignal.timeout(TIMEOUT),
  };
  if (signedIn) init.headers.Cookie = cookieHeader();
  if (form) {
    init.headers['Content-Type'] = 'application/x-www-form-urlencoded';
    init.body = new URLSearchParams(form).toString();
  }
  if (json !== undefined) {
    init.headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify(json);
  }
  const response = await fetch(new URL(path, base), init);
  const type = response.headers.get('content-type') ?? '';
  const text = await response.text();
  const body = type.includes('json') && text ? JSON.parse(text) : text;
  label(body?.access_token, `${step}.access-token`);
  label(body?.refresh_token, `${step}.refresh-token`);
  label(body?.client_id, 'client-id');
  const seen = { status: response.status, body: shape ? shape(body) : body };
  const location = response.headers.get('location');
  if (location) seen.location = place(location);
  for (const name of ['www-authenticate', 'cache-control', 'access-control-allow-origin']) {
    const value = response.headers.get(name);
    if (value) seen[name] = value;
  }
  record(step, seen);
  return body;
}

const withoutTime = (body) => ({ ...body, client_id_issued_at: '<time>' });
const codeOf = (body) => new URL(body.redirect).searchParams.get('code');

async function oauth(key) {
  await call('oauth.resource-metadata', '/.well-known/oauth-protected-resource/mcp');
  await call('oauth.server-metadata', '/.well-known/oauth-authorization-server');
  await call('oauth.register.untrusted', '/oauth/register', {
    method: 'POST',
    json: { redirect_uris: ['http://evil.example/callback'] },
  });
  await call('oauth.register.custom-scheme', '/oauth/register', {
    method: 'POST',
    json: { redirect_uris: ['cursor://callback'] },
  });
  const client = await call('oauth.register', '/oauth/register', {
    method: 'POST',
    json: {
      redirect_uris: [REDIRECT],
      token_endpoint_auth_method: 'none',
      client_name: 'Claude Code',
    },
    shape: withoutTime,
  });

  const authorizeQuery = (challenge, extra = {}) => {
    label(challenge, 'code-challenge');
    return new URLSearchParams({
      response_type: 'code',
      client_id: client.client_id,
      redirect_uri: REDIRECT,
      code_challenge: challenge,
      code_challenge_method: 'S256',
      state: 'smoke-state',
      resource: RESOURCE,
      scope: 'notebook',
      ...extra,
    });
  };
  const first = pkce();
  const query = authorizeQuery(first.challenge);
  const site = await call('oauth.register.site', '/oauth/register', {
    method: 'POST',
    json: { redirect_uris: ['https://evil.example/callback'], client_name: 'ChatGPT' },
    shape: withoutTime,
  });
  const siteQuery = authorizeQuery(first.challenge, {
    client_id: site.client_id,
    redirect_uri: 'https://evil.example/callback',
  });
  await call('oauth.request.site', `/api/oauth/request?${siteQuery}`, { signedIn: true });
  await call('oauth.authorize', `/oauth/authorize?${query}`);
  const page = await fetch(new URL(`/connect?${query}`, base), {
    signal: AbortSignal.timeout(TIMEOUT),
  });
  await page.body?.cancel();
  record('oauth.connect-page', {
    status: page.status,
    'content-security-policy': page.headers.get('content-security-policy'),
    'x-frame-options': page.headers.get('x-frame-options'),
  });
  const foreign = authorizeQuery(first.challenge, {
    redirect_uri: 'http://evil.example/callback',
  });
  await call('oauth.authorize.foreign-redirect', `/oauth/authorize?${foreign}`);
  const plain = authorizeQuery(first.challenge, { code_challenge_method: 'plain' });
  await call('oauth.authorize.plain-pkce', `/oauth/authorize?${plain}`);

  await http('oauth.logout', '/api/auth/logout', 'POST');
  await call('oauth.request.signed-out', `/api/oauth/request?${query}`, { signedIn: true });
  const login = await http('oauth.login.options', '/api/auth/login/options', 'POST', {});
  await http('oauth.login.verify', '/api/auth/login/verify', 'POST', {
    response: key.assert(login),
  });
  await call('oauth.request.signed-in', `/api/oauth/request?${query}`, { signedIn: true });

  const consent = async (step, consentQuery, { allow = true, origin = base.origin } = {}) =>
    call(step, '/api/oauth/consent', {
      method: 'POST',
      signedIn: true,
      headers: { Origin: origin },
      json: { query: consentQuery.toString(), allow, timeZone: 'Europe/Paris' },
      shape: (body) => (body?.redirect ? { redirect: place(body.redirect) } : body),
    });
  await consent('oauth.consent.cross-site', query, { origin: 'https://evil.example' });
  await consent('oauth.consent.deny', query, { allow: false });
  const code = codeOf(await consent('oauth.consent.allow', query));

  const exchange = (step, fields) =>
    call(step, '/oauth/token', {
      method: 'POST',
      form: {
        grant_type: 'authorization_code',
        client_id: client.client_id,
        redirect_uri: REDIRECT,
        resource: RESOURCE,
        ...fields,
      },
    });
  const tokens = await exchange('oauth.token', { code, code_verifier: first.verifier });
  await exchange('oauth.token.code-reuse', { code, code_verifier: first.verifier });

  const second = pkce();
  const stolen = codeOf(await consent('oauth.consent.second', authorizeQuery(second.challenge)));
  await exchange('oauth.token.wrong-verifier', { code: stolen, code_verifier: first.verifier });
  await exchange('oauth.token.after-wrong-verifier', {
    code: stolen,
    code_verifier: second.verifier,
  });

  const third = pkce();
  const raced = codeOf(await consent('oauth.consent.race', authorizeQuery(third.challenge)));
  const attempts = await Promise.all(
    [1, 2, 3].map(() =>
      fetch(new URL('/oauth/token', base), {
        method: 'POST',
        headers: { ...CLIENT_IP, 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          grant_type: 'authorization_code',
          client_id: client.client_id,
          redirect_uri: REDIRECT,
          code: raced,
          code_verifier: third.verifier,
        }),
        signal: AbortSignal.timeout(TIMEOUT),
      }),
    ),
  );
  record('oauth.token.race', { statuses: attempts.map((response) => response.status).toSorted() });

  return {
    client,
    tokens,
    async connectAgain(step) {
      const verifier = pkce();
      const again = codeOf(await consent(`${step}.consent`, authorizeQuery(verifier.challenge)));
      return exchange(`${step}.token`, { code: again, code_verifier: verifier.verifier });
    },
  };
}

const refreshWith = (step, client, token) =>
  call(step, '/oauth/token', {
    method: 'POST',
    form: { grant_type: 'refresh_token', refresh_token: token, client_id: client.client_id },
  });

async function rotation({ client, tokens }) {
  const next = await refreshWith('oauth.refresh', client, tokens.refresh_token);
  await checkToken('mcp.after-refresh.old-token', tokens.access_token);
  await checkToken('mcp.after-refresh.new-token', next.access_token);
  await refreshWith('oauth.refresh.replay', client, tokens.refresh_token);
  await refreshWith('oauth.refresh.after-replay', client, next.refresh_token);
  await checkToken('mcp.after-replay', next.access_token);
}

const grantList = (body) => ({
  grants: body.grants.map((grant) => {
    label(grant.id, 'grant-id');
    return { ...grant, since: '<time>' };
  }),
});

async function revocation(connection) {
  const viaAccount = await connection.connectAgain('oauth.account');
  const listed = await call('oauth.grants', '/api/oauth/grants', {
    signedIn: true,
    shape: grantList,
  });
  for (const grant of listed.grants) {
    // oxlint-disable-next-line no-await-in-loop
    await call('oauth.grants.delete', `/api/oauth/grants/${grant.id}`, {
      method: 'DELETE',
      signedIn: true,
    });
  }
  await call('oauth.grants.after-delete', '/api/oauth/grants', {
    signedIn: true,
    shape: grantList,
  });
  const { client } = connection;
  await refreshWith('oauth.account.refresh-after', client, viaAccount.refresh_token);
  await checkToken('mcp.after-account-delete', viaAccount.access_token);

  const viaClient = await connection.connectAgain('oauth.revoke');
  await call('oauth.revoke', '/oauth/revoke', {
    method: 'POST',
    form: { token: viaClient.access_token },
  });
  await refreshWith('oauth.revoke.refresh-after', client, viaClient.refresh_token);
  await checkToken('mcp.after-revoke', viaClient.access_token);
}

const MODERN = '2026-07-28';

/** The model's view mentions today, which changes every day. */
function withoutToday(value) {
  if (Array.isArray(value)) return value.map(withoutToday);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [
      key,
      key === 'today' ? '<today>' : withoutToday(item),
    ]),
  );
}

/** A tool's text content must be its structured content, which holds random ids and today. */
function textAsStructured(body) {
  const outcome = body?.result;
  if (!outcome?.structuredContent) return body;
  const same = outcome.content?.[0]?.text === JSON.stringify(outcome.structuredContent);
  return {
    ...body,
    result: { ...outcome, content: same ? '<structuredContent>' : outcome.content },
  };
}

function rpc(step, token, message, { modern = false, headers = {}, shape = (body) => body } = {}) {
  const meta = {
    'io.modelcontextprotocol/protocolVersion': MODERN,
    'io.modelcontextprotocol/clientCapabilities': {},
    'io.modelcontextprotocol/clientInfo': { name: 'smoke', version: '1' },
  };
  const mirrored = modern
    ? {
        'MCP-Protocol-Version': MODERN,
        'Mcp-Method': message.method,
        ...(message.method === 'tools/call' ? { 'Mcp-Name': message.params.name } : {}),
      }
    : {};
  return call(step, '/mcp', {
    method: 'POST',
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      Accept: 'application/json, text/event-stream',
      ...mirrored,
      ...headers,
    },
    json: modern
      ? { jsonrpc: '2.0', ...message, params: { ...message.params, _meta: meta } }
      : { jsonrpc: '2.0', ...message },
    shape: (body) => withoutToday(textAsStructured(shape(body))),
  });
}

const toolNames = (body) => ({
  ...body,
  result: { ...body.result, tools: body.result.tools.map((entry) => entry.name) },
});

const tool = (step, token, name, args, options) =>
  rpc(step, token, { id: step, method: 'tools/call', params: { name, arguments: args } }, options);

async function mcp({ tokens }) {
  const token = tokens.access_token;
  await rpc('mcp.no-token', null, { id: 1, method: 'tools/list' });
  await call('mcp.get', '/mcp', { headers: { Authorization: `Bearer ${token}` } });
  await rpc(
    'mcp.foreign-origin',
    token,
    { id: 1, method: 'tools/list' },
    {
      headers: { Origin: 'https://evil.example' },
    },
  );

  await rpc('mcp.legacy.initialize', token, {
    id: 1,
    method: 'initialize',
    params: {
      protocolVersion: '2025-11-25',
      capabilities: {},
      clientInfo: { name: 'smoke', version: '1' },
    },
  });
  await rpc('mcp.legacy.initialized', token, { method: 'notifications/initialized' });
  await rpc(
    'mcp.legacy.tools',
    token,
    { id: 2, method: 'tools/list' },
    {
      headers: { 'MCP-Protocol-Version': '2025-11-25' },
    },
  );

  await rpc('mcp.discover', token, { id: 3, method: 'server/discover' }, { modern: true });
  await rpc(
    'mcp.modern.tools',
    token,
    { id: 4, method: 'tools/list' },
    {
      modern: true,
      shape: toolNames,
    },
  );
  await rpc(
    'mcp.modern.header-mismatch',
    token,
    { id: 5, method: 'tools/list' },
    {
      modern: true,
      headers: { 'Mcp-Method': 'tools/call' },
    },
  );
  await rpc('mcp.modern.unsupported-version', token, {
    id: 6,
    method: 'tools/list',
    params: { _meta: { 'io.modelcontextprotocol/protocolVersion': '1900-01-01' } },
  });
  await rpc(
    'mcp.modern.unknown-method',
    token,
    { id: 7, method: 'resources/list' },
    {
      modern: true,
    },
  );
  await tool('mcp.unknown-tool', token, 'wipe_everything', {}, { modern: true });

  await tool(
    'mcp.notify.reminders-off',
    token,
    'notify_user',
    { message: 'Un petit pas suffit.' },
    { modern: true },
  );
  await tool('mcp.get_changes.first', token, 'get_changes', {}, { modern: true });
  await tool('mcp.get_day', token, 'get_day', { date: '2030-01-15' }, { modern: true });
  await tool('mcp.bad-date', token, 'add_block', {
    date: '2030-02-30',
    start: '14:00',
    end: '15:00',
  });

  const device = await socket('mcp.device.connect');
  device.send({ t: 'hello', cursor: 0 });
  const catchUp = async () => ((await device.next('mcp.device.hello')).more ? catchUp() : null);
  await catchUp();

  const added = await tool(
    'mcp.add_block',
    token,
    'add_block',
    {
      date: '2030-01-16',
      start: '14:00',
      end: '15:30',
      title: 'Révision',
    },
    {
      modern: true,
      shape: (body) => {
        label(body.result.structuredContent.block.id, 'block-id');
        return body;
      },
    },
  );
  const blockId = added.result.structuredContent.block.id;
  await device.next('mcp.add_block.live', (message) => ({
    ...message,
    rows: message.rows.map((row) => ({ ...row, u: row.k === blockId ? '<now>' : row.u })),
  }));
  await tool('mcp.add_block.retry', token, 'add_block', {
    date: '2030-01-16',
    start: '14:00',
    end: '15:30',
    title: 'Révision',
  });

  // A device clock a minute ahead of the server's, within the lead the server accepts as is.
  const aheadAt = Date.now() + 60_000;
  const ahead = {
    c: 'tasks',
    k: 'smoke-task',
    v: {
      id: 'smoke-task',
      date: '2030-01-15',
      title: 'Lire un chapitre',
      done: false,
      priority: null,
      createdAt: 1,
    },
    u: aheadAt,
  };
  device.send({ t: 'push', id: 1, rows: [ahead] });
  await device.next('mcp.device.clock-ahead.ack');
  await tool('mcp.get_changes.device', token, 'get_changes', {});
  await tool('mcp.update_task', token, 'update_task', { id: 'smoke-task', done: true });
  // The assistant's write must still win: one millisecond after the device's version.
  await device.next('mcp.update_task.live', (message) => ({
    ...message,
    rows: message.rows.map((row) => ({ ...row, u: row.u === aheadAt + 1 ? '<ahead + 1>' : row.u })),
  }));
  await tool('mcp.get_changes.own', token, 'get_changes', {});

  const blocks = [
    { date: '2030-01-17', start: '09:00', end: '10:00', title: 'Maths' },
    { date: '2030-01-18', start: '10:00', end: '11:30', title: 'Anglais', remind: true },
  ];
  const bulk = await tool(
    'mcp.add_blocks',
    token,
    'add_blocks',
    { blocks },
    {
      modern: true,
      shape: (body) => {
        for (const entry of body.result.structuredContent.blocks) label(entry.id, 'bulk-block-id');
        return body;
      },
    },
  );
  const bulkIds = new Set(bulk.result.structuredContent.blocks.map((entry) => entry.id));
  await device.next('mcp.add_blocks.live', (message) => ({
    ...message,
    rows: message.rows.map((row) => ({ ...row, u: bulkIds.has(row.k) ? '<now>' : row.u })),
  }));
  await tool('mcp.add_blocks.retry', token, 'add_blocks', { blocks });
  await tool('mcp.add_blocks.refused', token, 'add_blocks', {
    blocks: [...blocks, { date: '2030-01-19', start: '12:00', end: '11:00' }],
  });
  await tool(
    'mcp.add_tasks',
    token,
    'add_tasks',
    {
      tasks: [
        { title: 'Fiche', date: '2030-01-17', priority: 1 },
        { title: 'Relire', date: '2030-01-17' },
      ],
    },
    {
      shape: (body) => {
        for (const entry of body.result.structuredContent.tasks) label(entry.id, 'bulk-task-id');
        return body;
      },
    },
  );
  await device.next('mcp.add_tasks.live', (message) => ({
    ...message,
    rows: message.rows.map((row) => ({
      ...row,
      u: '<now>',
      v: { ...row.v, createdAt: row.v.createdAt - message.rows[0].v.createdAt },
    })),
  }));
  device.close();
  await tool('mcp.get_range', token, 'get_range', { from: '2030-01-15', to: '2030-01-20' });
  await tool('mcp.find_free_slots', token, 'find_free_slots', {
    from: '2030-01-16',
    to: '2030-01-17',
    minutes: 60,
    earliest: '09:00',
    latest: '18:00',
  });
  await tool('mcp.search', token, 'search', { query: 'revision' });
  await tool('mcp.get_workload', token, 'get_workload', { from: '2030-01-15', to: '2030-01-20' });
  await tool(
    'mcp.add_recurring_block',
    token,
    'add_recurring_block',
    {
      from: '2030-01-21',
      until: '2030-02-04',
      weekdays: ['lundi'],
      everyWeeks: 2,
      start: '09:00',
      end: '10:00',
      title: 'Révision régulière',
    },
    {
      shape: (body) => {
        for (const entry of body.result.structuredContent.blocks)
          label(entry.id, 'recurring-block-id');
        return body;
      },
    },
  );
  await tool(
    'mcp.add_subject',
    token,
    'add_subject',
    { name: 'Physique', color: 'sky' },
    {
      shape: (body) => {
        label(body.result.structuredContent.subject.id, 'new-subject-id');
        return body;
      },
    },
  );
  await tool('mcp.update_subject', token, 'update_subject', {
    subject: 'Physique',
    name: 'Physique appliquée',
    color: 'mint',
  });
  await tool('mcp.batch_operations', token, 'batch_operations', {
    operations: [
      { tool: 'update_task', arguments: { id: 'smoke-task', title: 'Chapitre lu' } },
      { tool: 'update_subject', arguments: { subject: 'Physique appliquée', color: 'peach' } },
    ],
  });
  await tool('mcp.after-batch', token, 'search', { query: 'chapitre lu' });
  await tool('mcp.subjects-after-batch', token, 'list_subjects', {});
}

async function checkToken(step, token) {
  await rpc(
    step,
    token,
    { id: 1, method: 'tools/list' },
    {
      headers: { 'MCP-Protocol-Version': '2025-11-25' },
      shape: (body) => (body?.result ? toolNames(body) : body),
    },
  );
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
  const key = await auth();
  await feed();
  await sync();
  const connection = await oauth(key);
  await mcp(connection);
  await rotation(connection);
  await revocation(connection);
  await guards();
  compare();
} catch (error) {
  console.error(error);
  process.exitCode = 1;
} finally {
  for (const ws of sockets) ws.close();
}
