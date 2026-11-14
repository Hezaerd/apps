/**
 * The rules of the authorization server, with no I/O: which assistants can be connected, what a
 * valid authorize request, metadata document or registration is, PKCE, and the discovery
 * documents. oauth.ts is the HTTP and D1 shell around them.
 *
 * One kind of client: public, PKCE S256, no client authentication. One scope, `notebook`. One
 * resource, `<origin>/mcp`. The issuer is the origin.
 */

export const SCOPE = 'notebook';
export const ACCESS_SECONDS = 60 * 60;
/** Sliding: every refresh starts it again. */
export const REFRESH_SECONDS = 90 * 24 * 60 * 60;
export const CODE_SECONDS = 60;
/** A client ID metadata document is fetched again after this long. */
export const METADATA_SECONDS = 24 * 60 * 60;

export interface TrustedClient {
  /** What the consent and account pages call it, whatever the client says its name is. */
  name: string;
  redirects: ReadonlyArray<{ exact: string } | { segmentUnder: string } | { loopback: true }>;
  /** Client ID metadata documents this assistant publishes; only these are ever fetched. */
  metadataDocument: RegExp | null;
}

/**
 * The assistants they can connect. The redirect URI decides who receives the code, so a client is
 * known by its redirect URIs, never by the name it gives itself. This restricts where a code can
 * go; it does not stop someone sending their a link.
 *
 * ChatGPT (developers.openai.com/plugins/build/auth): with RFC 9207 `iss` advertised it uses the
 * stable redirect URI and the stable metadata document; otherwise one per connector callback.
 */
export const TRUSTED_CLIENTS: readonly TrustedClient[] = [
  {
    name: 'ChatGPT',
    redirects: [
      { exact: 'https://chatgpt.com/connector_platform_oauth_redirect' },
      { segmentUnder: 'https://chatgpt.com/connector/oauth/' },
    ],
    metadataDocument: /^https:\/\/chatgpt\.com\/oauth\/(?:[\w-]+\/)?client\.json$/,
  },
];

/** Local development only: MCP Inspector, SDK clients and the smoke script redirect to loopback. */
const DEV_CLIENT: TrustedClient = {
  name: 'Client de test',
  redirects: [{ loopback: true }],
  metadataDocument: null,
};

const isLocal = (origin: string) => {
  const { hostname } = new URL(origin);
  return hostname === 'localhost' || hostname === '127.0.0.1';
};

function parseUrl(value: string): URL | null {
  try {
    return new URL(value);
  } catch {
    return null;
  }
}

/** The trusted client a redirect URI belongs to, or null. */
export function trustedRedirect(redirectUri: string, origin: string): TrustedClient | null {
  const url = parseUrl(redirectUri);
  if (!url || url.username || url.password || url.hash) return null;
  const candidates = isLocal(origin) ? [...TRUSTED_CLIENTS, DEV_CLIENT] : TRUSTED_CLIENTS;
  for (const client of candidates) {
    for (const rule of client.redirects) {
      if ('exact' in rule && redirectUri === rule.exact) return client;
      if (
        'segmentUnder' in rule &&
        redirectUri.startsWith(rule.segmentUnder) &&
        /^[\w-]+$/.test(redirectUri.slice(rule.segmentUnder.length))
      ) {
        return client;
      }
      if (
        'loopback' in rule &&
        url.protocol === 'http:' &&
        ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
      ) {
        return client;
      }
    }
  }
  return null;
}

/** Whether `clientId` is a metadata document URL that some trusted assistant publishes. */
export function isTrustedMetadataUrl(clientId: string): boolean {
  return TRUSTED_CLIENTS.some((client) => client.metadataDocument?.test(clientId));
}

export interface ResolvedClient {
  id: string;
  redirectUris: readonly string[];
}

/**
 * What https://chatgpt.com/oauth/client.json listed on 2026-11-14. chatgpt.com has refused that
 * fetch from a Worker, and without a copy their first connection would stop at the consent page.
 */
const PINNED_REDIRECTS: Readonly<Record<string, readonly string[]>> = {
  'https://chatgpt.com/oauth/client.json': [
    'https://chatgpt.com/connector_platform_oauth_redirect',
  ],
};

export function pinnedClient(clientId: string): ResolvedClient | null {
  const redirectUris = PINNED_REDIRECTS[clientId];
  return redirectUris ? { id: clientId, redirectUris } : null;
}

/**
 * A client ID metadata document, checked: its `client_id` is the URL it came from, every redirect
 * URI is trusted, and it can use public-client token exchange. Its plural
 * `token_endpoint_auth_methods_supported` is what counts; ChatGPT's singular field is only a
 * preference among the methods both sides support.
 */
export function parseMetadataDocument(
  url: string,
  document: unknown,
  origin: string,
): ResolvedClient | null {
  if (!document || typeof document !== 'object') return null;
  const body = document as Record<string, unknown>;
  const uris = body.redirect_uris;
  if (body.client_id !== url || !Array.isArray(uris) || uris.length === 0) return null;
  if (!uris.every((uri) => typeof uri === 'string' && trustedRedirect(uri, origin))) return null;
  const plural = body.token_endpoint_auth_methods_supported;
  const singular = body.token_endpoint_auth_method;
  // RFC 7591: a client that names no method uses client_secret_basic.
  const methods = Array.isArray(plural)
    ? plural
    : [typeof singular === 'string' ? singular : 'client_secret_basic'];
  if (!methods.includes('none')) return null;
  return { id: url, redirectUris: uris as string[] };
}

