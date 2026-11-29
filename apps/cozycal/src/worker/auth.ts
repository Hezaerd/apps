import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
} from '@simplewebauthn/server';
import type { AuthenticationResponseJSON, RegistrationResponseJSON } from '@simplewebauthn/server';
import { isoBase64URL } from '@simplewebauthn/server/helpers';
import { and, eq, gt, lt } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/d1';
import type { DrizzleD1Database } from 'drizzle-orm/d1';

import { authSessions, challenges, credentials, users } from './schema.ts';

const SESSION_COOKIE = 'cz_session';
const CHALLENGE_COOKIE = 'cz_challenge';
const SESSION_SECONDS = 365 * 24 * 60 * 60;
const CHALLENGE_SECONDS = 5 * 60;

type Database = DrizzleD1Database;
type Challenge = typeof challenges.$inferSelect;

class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
  ) {
    super(code);
  }
}

/** Handles `/api/auth/*`. Passkeys only: no password ever exists. */
export async function handleAuth(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  const route = `${request.method} ${url.pathname.slice('/api/auth'.length)}`;
  const db = drizzle(env.DB);
  try {
    switch (route) {
      case 'GET /me':
        return Response.json({ userId: await currentUser(request, env) });
      case 'POST /register/options':
        return await registerOptions(request, env, db, url);
      case 'POST /register/verify':
        return await registerVerify(request, db, url);
      case 'POST /login/options':
        return await loginOptions(db, url);
      case 'POST /login/verify':
        return await loginVerify(request, db, url);
      case 'POST /logout':
        return await logout(request, db, url);
      default:
        throw new HttpError(404, 'not_found');
    }
  } catch (error) {
    if (error instanceof HttpError) {
      return Response.json({ error: error.code }, { status: error.status });
    }
    throw error;
  }
}

/** The signed-in user's id, or null. */
export async function currentUser(request: Request, env: Env): Promise<string | null> {
  const token = readCookie(request, SESSION_COOKIE);
  if (!token) return null;
  const row = await drizzle(env.DB)
    .select({ userId: authSessions.userId })
    .from(authSessions)
    .where(
      and(eq(authSessions.tokenHash, await sha256(token)), gt(authSessions.expiresAt, Date.now())),
    )
    .get();
  return row?.userId ?? null;
}

async function registerOptions(
  request: Request,
  env: Env,
  db: Database,
  url: URL,
): Promise<Response> {
  const body = await readJson<{ setupCode?: string; recoveryCode?: string }>(request);

  let userId: string;
  let purpose: Challenge['purpose'];
  if (body.recoveryCode) {
    const user = await db
      .select({ id: users.id })
      .from(users)
      .where(eq(users.recoveryHash, await sha256(normalizeCode(body.recoveryCode))))
      .get();
    if (!user) throw new HttpError(403, 'wrong_code');
    userId = user.id;
    purpose = 'recover';
  } else {
    // Sign-up is by invitation: without the setup code nobody can create a notebook here.
    const given = await sha256(normalizeCode(body.setupCode ?? ''));
    const expected = await sha256(normalizeCode(env.SETUP_CODE));
    if (!timingSafeEqual(given, expected)) throw new HttpError(403, 'wrong_code');
    userId = crypto.randomUUID();
    purpose = 'signup';
  }

  const options = await generateRegistrationOptions({
    rpName: 'Cozycal',
    rpID: url.hostname,
    userName: 'Cozycal',
    userID: Uint8Array.from(new TextEncoder().encode(userId)),
    attestationType: 'none',
    authenticatorSelection: { residentKey: 'required', userVerification: 'preferred' },
  });

  return withChallenge(db, url, options, options.challenge, purpose, userId);
}

async function registerVerify(request: Request, db: Database, url: URL): Promise<Response> {
  const { response } = await readJson<{ response: RegistrationResponseJSON }>(request);
  const challenge = await takeChallenge(request, db);
  const { userId } = challenge;
  if (!userId || challenge.purpose === 'login') throw new HttpError(400, 'bad_challenge');

  const verification = await verifyRegistrationResponse({
    response,
    expectedChallenge: challenge.challenge,
    expectedOrigin: url.origin,
    expectedRPID: url.hostname,
  }).catch(() => null);
  if (!verification?.verified || !verification.registrationInfo) {
    throw new HttpError(400, 'not_verified');
  }

  const { credential } = verification.registrationInfo;
  const recoveryCode = newRecoveryCode();
  const recoveryHash = await sha256(normalizeCode(recoveryCode));
  const now = Date.now();

  // A recovery code works once: using it, like signing up, issues a fresh one.
  const saveUser =
    challenge.purpose === 'signup'
      ? db.insert(users).values({ id: userId, recoveryHash, createdAt: now })
      : db.update(users).set({ recoveryHash }).where(eq(users.id, userId));

  await db.batch([
    saveUser,
    db.insert(credentials).values({
      id: credential.id,
      userId,
      publicKey: isoBase64URL.fromBuffer(credential.publicKey),
      counter: credential.counter,
      transports: credential.transports ?? [],
      createdAt: now,
    }),
  ]);

  return withSession(db, url, userId, { recoveryCode });
}

