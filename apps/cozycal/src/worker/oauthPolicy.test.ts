import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  authorizationResponse,
  isTrustedMetadataUrl,
  parseAuthorizeRequest,
  parseMetadataDocument,
  parseRegistration,
  pinnedClient,
  pkceMatches,
  trustedRedirect,
} from './oauthPolicy.ts';

const PROD = 'https://cozycal.hezaerd.com';
const DEV = 'http://localhost:5173';
const STABLE = 'https://chatgpt.com/connector_platform_oauth_redirect';

/** ChatGPT's client ID metadata document as https://chatgpt.com/oauth/client.json served it on 2026-11-14. */
const CHATGPT_DOCUMENT = {
  client_id: 'https://chatgpt.com/oauth/client.json',
  client_uri: 'https://chatgpt.com/',
  redirect_uris: ['https://chatgpt.com/connector_platform_oauth_redirect'],
  token_endpoint_auth_method: 'private_key_jwt',
  token_endpoint_auth_methods_supported: ['none', 'private_key_jwt'],
  grant_types: [
    'authorization_code',
    'refresh_token',
    'urn:ietf:params:oauth:grant-type:jwt-bearer',
  ],
  response_types: ['code'],
  client_name: 'ChatGPT',
  logo_uri: 'https://persistent.oaistatic.com/sonic/misc/openai-logo.png',
  token_endpoint_auth_signing_alg: 'RS256',
  jwks_uri: 'https://chatgpt.com/oauth/jwks.json',
};

test('PKCE accepts the RFC 7636 Appendix B verifier and nothing else', async () => {
  const challenge = 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM';
  assert.equal(await pkceMatches('dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk', challenge), true);
  assert.equal(await pkceMatches('dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXl', challenge), false);
  assert.equal(await pkceMatches('short', challenge), false);
});

test('only ChatGPT redirect URIs are trusted in production, near misses included', () => {
  assert.equal(trustedRedirect(STABLE, PROD)?.name, 'ChatGPT');
  assert.equal(
    trustedRedirect('https://chatgpt.com/connector/oauth/abc_123-x', PROD)?.name,
    'ChatGPT',
  );
  for (const nearMiss of [
    'https://chatgpt.com/connector_platform_oauth_redirect/',
    'https://chatgpt.com/connector_platform_oauth_redirect?x=1',
    'https://chatgpt.com/connector_platform_oauth_redirect#x',
    'http://chatgpt.com/connector_platform_oauth_redirect',
    'https://chatgpt.com.evil.example/connector_platform_oauth_redirect',
    'https://evil.example/https://chatgpt.com/connector_platform_oauth_redirect',
    'https://user@chatgpt.com/connector_platform_oauth_redirect',
    'https://CHATGPT.com/connector_platform_oauth_redirect',
    'https://chatgpt.com/connector/oauthX',
    'https://chatgpt.com/connector/oauth/',
    'https://chatgpt.com/connector/oauth/a/b',
    'https://chatgpt.com/connector/oauth/../evil',
    'https://chatgpt.com/connector/oauth/a?next=https://evil.example',
    'http://localhost:6274/oauth/callback',
    'not a url',
  ]) {
    assert.equal(trustedRedirect(nearMiss, PROD), null, nearMiss);
  }
});

test('loopback redirects are trusted only while the server itself runs on localhost', () => {
  assert.equal(
    trustedRedirect('http://localhost:6274/oauth/callback', DEV)?.name,
    'Client de test',
  );
  assert.equal(trustedRedirect('http://127.0.0.1:8090/callback', DEV)?.name, 'Client de test');
  assert.equal(trustedRedirect('https://localhost:6274/callback', DEV), null);
  assert.equal(trustedRedirect('http://localhost.evil.example/callback', DEV), null);
});

test('ChatGPT’s real metadata document is accepted for public-client exchange', () => {
  const url = CHATGPT_DOCUMENT.client_id;
  assert.ok(isTrustedMetadataUrl(url));
  assert.ok(isTrustedMetadataUrl('https://chatgpt.com/oauth/abc123/client.json'));
  assert.ok(!isTrustedMetadataUrl('https://chatgpt.com/oauth/client.json?x=1'));
  assert.ok(!isTrustedMetadataUrl('https://evil.example/oauth/client.json'));
  assert.deepEqual(parseMetadataDocument(url, CHATGPT_DOCUMENT, PROD), {
    id: url,
    redirectUris: [STABLE],
  });
});

