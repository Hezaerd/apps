import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  authorizationResponse,
  destinationOf,
  isMetadataDocumentUrl,
  parseAuthorizeRequest,
  parseMetadataDocument,
  parseRegistration,
  pinnedClient,
  pkceMatches,
  redirectMatches,
  sanitizeClientName,
} from './oauthPolicy.ts';

const PROD = 'https://cozycal.hezaerd.com';
const STABLE = 'https://chatgpt.com/connector_platform_oauth_redirect';
const CHATGPT_DOCUMENT = {
  client_id: 'https://chatgpt.com/oauth/client.json',
  redirect_uris: [STABLE],
  token_endpoint_auth_method: 'private_key_jwt',
  token_endpoint_auth_methods_supported: ['none', 'private_key_jwt'],
};
const client = { id: 'client-1', name: null, redirectUris: [STABLE] };
const goodQuery = () =>
  new URLSearchParams({
    response_type: 'code',
    client_id: client.id,
    redirect_uri: STABLE,
    code_challenge: 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM',
    code_challenge_method: 'S256',
    state: 'xyz',
    resource: `${PROD}/mcp`,
  });

test('destinations depend on the redirect host', () => {
  assert.deepEqual(destinationOf(STABLE), {
    kind: 'assistant',
    name: 'ChatGPT',
    host: 'chatgpt.com',
  });
  for (const host of ['claude.ai', 'claude.com'])
    assert.deepEqual(destinationOf(`https://${host}/api/mcp/auth_callback`), {
      kind: 'assistant',
      name: 'Claude',
      host,
    });
  for (const host of ['cursor.com', 'evil.example', 'sub.claude.ai', 'chatgpt.com.evil.example'])
    assert.deepEqual(destinationOf(`https://${host}/x`), { kind: 'site', host });
  for (const uri of ['http://127.0.0.1:1234/cb', 'http://localhost/cb', 'http://[::1]:5/cb'])
    assert.deepEqual(destinationOf(uri), { kind: 'device', app: null });
  for (const uri of [
    'not a url',
    'http://evil.example/cb',
    'cursor://callback',
    'javascript:alert(1)',
    'https://user@claude.ai/cb',
    'http://user@localhost/cb',
    'https://claude.ai/cb#x',
    'https://claude.ai/cb#',
  ])
    assert.equal(destinationOf(uri), null, uri);
});

test('metadata document URLs allow external HTTPS documents without IP literals', () => {
  for (const uri of [
    'https://claude.ai/oauth/claude-code-client-metadata',
    CHATGPT_DOCUMENT.client_id,
    'https://cursor.com/client.json',
  ])
    assert.ok(isMetadataDocumentUrl(uri, PROD));
  for (const uri of [
    'http://claude.ai/client.json',
    `${PROD}/client.json`,
    'https://127.0.0.1/client.json',
    'https://[::1]/client.json',
    'https://2130706433/client.json',
    'https://claude.ai',
    'https://claude.ai/',
    'https://user@claude.ai/client.json',
    'https://claude.ai/client.json#',
  ])
    assert.equal(isMetadataDocumentUrl(uri, PROD), false, uri);
});

test('Claude Code can choose its loopback port in production', () => {
  const id = 'https://claude.ai/oauth/claude-code-client-metadata';
  const resolved = parseMetadataDocument(id, {
    client_id: id,
    client_name: 'Claude Code',
    redirect_uris: ['http://localhost/callback', 'http://127.0.0.1/callback'],
    token_endpoint_auth_method: 'none',
  });
  assert.ok(resolved);
  for (const host of ['localhost', '127.0.0.1']) {
    const query = goodQuery();
    query.set('client_id', id);
    query.set('redirect_uri', `http://${host}:3118/callback`);
    const parsed = parseAuthorizeRequest(query, resolved, PROD);
    assert.ok('checked' in parsed);
    assert.deepEqual(parsed.destination, { kind: 'device', app: 'Claude Code (claude.ai)' });
    assert.equal(parsed.redirectUri, `http://${host}:3118/callback`);
    query.set('redirect_uri', `http://${host}:3118/other`);
    assert.deepEqual(parseAuthorizeRequest(query, resolved, PROD), {
      kind: 'show',
      reason: 'bad_redirect_uri',
    });
  }
  for (const uri of [
    'http://localhost:3118/other',
    'http://localhost:3118/callback?x=1',
    'http://127.0.0.1:3118/callback',
    'https://localhost:3118/callback',
  ])
    assert.equal(redirectMatches('http://localhost/callback', uri), false, uri);
  assert.equal(
    redirectMatches('https://cursor.com/callback', 'https://cursor.com:444/callback'),
    false,
  );
});

