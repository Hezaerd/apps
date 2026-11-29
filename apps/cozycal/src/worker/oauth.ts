/**
 * The authorization server an assistant signs in through, on D1. Its rules are in oauthPolicy.ts;
 * this is the HTTP and storage around them. /mcp needs only `bearerGrant`.
 *
 * A grant is single-use at each step by the statement that changes it: a code is consumed by an
 * UPDATE that matches only while the code is unused, and a refresh token by an UPDATE that
 * matches only the current one. A refresh token presented after it was exchanged ends the grant.
 */
import { and, eq, gt, inArray, isNull, lt, or, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/d1';

import { destinationName } from '../shared/destination.ts';

import { currentUser, sha256 } from './auth.ts';
import { validTimeZone } from './extras.ts';
import type { Notebook } from './notebook.ts';
import {
  ACCESS_SECONDS,
  CODE_SECONDS,
  METADATA_SECONDS,
  REFRESH_SECONDS,
  SCOPE,
  authorizationResponse,
  authorizationServerMetadata,
  isMetadataDocumentUrl,
  newSecret,
  parseAuthorizeRequest,
  parseMetadataDocument,
  parseRegistration,
  pinnedClient,
  pkceMatches,
  protectedResourceMetadata,
} from './oauthPolicy.ts';
import type { AuthorizeProblem, AuthorizeRequest, ResolvedClient } from './oauthPolicy.ts';
import { oauthClients, oauthGrants, oauthSpentRefreshTokens } from './schema.ts';

type NotebookOf = (userId: string) => DurableObjectStub<Notebook>;

export type Bearer =
  | { ok: true; userId: string; agent: { id: string; name: string } }
  | { ok: false; challenge: Response };

const NO_STORE = { 'Cache-Control': 'no-store' };
const PUBLIC = { 'Access-Control-Allow-Origin': '*' };

const json = (body: unknown, status = 200, headers: HeadersInit = NO_STORE) =>
  Response.json(body, { status, headers });
const redirect = (location: string) =>
  new Response(null, { status: 302, headers: { Location: location, ...NO_STORE } });

/** Discovery, registration, authorize, token and revoke, and the JSON the /connect page uses. */
export async function handleOAuth(
  request: Request,
  env: Env,
  notebookOf: NotebookOf,
): Promise<Response> {
  const url = new URL(request.url);
  const { origin } = url;
  switch (`${request.method} ${url.pathname}`) {
    case 'GET /.well-known/oauth-protected-resource':
    case 'GET /.well-known/oauth-protected-resource/mcp':
      return json(protectedResourceMetadata(origin), 200, PUBLIC);
    case 'GET /.well-known/oauth-authorization-server':
      return json(authorizationServerMetadata(origin), 200, PUBLIC);
    case 'POST /oauth/register':
      return register(request, env);
    case 'GET /oauth/authorize':
      return authorize(url, env);
    case 'POST /oauth/token':
      return tokenEndpoint(request, env);
    case 'POST /oauth/revoke':
      return revoke(request, env);
    case 'GET /api/oauth/request':
      return consentRequest(request, env, url);
    case 'POST /api/oauth/consent':
      return consent(request, env, origin, notebookOf);
    case 'GET /api/oauth/grants':
      return listGrants(request, env);
    default:
  }
  if (request.method === 'DELETE' && url.pathname.startsWith('/api/oauth/grants/')) {
    return deleteGrant(request, env, url.pathname.slice('/api/oauth/grants/'.length), notebookOf);
  }
  if (request.method === 'OPTIONS' && url.pathname.startsWith('/.well-known/')) {
    return new Response(null, {
      status: 204,
      headers: { ...PUBLIC, 'Access-Control-Allow-Headers': '*' },
    });
  }
  return json({ error: 'not_found' }, 404);
}

/** The user behind `Authorization: Bearer cza_…`, or the 401 that tells the client how to sign in. */
export async function bearerGrant(request: Request, env: Env): Promise<Bearer> {
  const { origin } = new URL(request.url);
  const header = request.headers.get('Authorization');
  const token = header && /^Bearer (cza_[\w-]{43})$/.exec(header)?.[1];
  if (token) {
    const grant = await drizzle(env.DB)
      .select({
        userId: oauthGrants.userId,
        resource: oauthGrants.resource,
        id: oauthGrants.id,
        name: oauthGrants.assistant,
      })
      .from(oauthGrants)
      .where(
        and(
          eq(oauthGrants.accessHash, await sha256(token)),
          gt(oauthGrants.accessExpiresAt, Date.now()),
        ),
      )
      .get();
    if (grant?.resource === `${origin}/mcp`)
      return { ok: true, userId: grant.userId, agent: { id: grant.id, name: grant.name } };
  }
  const challenge =
    `Bearer resource_metadata="${origin}/.well-known/oauth-protected-resource/mcp", ` +
    `scope="${SCOPE}"${header ? ', error="invalid_token"' : ''}`;
  return {
    ok: false,
    challenge: json({ error: header ? 'invalid_token' : 'unauthorized' }, 401, {
      'WWW-Authenticate': challenge,
    }),
  };
}

async function readText(request: Request, limit: number): Promise<string | null> {
  const text = await request.text();
  return text.length > limit ? null : text;
}

/** Per-IP limit on the endpoints anyone can call without a session. */
async function withinLimit(request: Request, env: Env): Promise<boolean> {
  const key = request.headers.get('CF-Connecting-IP') ?? 'local';
  return (await env.OAUTH_LIMIT.limit({ key })).success;
}

async function register(request: Request, env: Env): Promise<Response> {
  if (!(await withinLimit(request, env))) return json({ error: 'slow_down' }, 429);
  const text = await readText(request, 10_000);
  let body: unknown = null;
  try {
    body = text === null ? null : JSON.parse(text);
  } catch {
    // Not JSON: refused below like any other malformed registration.
  }
  const result = parseRegistration(body);
  if ('error' in result) return json({ error: result.error }, 400);
  const id = crypto.randomUUID();
  const now = Date.now();
  await drizzle(env.DB)
    .insert(oauthClients)
    .values({ id, kind: 'registered', redirectUris: result.redirectUris, fetchedAt: now });
  return json(
    {
      client_id: id,
      client_id_issued_at: Math.floor(now / 1000),
      redirect_uris: result.redirectUris,
      token_endpoint_auth_method: 'none',
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
    },
    201,
  );
}

/**
 * The client behind a client_id: a client ID metadata document (fetched again
 * once a day; while the fetch fails, the cached copy or else the pinned one), or a registration made here.
 */
async function resolveClient(
  env: Env,
  clientId: string | null,
  origin: string,
): Promise<ResolvedClient | null> {
  if (!clientId) return null;
  const db = drizzle(env.DB);
  const row = await db.select().from(oauthClients).where(eq(oauthClients.id, clientId)).get();
  const cached = row
    ? {
        id: row.id,
        name: row.kind === 'metadata' ? row.name : null,
        redirectUris: row.redirectUris,
      }
    : pinnedClient(clientId);
  if (!isMetadataDocumentUrl(clientId, origin)) return row?.kind === 'registered' ? cached : null;
  if (row && row.fetchedAt > Date.now() - METADATA_SECONDS * 1000) return cached;

  let document: unknown;
  try {
    // Workers follow no redirect with 'manual', so a moved document reads as unreachable.
    const response = await fetch(clientId, {
      redirect: 'manual',
      signal: AbortSignal.timeout(5000),
      headers: { Accept: 'application/json' },
    });
    if (!response.ok) return cached;
    const text = await response.text();
    if (text.length > 10_000) return null;
    document = JSON.parse(text);
  } catch {
    return cached;
  }
  const client = parseMetadataDocument(clientId, document);
  if (!client) return null;
  await db
    .insert(oauthClients)
    .values({
      id: client.id,
      kind: 'metadata',
      name: client.name,
      redirectUris: [...client.redirectUris],
      fetchedAt: Date.now(),
    })
    .onConflictDoUpdate({
      target: oauthClients.id,
      set: { name: client.name, redirectUris: [...client.redirectUris], fetchedAt: Date.now() },
    });
  return client;
}

async function checkedRequest(
  env: Env,
  query: URLSearchParams,
  origin: string,
): Promise<AuthorizeRequest | AuthorizeProblem> {
  return parseAuthorizeRequest(
    query,
    await resolveClient(env, query.get('client_id'), origin),
    origin,
  );
}

async function authorize(url: URL, env: Env): Promise<Response> {
  const parsed = await checkedRequest(env, url.searchParams, url.origin);
  if ('kind' in parsed) {
    if (parsed.kind === 'show') return redirect(`/connect?problem=${parsed.reason}`);
    return redirect(
      authorizationResponse(parsed.redirectUri, { error: parsed.error }, parsed.state, url.origin),
    );
  }
  return redirect(`/connect${url.search}`);
}

/** What the /connect page shows. */
async function consentRequest(request: Request, env: Env, url: URL): Promise<Response> {
  const parsed = await checkedRequest(env, url.searchParams, url.origin);
  if ('kind' in parsed) {
    return json({ problem: parsed.kind === 'show' ? parsed.reason : parsed.error });
  }
  return json({
    destination: parsed.destination,
    signedIn: (await currentUser(request, env)) !== null,
  });
}

/**
 * The user's answer on the /connect page. Needs their session, and a same-origin JSON request, which a
 * cross-site form cannot send. The query is checked again from scratch.
 */
async function consent(
  request: Request,
  env: Env,
  origin: string,
  notebookOf: NotebookOf,
): Promise<Response> {
  if (
    request.headers.get('Origin') !== origin ||
    !request.headers.get('Content-Type')?.startsWith('application/json')
  ) {
    return json({ error: 'forbidden' }, 403);
  }
  const userId = await currentUser(request, env);
  if (!userId) return json({ error: 'signed_out' }, 401);
  const body = await request
    .json<{ query?: unknown; allow?: unknown; timeZone?: unknown }>()
    .catch(() => null);
  if (typeof body?.query !== 'string') return json({ error: 'bad_request' }, 400);
  const parsed = await checkedRequest(env, new URLSearchParams(body.query), origin);
  if ('kind' in parsed) return json({ error: 'bad_request' }, 400);

  if (body.allow !== true) {
    const denied = authorizationResponse(
      parsed.redirectUri,
      { error: 'access_denied' },
      parsed.state,
      origin,
    );
    return json({ redirect: denied });
  }

  const code = newSecret('czc');
  const now = Date.now();
  const db = drizzle(env.DB);
  await db.batch([
    db
      .delete(oauthGrants)
      .where(
        or(
          and(isNull(oauthGrants.accessHash), lt(oauthGrants.codeExpiresAt, now)),
          lt(oauthGrants.refreshExpiresAt, now),
        ),
      ),
    db.insert(oauthGrants).values({
      id: crypto.randomUUID(),
      userId,
      clientId: parsed.clientId,
      assistant: destinationName(parsed.destination),
      redirectUri: parsed.redirectUri,
      resource: parsed.resource,
      codeHash: await sha256(code),
      codeChallenge: parsed.codeChallenge,
      codeExpiresAt: now + CODE_SECONDS * 1000,
      createdAt: now,
    }),
  ]);
  if (validTimeZone(body.timeZone)) await notebookOf(userId).noteTimeZone(body.timeZone);
  return json({
    redirect: authorizationResponse(parsed.redirectUri, { code }, parsed.state, origin),
  });
}

const tokenError = (error: string, status = 400) => json({ error }, status);

async function tokenEndpoint(request: Request, env: Env): Promise<Response> {
  if (!(await withinLimit(request, env))) return tokenError('slow_down', 429);
  const text = await readText(request, 10_000);
  if (text === null) return tokenError('invalid_request');
  const form = new URLSearchParams(text);
  // Public clients only: a client that tries to authenticate is not one this server registered.
  if (
    request.headers.has('Authorization') ||
    form.has('client_secret') ||
    form.has('client_assertion')
  ) {
    return tokenError('invalid_client', 401);
  }
  const grantType = form.get('grant_type');
  if (grantType === 'authorization_code') return redeemCode(env, form);
  if (grantType === 'refresh_token') return refresh(env, form);
  return tokenError('unsupported_grant_type');
}

function issued(access: string, refreshToken: string): Response {
  return json({
    access_token: access,
    token_type: 'Bearer',
    expires_in: ACCESS_SECONDS,
    refresh_token: refreshToken,
    scope: SCOPE,
  });
}

async function newTokens(now: number) {
  const access = newSecret('cza');
  const refreshToken = newSecret('czr');
  return {
    access,
    refreshToken,
    set: {
      accessHash: await sha256(access),
      accessExpiresAt: now + ACCESS_SECONDS * 1000,
      refreshHash: await sha256(refreshToken),
      refreshExpiresAt: now + REFRESH_SECONDS * 1000,
    },
  };
}

/**
 * The code is consumed by the UPDATE itself, so of two concurrent redemptions exactly one wins.
 * A redemption that then fails a binding check has spent the code, and the grant is dropped.
 */
async function redeemCode(env: Env, form: URLSearchParams): Promise<Response> {
  const code = form.get('code');
  const verifier = form.get('code_verifier');
  if (!code || !verifier) return tokenError('invalid_request');
  const now = Date.now();
  const tokens = await newTokens(now);
  const db = drizzle(env.DB);
  const grant = await db
    .update(oauthGrants)
    .set({ codeHash: null, ...tokens.set })
    .where(and(eq(oauthGrants.codeHash, await sha256(code)), gt(oauthGrants.codeExpiresAt, now)))
    .returning()
    .get();
  if (!grant) return tokenError('invalid_grant');
  const resource = form.get('resource');
  const bound =
    grant.clientId === form.get('client_id') &&
    grant.redirectUri === form.get('redirect_uri') &&
    (resource === null || resource === grant.resource) &&
    (await pkceMatches(verifier, grant.codeChallenge));
  if (!bound) {
    await db.delete(oauthGrants).where(eq(oauthGrants.id, grant.id));
    return tokenError('invalid_grant');
  }
  return issued(tokens.access, tokens.refreshToken);
}

/**
 * Strict rotation (RFC 9700 §4.14.2): the current refresh token is swapped for a new pair and
 * kept as spent, in one transaction. A spent one presented again ends the whole grant.
 */
async function refresh(env: Env, form: URLSearchParams): Promise<Response> {
  const presented = form.get('refresh_token');
  const clientId = form.get('client_id');
  if (!presented || !clientId) return tokenError('invalid_request');
  const now = Date.now();
  const spent = await sha256(presented);
  const tokens = await newTokens(now);
  const db = drizzle(env.DB);
  const [rotated] = await db.batch([
    db
      .update(oauthGrants)
      .set(tokens.set)
      .where(
        and(
          eq(oauthGrants.refreshHash, spent),
          eq(oauthGrants.clientId, clientId),
          gt(oauthGrants.refreshExpiresAt, now),
        ),
      )
      .returning({ id: oauthGrants.id }),
    db
      .insert(oauthSpentRefreshTokens)
      .select(
        sql`select ${spent}, ${oauthGrants.id} from ${oauthGrants} where ${oauthGrants.refreshHash} = ${tokens.set.refreshHash}`,
      ),
  ]);
  if (rotated.length > 0) return issued(tokens.access, tokens.refreshToken);

  await db
    .delete(oauthGrants)
    .where(
      inArray(
        oauthGrants.id,
        db
          .select({ id: oauthSpentRefreshTokens.grantId })
          .from(oauthSpentRefreshTokens)
          .where(eq(oauthSpentRefreshTokens.hash, spent)),
      ),
    );
  return tokenError('invalid_grant');
}

/** RFC 7009: the grant holding this token ends. Always 200, whatever the token was. */
async function revoke(request: Request, env: Env): Promise<Response> {
  const token = new URLSearchParams((await readText(request, 10_000)) ?? '').get('token');
  if (token) {
    const hash = await sha256(token);
    await drizzle(env.DB)
      .delete(oauthGrants)
      .where(or(eq(oauthGrants.accessHash, hash), eq(oauthGrants.refreshHash, hash)));
  }
  return new Response(null, { status: 200, headers: NO_STORE });
}

/** The user's connected assistants, for the account page. */
async function listGrants(request: Request, env: Env): Promise<Response> {
  const userId = await currentUser(request, env);
  if (!userId) return json({ error: 'signed_out' }, 401);
  const grants = await drizzle(env.DB)
    .select({ id: oauthGrants.id, assistant: oauthGrants.assistant, since: oauthGrants.createdAt })
    .from(oauthGrants)
    .where(and(eq(oauthGrants.userId, userId), gt(oauthGrants.refreshExpiresAt, Date.now())))
    .orderBy(oauthGrants.createdAt)
    .all();
  return json({ grants });
}

async function deleteGrant(
  request: Request,
  env: Env,
  id: string,
  notebookOf: NotebookOf,
): Promise<Response> {
  const userId = await currentUser(request, env);
  if (!userId) return json({ error: 'signed_out' }, 401);
  await drizzle(env.DB)
    .delete(oauthGrants)
    .where(and(eq(oauthGrants.id, id), eq(oauthGrants.userId, userId)));
  await notebookOf(userId).forgetAgent(id);
  return json({});
}
