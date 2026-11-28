import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  clientDocumentUrl,
  parseClientDocument,
  pkceChallenge,
  validAuthorization,
  validRedirectUri,
} from './oauth.ts';

test('PKCE uses the RFC 7636 S256 encoding', async () => {
  assert.equal(
    await pkceChallenge('dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk'),
    'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM',
  );
});

test('redirects allow HTTPS and explicit HTTP loopback hosts', () => {
  for (const uri of [
    'https://client.example/callback?source=colibri',
    'http://localhost:1234/callback',
    'http://127.0.0.1/callback',
  ]) {
    assert.equal(validRedirectUri(uri), true, uri);
  }
  for (const uri of [
    'http://client.example/callback',
    'http://127.1/callback',
    'http://localhost.evil.test/callback',
    'http://localhost@evil.test/callback',
    'https://user@client.example/callback',
    'https://client.example/callback#',
    'https://client.example/call back',
    'javascript:alert(1)',
    '//client.example/callback',
  ]) {
    assert.equal(validRedirectUri(uri), false, uri);
  }
});

test('consent requires a code request, S256 and the Colibri resource if supplied', () => {
  const origin = 'https://colibri.example';
  const params = {
    client_id: 'mcp-client',
    redirect_uri: 'https://client.example/callback',
    response_type: 'code',
    code_challenge: 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM',
    code_challenge_method: 'S256',
    state: 'keep this verbatim',
  };
  assert.deepEqual(validAuthorization(params, origin), params);
  assert.equal(
    validAuthorization({ ...params, resource: `${origin}/mcp` }, origin).resource,
    `${origin}/mcp`,
  );
  assert.throws(
    () => validAuthorization({ ...params, resource: 'https://other.example/mcp' }, origin),
    /invalid_target/,
  );
  for (const override of [
    { redirect_uri: undefined },
    { code_challenge_method: 'plain' },
    { code_challenge: 'too-short' },
    { response_type: 'token' },
  ]) {
    assert.throws(() => validAuthorization({ ...params, ...override }, origin), /invalid_request/);
  }
});

test('a client may be named by the HTTPS address of its metadata document', () => {
  for (const id of ['https://chatgpt.com/oauth/client.json', 'https://client.example/a?v=1']) {
    assert.equal(clientDocumentUrl(id, false)?.href, id, id);
  }
  for (const id of [
    'mcp-client',
    '3f0c1d2e-0000-4000-8000-000000000000',
    'https://client.example',
    'https://client.example/',
    'https://client.example/a/../b',
    'https://client.example/a#b',
    'https://user@client.example/a',
    'HTTPS://client.example/a',
    'http://client.example/a',
    'http://localhost:6200/client.json',
  ]) {
    assert.equal(clientDocumentUrl(id, false), null, id);
  }
  assert.ok(clientDocumentUrl('http://localhost:6200/client.json', true));
  assert.equal(clientDocumentUrl('http://client.example/a', true), null);
});

test('a metadata document must name itself and list valid redirects', () => {
  const id = 'https://client.example/meta.json';
  const document = {
    client_id: id,
    client_name: 'ChatGPT',
    redirect_uris: ['https://client.example/callback'],
    token_endpoint_auth_method: 'private_key_jwt',
  };
  assert.deepEqual(parseClientDocument(id, document), {
    id,
    name: 'ChatGPT',
    redirectUris: ['https://client.example/callback'],
  });
  assert.equal(
    parseClientDocument(id, { ...document, client_name: undefined })?.name,
    'client.example',
  );
  assert.equal(
    parseClientDocument(id, { ...document, client_name: 'x'.repeat(200) })?.name.length,
    80,
  );
  assert.equal(
    parseClientDocument(id, { ...document, client_id: 'https://other.example/meta.json' }),
    null,
  );
  assert.equal(
    parseClientDocument(id, { ...document, redirect_uris: ['http://client.example/cb'] }),
    null,
  );
  assert.equal(parseClientDocument(id, { ...document, redirect_uris: [] }), null);
  assert.equal(parseClientDocument(id, null), null);
});
