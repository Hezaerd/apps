import { isoBase64URL } from '@simplewebauthn/server/helpers';
import { and, desc, eq, gt, isNull, lt, or } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/d1';
import type { DrizzleD1Database } from 'drizzle-orm/d1';
import { z } from 'zod';

import { memberIdSchema } from '../shared/records.ts';
import { withinLimit } from './auth.ts';
import type { SignedInUser } from './auth.ts';
import { HttpError, answering, readJson, sha256 } from './http.ts';
import { agentGrants, households, oauthClients, oauthCodes, users } from './schema.ts';

const ACCESS_SECONDS = 60 * 60;
const PERSONAL_SECONDS = 365 * 24 * 60 * 60;
const CODE_MS = 5 * 60_000;
const CLIENT_DOCUMENT_BYTES = 5_000;
const CLIENT_DOCUMENT_MS = 5_000;
const randomToken = () => isoBase64URL.fromBuffer(crypto.getRandomValues(new Uint8Array(32)));
const mediaType = (request: Request) =>
  request.headers.get('Content-Type')?.split(';', 1)[0]?.trim().toLowerCase();

export const mcpUrl = (origin: string) => `${origin}/mcp`;
export const resourceMetadata = (origin: string) =>
  `${origin}/.well-known/oauth-protected-resource`;

export function validRedirectUri(value: string): boolean {
  if (!/^https?:\/\//i.test(value) || /[\s#\\]/u.test(value)) return false;
  const url = URL.parse(value);
  if (!url || url.username || url.password) return false;
  return (
    url.protocol === 'https:' ||
    /^http:\/\/(?:localhost|127\.0\.0\.1)(?::\d+)?(?:[/?]|$)/i.test(value)
  );
}

export async function pkceChallenge(verifier: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
  return isoBase64URL.fromBuffer(new Uint8Array(digest));
}

/**
 * A client named by the address of its metadata document (CIMD) rather than by a registration.
 * Plain HTTP on loopback is only for local development.
 */
export function clientDocumentUrl(clientId: string, dev: boolean): URL | null {
  const url = URL.parse(clientId);
  if (!url || url.href !== clientId || clientId.includes('#')) return null;
  if (url.username || url.password || url.pathname === '/') return null;
  if (url.protocol === 'https:') return url;
  const loopback = url.hostname === 'localhost' || url.hostname === '127.0.0.1';
  return dev && url.protocol === 'http:' && loopback ? url : null;
}

const clientDocument = z.object({
  client_id: z.string(),
  client_name: z.string().trim().min(1).optional(),
  redirect_uris: z.array(z.string().max(2048).refine(validRedirectUri)).min(1).max(10),
});

/**
 * The client a metadata document describes, when it names itself by its own address. Its
 * declared token authentication is ignored: every client is public and PKCE guards its codes.
 */
export function parseClientDocument(clientId: string, body: unknown) {
  const document = clientDocument.safeParse(body);
  if (!document.success || document.data.client_id !== clientId) return null;
  return {
    id: clientId,
    name: (document.data.client_name ?? new URL(clientId).hostname).slice(0, 80),
    redirectUris: document.data.redirect_uris,
  };
}

async function fetchClientDocument(url: URL): Promise<unknown> {
  const response = await fetch(url, {
    headers: { Accept: 'application/json' },
    redirect: 'manual',
    signal: AbortSignal.timeout(CLIENT_DOCUMENT_MS),
  }).catch(() => null);
  if (!response?.ok || !response.body) return null;
  let size = 0;
  const limited = response.body.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        size += chunk.byteLength;
        if (size > CLIENT_DOCUMENT_BYTES) controller.error(new Error('Client document too large'));
        else controller.enqueue(chunk);
      },
    }),
  );
  try {
    return JSON.parse(await new Response(limited).text());
  } catch {
    return null;
  }
}

const agentName = z.string().trim().min(1).max(80);
const param = z.string().min(1).max(2048);
const authorizationParams = z.object({
  client_id: param,
  redirect_uri: param,
  response_type: z.literal('code'),
  code_challenge: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
  code_challenge_method: z.literal('S256'),
  resource: param.optional(),
  state: param.optional(),
});
type AuthorizationParams = z.infer<typeof authorizationParams>;

export function validAuthorization(input: unknown, origin: string): AuthorizationParams {
  const params = authorizationParams.safeParse(input);
  if (!params.success) throw new HttpError(400, 'invalid_request');
  if (params.data.resource !== undefined && params.data.resource !== mcpUrl(origin)) {
    throw new HttpError(400, 'invalid_target');
  }
  return params.data;
}

