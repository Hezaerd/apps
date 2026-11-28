import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { createServer } from 'node:http';

import { base, closeSockets, inviteCode, signUp, socket } from './client.mts';

const resource = new URL('/mcp', base).href;
const metadata = new URL('/.well-known/oauth-protected-resource', base).href;
const protocolVersion = '2025-11-25';
let rpcId = 0;

async function http(path: string, status: number, init?: RequestInit) {
  const response = await fetch(new URL(path, base), {
    signal: AbortSignal.timeout(15_000),
    ...init,
  });
  assert.equal(response.status, status, `${init?.method ?? 'GET'} ${path}`);
  const json = response.headers.get('content-type')?.includes('application/json');
  return { body: json ? await response.json() : await response.text(), headers: response.headers };
}

const post = (body: object): RequestInit => ({
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
});

const tokenRequest = (body: Record<string, string>, status = 200) =>
  http('/oauth/token', status, { method: 'POST', body: new URLSearchParams(body) });

function rpc(access: string | undefined, method: string, params?: object, status = 200) {
  const init = post({
    jsonrpc: '2.0',
    id: method.startsWith('notifications/') ? undefined : ++rpcId,
    method,
    params,
  });
  const headers = new Headers(init.headers);
  headers.set('Accept', 'application/json, text/event-stream');
  if (method !== 'initialize') headers.set('MCP-Protocol-Version', protocolVersion);
  if (access) headers.set('Authorization', `Bearer ${access}`);
  return http('/mcp', status, { ...init, headers });
}

async function tool(access: string, name: string, args: object = {}, isError = false) {
  const { body } = await rpc(access, 'tools/call', { name, arguments: args });
  assert.ok(body.result, name);
  assert.equal(body.result.isError ?? false, isError, name);
  const text = JSON.parse(body.result.content[0].text);
  if (!isError) assert.deepEqual(text, body.result.structuredContent, name);
  return text;
}

async function seedChore(member, id: string, title: string) {
  const connection = await socket(member.client);
  await connection.hello(0);
  connection.send({
    t: 'push',
    id: 1,
    rows: [
      {
        c: 'chores',
        k: id,
        u: Date.now(),
        v: {
          id,
          title,
          emoji: '🍴',
          schedule: { kind: 'days', days: [0, 1, 2, 3, 4, 5, 6], every: 1 },
          start: '2020-01-01',
          times: ['19:30'],
          turns: 'each',
          rotation: [member.id],
          remind: false,
          archived: false,
        },
      },
    ],
  });
  const ack = await connection.next('chore seed ack');
  assert.equal(ack.t, 'ack');
  assert.ok(ack.range);
  return connection;
}