test('ChatGPT metadata and its pinned fallback still work', () => {
  assert.deepEqual(parseMetadataDocument(CHATGPT_DOCUMENT.client_id, CHATGPT_DOCUMENT), {
    id: CHATGPT_DOCUMENT.client_id,
    name: null,
    redirectUris: [STABLE],
  });
  assert.deepEqual(pinnedClient(CHATGPT_DOCUMENT.client_id), {
    id: CHATGPT_DOCUMENT.client_id,
    name: null,
    redirectUris: [STABLE],
  });
  assert.equal(pinnedClient('https://claude.ai/client.json'), null);
  for (const change of [
    { client_id: 'https://other.example/client.json' },
    { redirect_uris: [STABLE, 'http://evil.example/cb'] },
    { token_endpoint_auth_methods_supported: ['private_key_jwt'] },
  ])
    assert.equal(
      parseMetadataDocument(CHATGPT_DOCUMENT.client_id, { ...CHATGPT_DOCUMENT, ...change }),
      null,
    );
  const { token_endpoint_auth_methods_supported: _, ...singular } = CHATGPT_DOCUMENT;
  assert.equal(parseMetadataDocument(CHATGPT_DOCUMENT.client_id, singular), null);
  assert.equal(parseMetadataDocument(CHATGPT_DOCUMENT.client_id, 'not json'), null);
});

test('registration accepts HTTPS sites and loopback public clients and ignores client_name', () => {
  const uris = [STABLE, 'https://evil.example/cb', 'http://localhost/callback'];
  assert.deepEqual(
    parseRegistration({
      redirect_uris: uris,
      token_endpoint_auth_method: 'none',
      client_name: 'ChatGPT',
    }),
    { redirectUris: uris },
  );
  for (const body of [
    {},
    { redirect_uris: [] },
    { redirect_uris: ['http://evil.example/cb'] },
    { redirect_uris: ['cursor://callback'] },
    { redirect_uris: [12] },
  ])
    assert.deepEqual(parseRegistration(body), { error: 'invalid_redirect_uri' });
  assert.deepEqual(
    parseRegistration({
      redirect_uris: [STABLE],
      token_endpoint_auth_method: 'client_secret_basic',
    }),
    { error: 'invalid_client_metadata' },
  );
  assert.deepEqual(parseRegistration(null), { error: 'invalid_client_metadata' });
});

test('authorize names the destination and defaults the resource', () => {
  const query = goodQuery();
  query.delete('resource');
  const parsed = parseAuthorizeRequest(query, client, PROD);
  assert.ok('checked' in parsed);
  assert.deepEqual(parsed.destination, destinationOf(STABLE));
  assert.equal(parsed.resource, `${PROD}/mcp`);
});

test('bad clients and redirects never receive an OAuth response', () => {
  assert.deepEqual(parseAuthorizeRequest(goodQuery(), null, PROD), {
    kind: 'show',
    reason: 'unknown_client',
  });
  for (const uri of [`${STABLE}/`, 'https://evil.example/cb', 'http://evil.example/cb']) {
    const query = goodQuery();
    query.set('redirect_uri', uri);
    assert.deepEqual(parseAuthorizeRequest(query, client, PROD), {
      kind: 'show',
      reason: 'bad_redirect_uri',
    });
  }
});