async function loginOptions(db: Database, url: URL): Promise<Response> {
  const options = await generateAuthenticationOptions({
    rpID: url.hostname,
    userVerification: 'preferred',
  });
  return withChallenge(db, url, options, options.challenge, 'login', null);
}

async function loginVerify(request: Request, db: Database, url: URL): Promise<Response> {
  const { response } = await readJson<{ response: AuthenticationResponseJSON }>(request);
  const challenge = await takeChallenge(request, db);
  if (challenge.purpose !== 'login') throw new HttpError(400, 'bad_challenge');

  const stored = await db.select().from(credentials).where(eq(credentials.id, response.id)).get();
  if (!stored) throw new HttpError(403, 'unknown_passkey');

  const verification = await verifyAuthenticationResponse({
    response,
    expectedChallenge: challenge.challenge,
    expectedOrigin: url.origin,
    expectedRPID: url.hostname,
    credential: {
      id: stored.id,
      publicKey: isoBase64URL.toBuffer(stored.publicKey),
      counter: stored.counter,
      transports: stored.transports ?? [],
    },
  }).catch(() => null);
  if (!verification?.verified) throw new HttpError(403, 'not_verified');

  await db
    .update(credentials)
    .set({ counter: verification.authenticationInfo.newCounter })
    .where(eq(credentials.id, stored.id));

  return withSession(db, url, stored.userId, {});
}

async function logout(request: Request, db: Database, url: URL): Promise<Response> {
  const token = readCookie(request, SESSION_COOKIE);
  if (token) {
    await db.delete(authSessions).where(eq(authSessions.tokenHash, await sha256(token)));
  }
  return Response.json({}, { headers: { 'Set-Cookie': cookie(url, SESSION_COOKIE, '', 0) } });
}

async function withChallenge(
  db: Database,
  url: URL,
  options: unknown,
  challenge: string,
  purpose: Challenge['purpose'],
  userId: string | null,
): Promise<Response> {
  const id = crypto.randomUUID();
  const now = Date.now();
  await db.batch([
    db.delete(challenges).where(lt(challenges.expiresAt, now)),
    db
      .insert(challenges)
      .values({ id, challenge, purpose, userId, expiresAt: now + CHALLENGE_SECONDS * 1000 }),
  ]);
  return Response.json(options, {
    headers: { 'Set-Cookie': cookie(url, CHALLENGE_COOKIE, id, CHALLENGE_SECONDS) },
  });
}

/** Reads the pending challenge and deletes it, so it can be answered only once. */
async function takeChallenge(request: Request, db: Database): Promise<Challenge> {
  const id = readCookie(request, CHALLENGE_COOKIE);
  if (!id) throw new HttpError(400, 'bad_challenge');
  const row = await db
    .delete(challenges)
    .where(and(eq(challenges.id, id), gt(challenges.expiresAt, Date.now())))
    .returning()
    .get();
  if (!row) throw new HttpError(400, 'bad_challenge');
  return row;
}

async function withSession(
  db: Database,
  url: URL,
  userId: string,
  body: object,
): Promise<Response> {
  const token = isoBase64URL.fromBuffer(crypto.getRandomValues(new Uint8Array(32)));
  const now = Date.now();
  await db.batch([
    db.delete(authSessions).where(lt(authSessions.expiresAt, now)),
    db.insert(authSessions).values({
      tokenHash: await sha256(token),
      userId,
      expiresAt: now + SESSION_SECONDS * 1000,
    }),
  ]);
  const headers = new Headers();
  headers.append('Set-Cookie', cookie(url, SESSION_COOKIE, token, SESSION_SECONDS));
  headers.append('Set-Cookie', cookie(url, CHALLENGE_COOKIE, '', 0));
  return Response.json(body, { headers });
}

function cookie(url: URL, name: string, value: string, maxAge: number): string {
  // Plain http only happens on localhost during development.
  const secure = url.protocol === 'https:' ? '; Secure' : '';
  return `${name}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure}`;
}

function readCookie(request: Request, name: string): string | null {
  const header = request.headers.get('Cookie') ?? '';
  for (const part of header.split(';')) {
    const [key, ...rest] = part.trim().split('=');
    if (key === name) return rest.join('=') || null;
  }
  return null;
}

async function readJson<T>(request: Request): Promise<T> {
  try {
    return (await request.json()) as T;
  } catch {
    throw new HttpError(400, 'bad_request');
  }
}

export async function sha256(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let difference = 0;
  for (let index = 0; index < a.length; index += 1) {
    difference |= a.charCodeAt(index) ^ b.charCodeAt(index);
  }
  return difference === 0;
}

/** Codes are typed by hand, so case, spaces and dashes are forgiven. */
function normalizeCode(code: string): string {
  return code.replace(/[\s-]/g, '').toUpperCase();
}

/** `XXXX-XXXX-XXXX-XXXX-XXXX` from an alphabet without look-alike characters. */
function newRecoveryCode(): string {
  const alphabet = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
  const bytes = crypto.getRandomValues(new Uint8Array(20));
  const letters = [...bytes].map((byte) => alphabet[byte % alphabet.length]);
  return [0, 4, 8, 12, 16].map((start) => letters.slice(start, start + 4).join('')).join('-');
}