const registration = z.object({
  client_name: agentName.default('Assistant MCP'),
  redirect_uris: z.array(param.refine(validRedirectUri)).min(1).max(5),
  token_endpoint_auth_method: z.literal('none').default('none'),
  grant_types: z.array(z.enum(['authorization_code', 'refresh_token'])).optional(),
  response_types: z.array(z.literal('code')).optional(),
});
const commonTokenParams = z.object({ client_id: param, resource: param.optional() });
const exchangeParams = commonTokenParams.extend({
  code: param,
  redirect_uri: param,
  code_verifier: z.string().regex(/^[A-Za-z0-9._~-]{43,128}$/),
});
const refreshParams = commonTokenParams.extend({ refresh_token: param });

function formParams(query: URLSearchParams): Record<string, string> {
  const entries = [...query];
  if (new Set(entries.map(([key]) => key)).size !== entries.length) {
    throw new HttpError(400, 'invalid_request');
  }
  return Object.fromEntries(entries);
}

export async function handleOAuth(request: Request, env: Env, url: URL): Promise<Response> {
  const { origin, pathname } = url;
  return answering(async () => {
    switch (`${request.method} ${pathname}`) {
      case 'GET /.well-known/oauth-protected-resource':
      case 'GET /.well-known/oauth-protected-resource/mcp':
        return Response.json({
          resource: mcpUrl(origin),
          authorization_servers: [origin],
          bearer_methods_supported: ['header'],
          resource_name: 'Colibri',
        });
      case 'GET /.well-known/oauth-authorization-server':
        return Response.json({
          issuer: origin,
          authorization_endpoint: `${origin}/autoriser`,
          token_endpoint: `${origin}/oauth/token`,
          registration_endpoint: `${origin}/oauth/register`,
          response_types_supported: ['code'],
          grant_types_supported: ['authorization_code', 'refresh_token'],
          code_challenge_methods_supported: ['S256'],
          token_endpoint_auth_methods_supported: ['none'],
          authorization_response_iss_parameter_supported: true,
          client_id_metadata_document_supported: true,
        });
      case 'POST /oauth/register':
        if (!(await withinLimit(request, env))) throw new HttpError(429, 'slow_down');
        return registerClient(request, drizzle(env.DB));
      case 'POST /oauth/token':
        return issueTokens(request, drizzle(env.DB), origin);
      default:
        throw new HttpError(404, 'not_found');
    }
  });
}

async function registerClient(request: Request, db: DrizzleD1Database): Promise<Response> {
  const parsed = registration.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    throw new HttpError(
      400,
      parsed.error.issues.some((issue) => issue.path[0] === 'redirect_uris')
        ? 'invalid_redirect_uri'
        : 'invalid_client_metadata',
    );
  }
  const { client_name, redirect_uris, token_endpoint_auth_method } = parsed.data;
  const clientId = crypto.randomUUID();
  const createdAt = Date.now();
  await db
    .insert(oauthClients)
    .values({ id: clientId, name: client_name, redirectUris: redirect_uris, createdAt });
  return Response.json(
    {
      client_id: clientId,
      client_name,
      redirect_uris,
      token_endpoint_auth_method,
      client_id_issued_at: Math.floor(createdAt / 1000),
      response_types: ['code'],
      grant_types: ['authorization_code', 'refresh_token'],
    },
    { status: 201 },
  );
}