test('a metadata document is refused when it names another URL, an untrusted redirect or no public method', () => {
  const url = CHATGPT_DOCUMENT.client_id;
  assert.equal(
    parseMetadataDocument(
      url,
      { ...CHATGPT_DOCUMENT, client_id: 'https://chatgpt.com/other.json' },
      PROD,
    ),
    null,
  );
  assert.equal(
    parseMetadataDocument(
      url,
      { ...CHATGPT_DOCUMENT, redirect_uris: [STABLE, 'https://evil.example/cb'] },
      PROD,
    ),
    null,
  );
  assert.equal(
    parseMetadataDocument(
      url,
      { ...CHATGPT_DOCUMENT, token_endpoint_auth_methods_supported: ['private_key_jwt'] },
      PROD,
    ),
    null,
  );
  const { token_endpoint_auth_methods_supported: _, ...singularOnly } = CHATGPT_DOCUMENT;
  assert.equal(parseMetadataDocument(url, singularOnly, PROD), null);
  assert.equal(parseMetadataDocument(url, 'not json', PROD), null);
});

test('registration takes only trusted redirect URIs and public clients', () => {
  assert.deepEqual(
    parseRegistration({ redirect_uris: [STABLE], token_endpoint_auth_method: 'none' }, PROD),
    {
      redirectUris: [STABLE],
    },
  );
  assert.deepEqual(
    parseRegistration({ redirect_uris: [STABLE, 'https://evil.example/cb'] }, PROD),
    {
      error: 'invalid_redirect_uri',
    },
  );
  assert.deepEqual(
    parseRegistration(
      { redirect_uris: [STABLE], token_endpoint_auth_method: 'client_secret_basic' },
      PROD,
    ),
    { error: 'invalid_client_metadata' },
  );
  assert.deepEqual(parseRegistration({}, PROD), { error: 'invalid_redirect_uri' });
});

const client = { id: 'client-1', redirectUris: [STABLE] };
const goodQuery = () =>
  new URLSearchParams({
    response_type: 'code',
    client_id: 'client-1',
    redirect_uri: STABLE,
    code_challenge: 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM',
    code_challenge_method: 'S256',
    state: 'xyz',
    resource: `${PROD}/mcp`,
  });
const withParam = (name: string, value: string | null) => {
  const query = goodQuery();
  if (value === null) query.delete(name);
  else query.set(name, value);
  return query;
};

test('a valid authorize request names the assistant from the trusted list', () => {
  const parsed = parseAuthorizeRequest(goodQuery(), client, PROD);
  assert.ok('checked' in parsed);
  assert.equal(parsed.assistant, 'ChatGPT');
  assert.equal(parsed.resource, `${PROD}/mcp`);
  const defaulted = parseAuthorizeRequest(withParam('resource', null), client, PROD);
  assert.ok('checked' in defaulted && defaulted.resource === `${PROD}/mcp`);
});

test('a bad client or redirect URI is shown on the page, never sent to the redirect URI', () => {
  assert.deepEqual(parseAuthorizeRequest(goodQuery(), null, PROD), {
    kind: 'show',
    reason: 'unknown_client',
  });
  for (const redirect of [`${STABLE}/`, 'https://chatgpt.com/connector/oauth/abc']) {
    assert.deepEqual(parseAuthorizeRequest(withParam('redirect_uri', redirect), client, PROD), {
      kind: 'show',
      reason: 'bad_redirect_uri',
    });
  }
});

test('other problems go back to the redirect URI with their OAuth error', () => {
  const cases: Array<[string, string | null, string]> = [
    ['code_challenge_method', 'plain', 'invalid_request'],
    ['code_challenge_method', null, 'invalid_request'],
    ['code_challenge', null, 'invalid_request'],
    ['response_type', 'token', 'unsupported_response_type'],
    ['resource', 'https://evil.example/mcp', 'invalid_target'],
    ['resource', `${PROD}/mcp/`, 'invalid_target'],
  ];
  for (const [name, value, error] of cases) {
    assert.deepEqual(
      parseAuthorizeRequest(withParam(name, value), client, PROD),
      { kind: 'redirect', redirectUri: STABLE, state: 'xyz', error },
      `${name}=${value}`,
    );
  }
});

test('every authorization response carries iss and the state', () => {
  const ok = new URL(authorizationResponse(STABLE, { code: 'czc_abc' }, 'xyz', PROD));
  assert.deepEqual(Object.fromEntries(ok.searchParams), {
    code: 'czc_abc',
    state: 'xyz',
    iss: PROD,
  });
  const denied = new URL(authorizationResponse(STABLE, { error: 'access_denied' }, null, PROD));
  assert.deepEqual(Object.fromEntries(denied.searchParams), { error: 'access_denied', iss: PROD });
});

test('ChatGPT’s document has a pinned copy for when it cannot be fetched, and no other client does', () => {
  assert.deepEqual(pinnedClient(CHATGPT_DOCUMENT.client_id), {
    id: CHATGPT_DOCUMENT.client_id,
    redirectUris: CHATGPT_DOCUMENT.redirect_uris,
  });
  assert.equal(pinnedClient('https://chatgpt.com/oauth/abc123/client.json'), null);
});
