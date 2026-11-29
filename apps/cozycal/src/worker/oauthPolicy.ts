/**
 * The rules of the authorization server, with no I/O: which assistants can be connected, what a
 * valid authorize request, metadata document or registration is, PKCE, and the discovery
 * documents. oauth.ts is the HTTP and D1 shell around them.
 *
 * One kind of client: public, PKCE S256, no client authentication. One scope, `notebook`. One
 * resource, `<origin>/mcp`. The issuer is the origin.
 */
import type { Destination } from '../shared/destination.ts';

export const SCOPE = 'notebook';
export const ACCESS_SECONDS = 60 * 60;
/** Sliding: every refresh starts it again. */
export const REFRESH_SECONDS = 90 * 24 * 60 * 60;
export const CODE_SECONDS = 60;
/** A client ID metadata document is fetched again after this long. */
export const METADATA_SECONDS = 24 * 60 * 60;

/** The redirect host decides the name, never client_name. */
const KNOWN_HOSTS: Readonly<Record<string, string>> = {
  'chatgpt.com': 'ChatGPT',
  'claude.ai': 'Claude',
  'claude.com': 'Claude',
};

function parseUrl(value: string): URL | null {
  try {
    return new URL(value);
  } catch {
    return null;
  }
}

const isLoopback = (url: URL) =>
  url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);

export function destinationOf(redirectUri: string): Destination | null {
  const url = parseUrl(redirectUri);
  if (!url || url.username || url.password || url.hash || redirectUri.includes('#')) return null;
  if (isLoopback(url)) return { kind: 'device', app: null };
  if (url.protocol !== 'https:') return null;
  const name = Object.hasOwn(KNOWN_HOSTS, url.hostname) ? KNOWN_HOSTS[url.hostname] : undefined;
  return name ? { kind: 'assistant', name, host: url.hostname } : { kind: 'site', host: url.host };
}

/** RFC 8252 §7.3 lets a loopback client choose its listening port at authorization time. */
export function redirectMatches(registered: string, requested: string): boolean {
  if (registered === requested) return true;
  const a = parseUrl(registered);
  const b = parseUrl(requested);
  return !!(
    a &&
    b &&
    isLoopback(a) &&
    isLoopback(b) &&
    !a.username &&
    !a.password &&
    !a.hash &&
    !b.username &&
    !b.password &&
    !b.hash &&
    a.protocol === b.protocol &&
    a.hostname === b.hostname &&
    a.pathname === b.pathname &&
    a.search === b.search
  );
}

export function isMetadataDocumentUrl(clientId: string, origin: string): boolean {
  const url = parseUrl(clientId);
  return !!(
    url &&
    url.protocol === 'https:' &&
    url.pathname !== '/' &&
    !url.username &&
    !url.password &&
    !clientId.includes('#') &&
    !url.hostname.startsWith('[') &&
    !/^\d+\.\d+\.\d+\.\d+$/.test(url.hostname) &&
    url.origin !== origin
  );
}

export interface ResolvedClient {
  id: string;
  name: string | null;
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
  return redirectUris ? { id: clientId, name: null, redirectUris } : null;
}

export function sanitizeClientName(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const name = value
    .replace(/[\p{Cc}\p{Cf}]/gu, '')
    .replace(/\s+/gu, ' ')
    .trim();
  if (!name) return null;
  const characters = Array.from(name);
  return characters.length > 40 ? `${characters.slice(0, 40).join('')}…` : name;
}

/**
 * A client ID metadata document, checked: its `client_id` is the URL it came from, every redirect
 * URI has a destination, and it can use public-client token exchange. Its plural
 * `token_endpoint_auth_methods_supported` is what counts; ChatGPT's singular field is only a
 * preference among the methods both sides support.
 */
export function parseMetadataDocument(url: string, document: unknown): ResolvedClient | null {
  if (!document || typeof document !== 'object') return null;
  const body = document as Record<string, unknown>;
  const uris = body.redirect_uris;
  if (body.client_id !== url || !Array.isArray(uris) || uris.length === 0) return null;
  if (!uris.every((uri) => typeof uri === 'string' && destinationOf(uri))) return null;
  const plural = body.token_endpoint_auth_methods_supported;
  const singular = body.token_endpoint_auth_method;
  // RFC 7591: a client that names no method uses client_secret_basic.
  const methods = Array.isArray(plural)
    ? plural
    : [typeof singular === 'string' ? singular : 'client_secret_basic'];
  if (!methods.includes('none')) return null;
  const name = sanitizeClientName(body.client_name);
  return {
    id: url,
    name: name ? `${name} (${new URL(url).hostname})` : null,
    redirectUris: uris as string[],
  };
}

/** An RFC 7591 registration request, checked. */
export function parseRegistration(
  body: unknown,
): { redirectUris: string[] } | { error: 'invalid_redirect_uri' | 'invalid_client_metadata' } {
  if (!body || typeof body !== 'object') return { error: 'invalid_client_metadata' };
  const request = body as Record<string, unknown>;
  const uris = request.redirect_uris;
  if (!Array.isArray(uris) || uris.length === 0 || uris.length > 10) {
    return { error: 'invalid_redirect_uri' };
  }
  if (!uris.every((uri) => typeof uri === 'string' && destinationOf(uri))) {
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
  destination: Destination;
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
  const destination = destinationOf(redirectUri);
  if (!destination || !client.redirectUris.some((uri) => redirectMatches(uri, redirectUri))) {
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
    destination: destination.kind === 'device' ? { kind: 'device', app: client.name } : destination,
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