async function main() {
  const discovery = await http(metadata, 200);
  assert.deepEqual(discovery.body, {
    resource,
    authorization_servers: [base.origin],
    bearer_methods_supported: ['header'],
    resource_name: 'Colibri',
  });
  assert.deepEqual((await http(`${metadata}/mcp`, 200)).body, discovery.body);
  const { body: server } = await http('/.well-known/oauth-authorization-server', 200);
  assert.equal(server.issuer, base.origin);
  assert.equal(server.authorization_endpoint, new URL('/autoriser', base).href);
  assert.equal(server.registration_endpoint, new URL('/oauth/register', base).href);
  assert.equal(server.token_endpoint, new URL('/oauth/token', base).href);
  assert.deepEqual(server.code_challenge_methods_supported, ['S256']);
  const preflight = await http('/mcp', 204, {
    method: 'OPTIONS',
    headers: {
      Origin: 'https://assistant.example',
      'Access-Control-Request-Method': 'POST',
      'Access-Control-Request-Headers': 'authorization, content-type',
    },
  });
  assert.equal(preflight.headers.get('Access-Control-Allow-Origin'), '*');
  assert.equal(preflight.headers.has('Access-Control-Allow-Credentials'), false);
  await http('/mcp', 405);
  const unauthenticated = await rpc(undefined, 'initialize', { protocolVersion }, 401);
  assert.equal(
    unauthenticated.headers.get('WWW-Authenticate'),
    `Bearer resource_metadata="${metadata}"`,
  );
  console.log('✓ Discovery, CORS, and bearer challenge');

  const timeZone = 'America/Puerto_Rico';
  const a = await signUp('Aline', 'rose', { householdName: 'Maison A', timeZone });
  const b = await signUp('Benoît', 'ciel', { householdName: 'Maison B', timeZone });
  const syncA = await seedChore(a, 'chore-a', 'Mettre la table');
  await seedChore(b, 'chore-b', 'Sortir les poubelles');

  const redirect_uri = 'http://127.0.0.1:6100/callback?client=smoke';
  const { body: registered } = await http(
    server.registration_endpoint,
    201,
    post({
      client_name: 'Assistant smoke',
      redirect_uris: [redirect_uri],
      token_endpoint_auth_method: 'none',
    }),
  );
  assert.equal(registered.token_endpoint_auth_method, 'none');
  assert.deepEqual(registered.redirect_uris, [redirect_uri]);
  const client_id = registered.client_id;
  const code_verifier = randomBytes(32).toString('base64url');
  const params = {
    client_id,
    redirect_uri,
    resource,
    response_type: 'code',
    code_challenge_method: 'S256',
    code_challenge: createHash('sha256').update(code_verifier).digest('base64url'),
    state: '0001 + smoke & state',
  };
  const requestPath = (input = params) => `/api/oauth/request?${new URLSearchParams(input)}`;
  const { body: consent, status: consentStatus } = await a.client.http(requestPath());
  assert.equal(consentStatus, 200);
  assert.deepEqual(consent, {
    clientName: 'Assistant smoke',
    householdName: 'Maison A',
    memberName: 'Aline',
  });
  await http(requestPath(), 401);
  const wrong = { ...params, redirect_uri: 'https://other.example/callback' };
  assert.equal((await a.client.http(requestPath(wrong))).status, 400);
  const unregistered = await a.client.http('/api/oauth/approve', 'POST', {
    ...wrong,
    approve: true,
  });
  assert.deepEqual(unregistered, { status: 400, body: { error: 'invalid_client_or_redirect' } });
  const approval = async (member, approve: boolean) => {
    const answer = await member.client.http('/api/oauth/approve', 'POST', { ...params, approve });
    assert.equal(answer.status, 200);
    const redirect = new URL(answer.body.redirect);
    assert.equal(`${redirect.origin}${redirect.pathname}`, 'http://127.0.0.1:6100/callback');
    assert.equal(redirect.searchParams.get('client'), 'smoke');
    assert.equal(redirect.searchParams.get('state'), params.state);
    assert.equal(redirect.searchParams.get('iss'), base.origin);
    return redirect.searchParams;
  };
  const denied = await approval(a, false);
  assert.equal(denied.get('error'), 'access_denied');
  assert.equal(denied.has('code'), false);
  const issued = await approval(a, true);
  const code = issued.get('code');
  assert.ok(code);
  console.log(
    '✓ Public registration, passkey-session consent, refusal, and exact redirect matching',
  );

  const exchange = {
    grant_type: 'authorization_code',
    client_id,
    redirect_uri,
    code,
    code_verifier,
    resource,
  };
  const bad = await tokenRequest(
    { ...exchange, code_verifier: randomBytes(32).toString('base64url') },
    400,
  );
  assert.equal(bad.body.error, 'invalid_grant');
  const { body: oauth } = await tokenRequest(exchange);
  assert.equal(oauth.token_type, 'Bearer');
  assert.equal(oauth.expires_in, 3600);
  assert.equal((await tokenRequest(exchange, 400)).body.error, 'invalid_grant');
  console.log('✓ PKCE rejects the wrong verifier and exchanges the code only once');

  const access = oauth.access_token;
  const { body: initialized } = await rpc(access, 'initialize', {
    protocolVersion,
    capabilities: {},
    clientInfo: { name: 'colibri-smoke', version: '1' },
  });
  assert.equal(initialized.result.protocolVersion, protocolVersion);
  assert.equal(initialized.result.serverInfo.name, 'colibri');
  const notification = await rpc(access, 'notifications/initialized', {}, 202);
  assert.equal(notification.body, '');
  const { body: listed } = await rpc(access, 'tools/list', {});
  assert.equal(listed.result.tools.length, 10);
  const household = await tool(access, 'get_household');
  assert.equal(household.name, 'Maison A');
  assert.deepEqual(household.members, [{ id: a.id, name: 'Aline', isMe: true }]);
  const day = await tool(access, 'get_day');
  assert.equal(day.date, household.today);
  assert.equal(day.occurrences.length, 1);
  const occurrence = day.occurrences[0];
  assert.equal(occurrence.title, 'Mettre la table');
  assert.equal(occurrence.isMine, true);
  assert.equal(occurrence.done, false);
  assert.equal((await tool(access, 'list_chores')).chores[0].id, 'chore-a');
  console.log('✓ MCP initialize, notifications, tool discovery, and household-local chores');

  const groceries = await tool(access, 'add_groceries', { items: [{ name: 'Pommes', qty: '4' }] });
  const groceryUpdate = await syncA.next('live agent groceries');
  assert.equal(groceryUpdate.t, 'rows');
  assert.deepEqual(
    groceryUpdate.rows.map(({ c, k, v }) => ({ c, k, v })),
    [
      {
        c: 'groceries',
        k: 'pommes',
        v: {
          id: 'pommes',
          name: 'Pommes',
          qty: '4',
          status: 'needed',
          by: a.id,
          aisle: 'fruits-legumes',
        },
      },
    ],
  );
  assert.deepEqual((await tool(access, 'list_groceries')).items, groceries.items);
  const stocked = await tool(access, 'update_grocery', { id: 'pommes', status: 'stocked' });
  assert.equal(stocked.item.status, 'stocked');
  assert.equal((await syncA.next('live agent grocery status')).rows[0].v.status, 'stocked');
  assert.deepEqual((await tool(access, 'list_groceries')).items, []);
  assert.equal((await tool(access, 'list_groceries', { include_stocked: true })).items.length, 1);
  await tool(access, 'complete_chore', { key: occurrence.key });
  const completionUpdate = await syncA.next('live agent completion');
  assert.equal(completionUpdate.t, 'rows');
  assert.equal(completionUpdate.rows[0].c, 'completions');
  assert.equal(completionUpdate.rows[0].k, occurrence.key);
  assert.equal(completionUpdate.rows[0].v.by, a.id);
  assert.equal((await tool(access, 'get_day')).occurrences[0].doneBy, 'Aline');
  assert.match((await tool(access, 'nudge', { key: occurrence.key }, true)).error, /^done:/);
  console.log('✓ Agent grocery and completion writes arrive on the live member sync socket');

  const created = await tool(access, 'create_chore', {
    title: 'Nettoyage des sols',
    schedule: { kind: 'free', every: 1 },
  });
  const createdUpdate = await syncA.next('live agent chore');
  assert.equal(createdUpdate.rows[0].c, 'chores');
  assert.equal(createdUpdate.rows[0].k, created.chore.id);
  assert.deepEqual(createdUpdate.rows[0].v.schedule, { kind: 'free', every: 1 });
  assert.deepEqual(createdUpdate.rows[0].v.rotation, [a.id]);
  const edited = await tool(access, 'update_chore', {
    id: created.chore.id,
    schedule: { kind: 'days', days: [6], every: 2 },
  });
  assert.deepEqual(edited.chore.schedule, { kind: 'days', days: [6], every: 2 });
  assert.equal((await syncA.next('live agent chore edit')).rows[0].v.schedule.every, 2);
  await tool(access, 'update_chore', { id: created.chore.id, archived: true });
  assert.equal((await syncA.next('live agent chore archive')).rows[0].v.archived, true);
  assert.deepEqual(
    (await tool(access, 'list_chores')).chores.map(({ id }) => id),
    ['chore-a'],
  );
  assert.match(
    (await tool(access, 'create_chore', { title: 'X', schedule: { kind: 'free', every: 0 } }, true))
      .error,
    /schedule/,
  );
  console.log('✓ Agent creates, edits and archives chores on the live member sync socket');

  const refresh = {
    grant_type: 'refresh_token',
    client_id,
    resource,
    refresh_token: oauth.refresh_token,
  };
  const { body: rotated } = await http('/oauth/token', 200, post(refresh));
  assert.notEqual(rotated.refresh_token, oauth.refresh_token);
  assert.notEqual(rotated.access_token, access);
  assert.equal((await tokenRequest(refresh, 400)).body.error, 'invalid_grant');
  await rpc(access, 'ping', {}, 401);
  await rpc(rotated.access_token, 'ping', {});
  const grants = await a.client.http('/api/agents');
  assert.equal(grants.status, 200);
  assert.equal(grants.body.length, 1);
  const grant = grants.body[0];
  assert.equal(grant.name, 'Assistant smoke');
  assert.equal(grant.kind, 'oauth');
  assert.equal(typeof grant.lastUsedAt, 'number');
  assert.deepEqual((await b.client.http('/api/agents')).body, []);
  await b.client.http('/api/agents/revoke', 'POST', { id: grant.id });
  await rpc(rotated.access_token, 'ping', {});
  assert.equal((await a.client.http('/api/agents/revoke', 'POST', { id: grant.id })).status, 200);
  await rpc(rotated.access_token, 'ping', {}, 401);
  assert.equal(
    (await tokenRequest({ ...refresh, refresh_token: rotated.refresh_token }, 400)).body.error,
    'invalid_grant',
  );
  console.log('✓ Refresh rotates both tokens and only the grant owner can revoke it');

  const personalA = await a.client.http('/api/agents/token', 'POST', { name: 'Jeton A' });
  assert.equal(personalA.status, 201);
  assert.equal(personalA.body.url, resource);
  assert.equal((await tool(personalA.body.token, 'get_household')).name, 'Maison A');
  const personalB = await b.client.http('/api/agents/token', 'POST', { name: 'Jeton B' });
  assert.equal(personalB.status, 201);
  const bDay = await tool(personalB.body.token, 'get_day');
  assert.deepEqual(
    bDay.occurrences.map(({ title }) => title),
    ['Sortir les poubelles'],
  );
  assert.deepEqual(
    (await tool(personalB.body.token, 'list_groceries', { include_stocked: true })).items,
    [],
  );
  assert.match(
    (
      await tool(
        personalA.body.token,
        'complete_chore',
        {
          key: bDay.occurrences[0].key,
        },
        true,
      )
    ).error,
    /Unknown chore/,
  );
  const personalGrants = await a.client.http('/api/agents');
  assert.deepEqual(
    personalGrants.body.map(({ kind, name }) => ({ kind, name })),
    [{ kind: 'token', name: 'Jeton A' }],
  );
  assert.equal(JSON.stringify(personalGrants.body).includes(personalA.body.token), false);
  console.log('✓ Personal tokens work and both households remain isolated');

  const removed = await signUp('Camille', 'menthe', { inviteCode: await inviteCode(b) });
  const removedToken = await removed.client.http('/api/agents/token', 'POST', {
    name: 'Jeton Camille',
  });
  assert.equal(removedToken.status, 201);
  const removedCode = (await approval(removed, true)).get('code');
  assert.ok(removedCode);
  await rpc(removedToken.body.token, 'ping', {});
  const removal = await b.client.http('/api/household/remove', 'POST', { memberId: removed.id });
  assert.equal(removal.status, 200);
  await rpc(removedToken.body.token, 'ping', {}, 401);
  assert.equal(
    (await tokenRequest({ ...exchange, code: removedCode }, 400)).body.error,
    'invalid_grant',
  );
  console.log('✓ Removing a member revokes their personal token and pending OAuth code');
  const documents = new Map<string, object>();
  const documentServer = createServer((request, response) => {
    const document = documents.get(request.url ?? '');
    response.writeHead(document ? 200 : 404, { 'Content-Type': 'application/json' });
    response.end(JSON.stringify(document ?? {}));
  });
  await new Promise<void>((resolve) => documentServer.listen(6200, '127.0.0.1', resolve));
  try {
    const documentId = 'http://localhost:6200/client.json';
    const documentRedirect = 'http://127.0.0.1:6100/callback?client=cimd';
    documents.set('/client.json', {
      client_id: documentId,
      client_name: 'Assistant CIMD',
      redirect_uris: [documentRedirect],
      token_endpoint_auth_method: 'none',
    });
    documents.set('/impostor.json', {
      client_id: documentId,
      redirect_uris: [documentRedirect],
    });
    assert.equal(server.client_id_metadata_document_supported, true);
    const verifier = randomBytes(32).toString('base64url');
    const documentParams = {
      ...params,
      client_id: documentId,
      redirect_uri: documentRedirect,
      code_challenge: createHash('sha256').update(verifier).digest('base64url'),
    };
    const documentConsent = await a.client.http(requestPath(documentParams));
    assert.equal(documentConsent.status, 200);
    assert.equal(documentConsent.body.clientName, 'Assistant CIMD');
    const impostor = { ...documentParams, client_id: 'http://localhost:6200/impostor.json' };
    assert.equal((await a.client.http(requestPath(impostor))).status, 400);
    const missing = { ...documentParams, client_id: 'http://localhost:6200/missing.json' };
    assert.equal((await a.client.http(requestPath(missing))).status, 400);
    const unlisted = { ...documentParams, redirect_uri: redirect_uri };
    assert.equal((await a.client.http(requestPath(unlisted))).status, 400);
    const answer = await a.client.http('/api/oauth/approve', 'POST', {
      ...documentParams,
      approve: true,
    });
    assert.equal(answer.status, 200);
    const documentCode = new URL(answer.body.redirect).searchParams.get('code');
    assert.ok(documentCode);
    const { body: documentTokens } = await tokenRequest({
      grant_type: 'authorization_code',
      client_id: documentId,
      redirect_uri: documentRedirect,
      code: documentCode,
      code_verifier: verifier,
      resource,
    });
    const connected = await tool(documentTokens.access_token, 'get_household');
    assert.equal(connected.name, 'Maison A');
    const { body: refreshed } = await tokenRequest({
      grant_type: 'refresh_token',
      client_id: documentId,
      refresh_token: documentTokens.refresh_token,
    });
    assert.ok(refreshed.access_token);
    const documentGrants = await a.client.http('/api/agents');
    assert.ok(
      documentGrants.body.some(({ kind, name }) => kind === 'oauth' && name === 'Assistant CIMD'),
    );
  } finally {
    documentServer.close();
  }
  console.log('✓ A client named by its metadata document connects without registering');
}

try {
  await main();
} finally {
  closeSockets();
}