async function issueTokens(
  request: Request,
  db: DrizzleD1Database,
  origin: string,
): Promise<Response> {
  if (request.headers.has('Authorization')) throw new HttpError(400, 'invalid_client');
  const type = mediaType(request);
  const body: unknown =
    type === 'application/x-www-form-urlencoded'
      ? formParams(new URLSearchParams(await request.text()))
      : type === 'application/json'
        ? await request.json().catch(() => null)
        : null;
  const grantType = z.object({ grant_type: param }).safeParse(body);
  if (!grantType.success) throw new HttpError(400, 'invalid_request');
  const grant = grantType.data.grant_type;
  if (grant !== 'authorization_code' && grant !== 'refresh_token') {
    throw new HttpError(400, 'unsupported_grant_type');
  }
  const parsed = (grant === 'authorization_code' ? exchangeParams : refreshParams).safeParse(body);
  if (!parsed.success) throw new HttpError(400, 'invalid_request');
  const params = parsed.data;
  if (params.resource !== undefined && params.resource !== mcpUrl(origin)) {
    throw new HttpError(400, 'invalid_target');
  }
  const accessToken = randomToken();
  const refreshToken = randomToken();
  const [accessHash, refreshHash] = await Promise.all([sha256(accessToken), sha256(refreshToken)]);
  const now = Date.now();
  const tokens = { accessHash, refreshHash, accessExpiresAt: now + ACCESS_SECONDS * 1000 };

  if ('code' in params) {
    const client = await db
      .select()
      .from(oauthClients)
      .where(eq(oauthClients.id, params.client_id))
      .get();
    if (!client) throw new HttpError(400, 'invalid_client');
    const [codeHash, challenge] = await Promise.all([
      sha256(params.code),
      pkceChallenge(params.code_verifier),
    ]);
    const code = await db
      .delete(oauthCodes)
      .where(
        and(
          eq(oauthCodes.codeHash, codeHash),
          eq(oauthCodes.clientId, client.id),
          eq(oauthCodes.redirectUri, params.redirect_uri),
          eq(oauthCodes.codeChallenge, challenge),
          gt(oauthCodes.expiresAt, Date.now()),
        ),
      )
      .returning({ userId: oauthCodes.userId })
      .get();
    if (!code) throw new HttpError(400, 'invalid_grant');
    await db.insert(agentGrants).values({
      id: crypto.randomUUID(),
      userId: code.userId,
      clientId: client.id,
      name: client.name,
      createdAt: now,
      ...tokens,
    });
  } else {
    const rotated = await db
      .update(agentGrants)
      .set(tokens)
      .where(
        and(
          eq(agentGrants.clientId, params.client_id),
          eq(agentGrants.refreshHash, await sha256(params.refresh_token)),
        ),
      )
      .returning({ id: agentGrants.id })
      .get();
    if (!rotated) throw new HttpError(400, 'invalid_grant');
  }
  return Response.json({
    access_token: accessToken,
    token_type: 'Bearer',
    expires_in: ACCESS_SECONDS,
    refresh_token: refreshToken,
  });
}

/**
 * A client known by its metadata document is read again at each consent and stored like a
 * registered one, so its codes and grants point at a row and pick up the latest name.
 */
async function documentClient(db: DrizzleD1Database, url: URL) {
  const client = parseClientDocument(url.href, await fetchClientDocument(url));
  if (!client) return undefined;
  const row = { ...client, createdAt: Date.now() };
  await db
    .insert(oauthClients)
    .values(row)
    .onConflictDoUpdate({
      target: oauthClients.id,
      set: { name: row.name, redirectUris: row.redirectUris },
    });
  return row;
}

async function authorizationClient(db: DrizzleD1Database, params: AuthorizationParams) {
  const documentUrl = clientDocumentUrl(params.client_id, import.meta.env.DEV);
  const client = documentUrl
    ? await documentClient(db, documentUrl)
    : await db.select().from(oauthClients).where(eq(oauthClients.id, params.client_id)).get();
  if (!client || !client.redirectUris.includes(params.redirect_uri)) {
    throw new HttpError(400, 'invalid_client_or_redirect');
  }
  return client;
}

async function sessionJson(request: Request, origin: string): Promise<unknown> {
  const source = request.headers.get('Origin');
  if ((source !== null && source !== origin) || mediaType(request) !== 'application/json') {
    throw new HttpError(400, 'bad_request');
  }
  return readJson(request);
}