test('other authorize problems return the OAuth error to the checked redirect', () => {
  for (const [name, value, error] of [
    ['code_challenge_method', 'plain', 'invalid_request'],
    ['code_challenge', '', 'invalid_request'],
    ['response_type', 'token', 'unsupported_response_type'],
    ['resource', 'https://evil.example/mcp', 'invalid_target'],
  ]) {
    const query = goodQuery();
    query.set(name, value);
    assert.deepEqual(parseAuthorizeRequest(query, client, PROD), {
      kind: 'redirect',
      redirectUri: STABLE,
      state: 'xyz',
      error,
    });
  }
});

test('PKCE accepts the RFC 7636 verifier', async () => {
  const challenge = goodQuery().get('code_challenge')!;
  assert.equal(await pkceMatches('dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk', challenge), true);
  assert.equal(await pkceMatches('dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXl', challenge), false);
  assert.equal(await pkceMatches('short', challenge), false);
});

test('authorization responses carry issuer and state', () => {
  assert.deepEqual(
    Object.fromEntries(
      new URL(authorizationResponse(STABLE, { code: 'czc_abc' }, 'xyz', PROD)).searchParams,
    ),
    { code: 'czc_abc', state: 'xyz', iss: PROD },
  );
  assert.deepEqual(
    Object.fromEntries(
      new URL(authorizationResponse(STABLE, { error: 'access_denied' }, null, PROD)).searchParams,
    ),
    { error: 'access_denied', iss: PROD },
  );
});

test('client names discard controls, normalize spaces, and truncate by Unicode character', () => {
  for (const value of [undefined, null, 42, {}, '', '   ', '\u0000\u200b'])
    assert.equal(sanitizeClientName(value), null);
  assert.equal(sanitizeClientName('  Claude\u0000\u200b Code  '), 'Claude Code');
  assert.equal(sanitizeClientName('  Claude   Code\u00a0 CLI '), 'Claude Code CLI');
  assert.equal(sanitizeClientName('a'.repeat(40)), 'a'.repeat(40));
  assert.equal(sanitizeClientName('a'.repeat(41)), `${'a'.repeat(40)}…`);
  assert.equal(sanitizeClientName('😀'.repeat(41)), `${'😀'.repeat(40)}…`);
});

test('metadata names never override a site or assistant destination', () => {
  for (const redirect of [STABLE, 'https://example.com/callback']) {
    const query = goodQuery();
    query.set('redirect_uri', redirect);
    const parsed = parseAuthorizeRequest(
      query,
      { ...client, name: 'Other app (example.com)', redirectUris: [redirect] },
      PROD,
    );
    assert.ok('checked' in parsed);
    assert.deepEqual(parsed.destination, destinationOf(redirect));
  }
  for (const resolved of [
    pinnedClient(CHATGPT_DOCUMENT.client_id),
    parseMetadataDocument(CHATGPT_DOCUMENT.client_id, {
      ...CHATGPT_DOCUMENT,
      client_name: 'Self-declared',
    }),
  ]) {
    const query = goodQuery();
    query.set('client_id', CHATGPT_DOCUMENT.client_id);
    const parsed = parseAuthorizeRequest(query, resolved, PROD);
    assert.ok('checked' in parsed);
    assert.deepEqual(parsed.destination, {
      kind: 'assistant',
      name: 'ChatGPT',
      host: 'chatgpt.com',
    });
  }
});

test('metadata documents qualify only sanitized names with their own hostname', () => {
  const id = 'https://apps.example:8443/client.json';
  const document = {
    client_id: id,
    redirect_uris: ['http://localhost/callback'],
    token_endpoint_auth_method: 'none',
  };
  for (const client_name of [undefined, null, 123, {}, '', '  ', '\u0000\u200b']) {
    assert.equal(parseMetadataDocument(id, { ...document, client_name })?.name, null);
  }
  assert.equal(
    parseMetadataDocument(id, { ...document, client_name: '  Claude\u0000\u200b   Code ' })?.name,
    'Claude Code (apps.example)',
  );
  assert.equal(
    parseMetadataDocument(id, { ...document, client_name: 'x'.repeat(41) })?.name,
    `${'x'.repeat(40)}… (apps.example)`,
  );
});