/** An RFC 7591 registration request, checked. */
export function parseRegistration(
  body: unknown,
  origin: string,
): { redirectUris: string[] } | { error: 'invalid_redirect_uri' | 'invalid_client_metadata' } {
  if (!body || typeof body !== 'object') return { error: 'invalid_client_metadata' };
  const request = body as Record<string, unknown>;
  const uris = request.redirect_uris;
  if (!Array.isArray(uris) || uris.length === 0 || uris.length > 10) {
    return { error: 'invalid_redirect_uri' };
  }
  if (!uris.every((uri) => typeof uri === 'string' && trustedRedirect(uri, origin))) {
    return { error: 'invalid_redirect_uri' };
  }
  const method = request.token_endpoint_auth_method;
  if (method !== undefined && method !== 'none') return { error: 'invalid_client_metadata' };
  return { redirectUris: uris as string[] };
}

/** An authorize request after every check. Only `parseAuthorizeRequest` makes one. */
export interface AuthorizeRequest {
  readonly checked: true;
  clientId: string;
  redirectUri: string;
  codeChallenge: string;
  state: string | null;
  resource: string;
  assistant: string;
}

/**
 * RFC 6749 §4.1.2.1: with a bad client or redirect URI nothing may be sent to that URI, so the
 * page shows the problem; anything else goes back to the checked redirect URI.
 */
export type AuthorizeProblem =
  | { kind: 'show'; reason: 'unknown_client' | 'bad_redirect_uri' }
  | {
      kind: 'redirect';
      redirectUri: string;
      state: string | null;
      error: 'invalid_request' | 'unsupported_response_type' | 'invalid_target';
    };

export function parseAuthorizeRequest(
  query: URLSearchParams,
  client: ResolvedClient | null,
  origin: string,
): AuthorizeRequest | AuthorizeProblem {
  if (!client || client.id !== query.get('client_id')) {
    return { kind: 'show', reason: 'unknown_client' };
  }
  const redirectUri = query.get('redirect_uri') ?? '';
  const trusted = trustedRedirect(redirectUri, origin);
  if (!trusted || !client.redirectUris.includes(redirectUri)) {
    return { kind: 'show', reason: 'bad_redirect_uri' };
  }
  const state = query.get('state');
  const problem = (error: Extract<AuthorizeProblem, { kind: 'redirect' }>['error']) =>
    ({ kind: 'redirect', redirectUri, state, error }) as const;

  if (query.get('response_type') !== 'code') return problem('unsupported_response_type');
  const challenge = query.get('code_challenge') ?? '';
  if (query.get('code_challenge_method') !== 'S256' || !/^[\w-]{43}$/.test(challenge)) {
    return problem('invalid_request');
  }
  const resource = query.get('resource') ?? `${origin}/mcp`;
  if (resource !== `${origin}/mcp`) return problem('invalid_target');
  return {
    checked: true,
    clientId: client.id,
    redirectUri,
    codeChallenge: challenge,
    state,
    resource,
    assistant: trusted.name,
  };
}

function base64url(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}

/** A fresh secret: 32 random bytes, base64url, with a prefix naming its kind. */
export function newSecret(prefix: 'czc' | 'cza' | 'czr'): string {
  return `${prefix}_${base64url(crypto.getRandomValues(new Uint8Array(32)))}`;
}

export function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let difference = 0;
  for (let index = 0; index < a.length; index += 1) {
    difference |= a.charCodeAt(index) ^ b.charCodeAt(index);
  }
  return difference === 0;
}

/** RFC 7636: BASE64URL(SHA-256(verifier)) equals the challenge, for a well-formed verifier. */
export async function pkceMatches(verifier: string, challenge: string): Promise<boolean> {
  if (!/^[\w.~-]{43,128}$/.test(verifier)) return false;
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
  return timingSafeEqual(base64url(new Uint8Array(digest)), challenge);
}

/** The redirect back to the client, with `iss` on every answer (RFC 9207). */
export function authorizationResponse(
  redirectUri: string,
  outcome: { code: string } | { error: string },
  state: string | null,
  issuer: string,
): string {
  const url = new URL(redirectUri);
  if ('code' in outcome) url.searchParams.set('code', outcome.code);
  else url.searchParams.set('error', outcome.error);
  if (state !== null) url.searchParams.set('state', state);
  url.searchParams.set('iss', issuer);
  return url.href;
}

/** RFC 9728. */
export function protectedResourceMetadata(origin: string) {
  return {
    resource: `${origin}/mcp`,
    authorization_servers: [origin],
    scopes_supported: [SCOPE],
    bearer_methods_supported: ['header'],
    resource_name: 'Cozycal',
  };
}

/** RFC 8414. */
export function authorizationServerMetadata(origin: string) {
  return {
    issuer: origin,
    authorization_endpoint: `${origin}/oauth/authorize`,
    token_endpoint: `${origin}/oauth/token`,
    registration_endpoint: `${origin}/oauth/register`,
    revocation_endpoint: `${origin}/oauth/revoke`,
    response_types_supported: ['code'],
    grant_types_supported: ['authorization_code', 'refresh_token'],
    code_challenge_methods_supported: ['S256'],
    token_endpoint_auth_methods_supported: ['none'],
    revocation_endpoint_auth_methods_supported: ['none'],
    scopes_supported: [SCOPE],
    client_id_metadata_document_supported: true,
    authorization_response_iss_parameter_supported: true,
  };
}