export async function handleAgentAccount(
  request: Request,
  env: Env,
  user: SignedInUser,
  url: URL,
): Promise<Response> {
  const db = drizzle(env.DB);
  const { origin } = url;
  const response = await answering(async () => {
    switch (`${request.method} ${url.pathname}`) {
      case 'GET /api/oauth/request': {
        const params = validAuthorization(formParams(url.searchParams), origin);
        const client = await authorizationClient(db, params);
        const profile = await db
          .select({ householdName: households.name, memberName: users.name })
          .from(users)
          .innerJoin(households, eq(users.householdId, households.id))
          .where(eq(users.id, user.userId))
          .get();
        if (!profile) throw new HttpError(401, 'signed_out');
        return Response.json({ clientName: client.name, ...profile });
      }
      case 'POST /api/oauth/approve': {
        const body = await sessionJson(request, origin);
        const params = validAuthorization(body, origin);
        const client = await authorizationClient(db, params);
        const choice = z.object({ approve: z.boolean() }).safeParse(body);
        if (!choice.success) throw new HttpError(400, 'invalid_request');

        const redirect = new URL(params.redirect_uri);
        for (const key of ['code', 'error', 'error_description', 'error_uri', 'state', 'iss']) {
          redirect.searchParams.delete(key);
        }
        if (choice.data.approve) {
          const code = randomToken();
          const now = Date.now();
          await db.batch([
            db.delete(oauthCodes).where(lt(oauthCodes.expiresAt, now)),
            db.insert(oauthCodes).values({
              codeHash: await sha256(code),
              clientId: client.id,
              userId: user.userId,
              redirectUri: params.redirect_uri,
              codeChallenge: params.code_challenge,
              expiresAt: now + CODE_MS,
            }),
          ]);
          redirect.searchParams.set('code', code);
        } else {
          redirect.searchParams.set('error', 'access_denied');
        }
        if (params.state !== undefined) redirect.searchParams.set('state', params.state);
        redirect.searchParams.set('iss', origin);
        return Response.json({ redirect: redirect.href });
      }
      case 'GET /api/agents': {
        const grants = await db
          .select({
            id: agentGrants.id,
            name: agentGrants.name,
            clientId: agentGrants.clientId,
            createdAt: agentGrants.createdAt,
            lastUsedAt: agentGrants.lastUsedAt,
          })
          .from(agentGrants)
          .where(eq(agentGrants.userId, user.userId))
          .orderBy(desc(agentGrants.createdAt))
          .all();
        return Response.json(
          grants.map(({ clientId, id, name, createdAt, lastUsedAt }) => ({
            id,
            name,
            createdAt,
            lastUsedAt,
            kind: clientId === null ? 'token' : 'oauth',
          })),
        );
      }
      case 'POST /api/agents/token': {
        const body = z.object({ name: agentName }).safeParse(await sessionJson(request, origin));
        if (!body.success) throw new HttpError(400, 'bad_request');
        const token = randomToken();
        const createdAt = Date.now();
        await db.insert(agentGrants).values({
          id: crypto.randomUUID(),
          userId: user.userId,
          name: body.data.name,
          accessHash: await sha256(token),
          accessExpiresAt: createdAt + PERSONAL_SECONDS * 1000,
          createdAt,
        });
        return Response.json({ token, url: mcpUrl(origin) }, { status: 201 });
      }
      case 'POST /api/agents/revoke': {
        const body = z.object({ id: param }).safeParse(await sessionJson(request, origin));
        if (!body.success) throw new HttpError(400, 'bad_request');
        await db
          .delete(agentGrants)
          .where(and(eq(agentGrants.id, body.data.id), eq(agentGrants.userId, user.userId)));
        return Response.json({ ok: true });
      }
      default:
        throw new HttpError(404, 'not_found');
    }
  });
  response.headers.set('Cache-Control', 'no-store');
  return response;
}

export async function agentUser(request: Request, env: Env) {
  const token = /^Bearer +([A-Za-z0-9_-]{43})$/i.exec(
    request.headers.get('Authorization') ?? '',
  )?.[1];
  if (!token) return null;
  const db = drizzle(env.DB);
  const hash = await sha256(token);
  const now = Date.now();
  const grant = await db
    .select({
      id: agentGrants.id,
      userId: users.id,
      householdId: users.householdId,
      householdName: households.name,
      lastUsedAt: agentGrants.lastUsedAt,
    })
    .from(agentGrants)
    .innerJoin(users, eq(users.id, agentGrants.userId))
    .innerJoin(households, eq(households.id, users.householdId))
    .where(and(eq(agentGrants.accessHash, hash), gt(agentGrants.accessExpiresAt, now)))
    .get();
  if (!grant?.householdId) return null;
  const cutoff = now - 60_000;
  if (grant.lastUsedAt === null || grant.lastUsedAt < cutoff) {
    await db
      .update(agentGrants)
      .set({ lastUsedAt: now })
      .where(
        and(
          eq(agentGrants.id, grant.id),
          eq(agentGrants.accessHash, hash),
          or(isNull(agentGrants.lastUsedAt), lt(agentGrants.lastUsedAt, cutoff)),
        ),
      );
  }
  return {
    userId: memberIdSchema.parse(grant.userId),
    householdId: grant.householdId,
    householdName: grant.householdName,
  };
}
