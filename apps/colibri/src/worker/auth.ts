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
import { z } from 'zod';

import { memberColorSchema, memberIdSchema } from '../shared/records.ts';
import type { MemberId } from '../shared/records.ts';
import type { Home } from './home.ts';
import { householdIsFull, liveInvite, liveInviteOf } from './household.ts';
import {
  HttpError,
  answering,
  newCode,
  normalizeCode,
  readJson,
  sha256,
  validTimeZone,
} from './http.ts';
import { challenges, credentials, households, sessions, users } from './schema.ts';

const SESSION_COOKIE = 'colibri_session';
const CHALLENGE_COOKIE = 'colibri_challenge';
const SESSION_SECONDS = 365 * 24 * 60 * 60;
const CHALLENGE_SECONDS = 5 * 60;

type Database = DrizzleD1Database;
type Challenge = typeof challenges.$inferSelect;

/** The `Home` that holds one household's synced rows. */
export type Homes = (householdId: string) => DurableObjectStub<Home>;

/** Who a session belongs to. The household always comes from here, never from the device. */
export interface SignedInUser {
  userId: MemberId;
  householdId: string;
}

const profile = {
  name: z.string().trim().min(1).max(40),
  color: memberColorSchema,
};

const registerSchema = z.union([
  z.object({ recoveryCode: z.string().min(1) }),
  z.object({
    householdName: z.string().trim().min(1).max(40),
    // Reminders, quiet hours and « today » follow the zone of the device that made the household.
    timeZone: z.string().refine(validTimeZone),
    ...profile,
  }),
  z.object({ inviteCode: z.string().min(1), ...profile }),
]);

/** Handles `/api/auth/*`. Passkeys only: no password ever exists. */
export async function handleAuth(request: Request, env: Env, homes: Homes): Promise<Response> {
  const url = new URL(request.url);
  const route = `${request.method} ${url.pathname.slice('/api/auth'.length)}`;
  const db = drizzle(env.DB);
  return answering(async () => {
    if (request.method === 'POST' && !(await withinLimit(request, env))) {
      throw new HttpError(429, 'slow_down');
    }
    switch (route) {
      case 'GET /me':
        return Response.json({ userId: (await currentUser(request, env))?.userId ?? null });
      case 'POST /register/options':
        return await registerOptions(request, db, url);
      case 'POST /register/verify':
        return await registerVerify(request, db, url, homes);
      case 'POST /login/options':
        return await loginOptions(db, url);
      case 'POST /login/verify':
        return await loginVerify(request, db, url, homes);
      case 'POST /logout':
        return await logout(request, db, url);
      default:
        throw new HttpError(404, 'not_found');
    }
  });
}

export async function currentUser(request: Request, env: Env): Promise<SignedInUser | null> {
  const token = readCookie(request, SESSION_COOKIE);
  if (!token) return null;
  const row = await drizzle(env.DB)
    .select({ userId: sessions.userId, householdId: users.householdId })
    .from(sessions)
    .innerJoin(users, eq(users.id, sessions.userId))
    .where(and(eq(sessions.tokenHash, await sha256(token)), gt(sessions.expiresAt, Date.now())))
    .get();
  // The column is nullable in the database (see migration 0001), so a user without a household
  // counts as nobody rather than as a member of some default household.
  if (!row?.householdId) return null;
  return { userId: memberIdSchema.parse(row.userId), householdId: row.householdId };
}

export async function withinLimit(request: Request, env: Env): Promise<boolean> {
  const key = request.headers.get('CF-Connecting-IP') ?? 'local';
  return (await env.AUTH_LIMIT.limit({ key })).success;
}

type Pending = Omit<Challenge, 'id' | 'expiresAt' | 'challenge'> & { userId: string; name: string };

async function registerOptions(request: Request, db: Database, url: URL): Promise<Response> {
  const body = registerSchema.safeParse(await readJson(request));
  if (!body.success) throw new HttpError(400, 'bad_request');
  const { data } = body;

  let pending: Pending;
  if ('recoveryCode' in data) {
    const found = await db
      .select({ id: users.id, name: users.name, color: users.color })
      .from(users)
      .where(eq(users.recoveryHash, await sha256(normalizeCode(data.recoveryCode))))
      .get();
    if (!found) throw new HttpError(403, 'wrong_code');
    pending = {
      purpose: 'recover',
      userId: found.id,
      name: found.name,
      color: found.color,
      householdId: null,
      householdName: null,
      timeZone: null,
    };
  } else if ('householdName' in data) {
    pending = {
      purpose: 'create',
      userId: crypto.randomUUID(),
      name: data.name,
      color: data.color,
      householdId: crypto.randomUUID(),
      householdName: data.householdName,
      timeZone: data.timeZone,
    };
  } else {
    const invite = await liveInvite(db, data.inviteCode);
    if (!invite) throw new HttpError(403, 'wrong_code');
    // Refused before the passkey exists, so no phone keeps a passkey for an account that never was.
    if (await householdIsFull(db, invite.householdId)) throw new HttpError(403, 'household_full');
    pending = {
      purpose: 'join',
      userId: crypto.randomUUID(),
      name: data.name,
      color: data.color,
      householdId: invite.householdId,
      householdName: null,
      timeZone: null,
    };
  }

  const options = await generateRegistrationOptions({
    rpName: 'Colibri',
    rpID: url.hostname,
    userName: pending.name,
    userDisplayName: pending.name,
    userID: Uint8Array.from(new TextEncoder().encode(pending.userId)),
    attestationType: 'none',
    authenticatorSelection: { residentKey: 'required', userVerification: 'preferred' },
  });

  return withChallenge(db, url, options, { challenge: options.challenge, ...pending });
}

async function registerVerify(
  request: Request,
  db: Database,
  url: URL,
  homes: Homes,
): Promise<Response> {
  const { response } = (await readJson(request)) as { response: RegistrationResponseJSON };
  const challenge = await takeChallenge(request, db);
  const { purpose, userId, name, color, householdId, householdName, timeZone } = challenge;
  if (!userId || !name || !color || purpose === 'login') {
    throw new HttpError(400, 'bad_challenge');
  }

  const verification = await verifyRegistrationResponse({
    response,
    expectedChallenge: challenge.challenge,
    expectedOrigin: url.origin,
    expectedRPID: url.hostname,
  }).catch(() => null);
  if (!verification?.verified || !verification.registrationInfo) {
    throw new HttpError(400, 'not_verified');
  }

  const recoveryCode = newCode(5);
  const recoveryHash = await sha256(normalizeCode(recoveryCode));
  const now = Date.now();
  const member = { id: userId, name, color, recoveryHash, createdAt: now };

  // A recovery code works once: using it, like signing up, issues a fresh one.
  let saveUser;
  if (purpose === 'create') {
    if (!householdId || !householdName || !timeZone) throw new HttpError(400, 'bad_challenge');
    saveUser = [
      db.insert(households).values({
        id: householdId,
        name: householdName,
        ownerId: userId,
        createdAt: now,
      }),
      db.insert(users).values({ ...member, householdId }),
    ] as const;
  } else if (purpose === 'join') {
    if (!householdId) throw new HttpError(400, 'bad_challenge');
    // The invitation may have been revoked, or the household filled, while the passkey was made.
    if (!(await liveInviteOf(db, householdId))) throw new HttpError(403, 'wrong_code');
    if (await householdIsFull(db, householdId)) throw new HttpError(403, 'household_full');
    saveUser = [db.insert(users).values({ ...member, householdId })] as const;
  } else {
    saveUser = [db.update(users).set({ recoveryHash }).where(eq(users.id, userId))] as const;
  }

  const { credential } = verification.registrationInfo;
  await db.batch([
    ...saveUser,
    db.insert(credentials).values({
      id: credential.id,
      userId,
      publicKey: isoBase64URL.fromBuffer(credential.publicKey),
      counter: credential.counter,
      transports: credential.transports ?? [],
      createdAt: now,
    }),
  ]);

  if (purpose === 'create' && householdId && timeZone)
    await homes(householdId).setTimeZone(timeZone);
  await publishMember(db, homes, userId);
  return withSession(db, url, userId, { recoveryCode });
}

async function loginOptions(db: Database, url: URL): Promise<Response> {
  const options = await generateAuthenticationOptions({
    rpID: url.hostname,
    userVerification: 'preferred',
  });
  return withChallenge(db, url, options, {
    challenge: options.challenge,
    purpose: 'login',
    userId: null,
    name: null,
    color: null,
    householdId: null,
    householdName: null,
    timeZone: null,
  });
}

async function loginVerify(
  request: Request,
  db: Database,
  url: URL,
  homes: Homes,
): Promise<Response> {
  const { response } = (await readJson(request)) as { response: AuthenticationResponseJSON };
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

  await publishMember(db, homes, stored.userId);
  return withSession(db, url, stored.userId, {});
}

/**
 * Copies the member's D1 profile into their household's synced `members` rows. Every sign-in
 * repeats it, so a sign-up whose copy failed heals on the member's next sign-in.
 */
async function publishMember(db: Database, homes: Homes, userId: string): Promise<void> {
  const user = await db
    .select({ name: users.name, color: users.color, householdId: users.householdId })
    .from(users)
    .where(eq(users.id, userId))
    .get();
  if (!user?.householdId) throw new HttpError(403, 'unknown_member');
  await homes(user.householdId).upsertMember({
    id: memberIdSchema.parse(userId),
    name: user.name,
    color: user.color,
  });
}

async function logout(request: Request, db: Database, url: URL): Promise<Response> {
  const token = readCookie(request, SESSION_COOKIE);
  if (token) {
    await db.delete(sessions).where(eq(sessions.tokenHash, await sha256(token)));
  }
  return Response.json({}, { headers: { 'Set-Cookie': cookie(url, SESSION_COOKIE, '', 0) } });
}

async function withChallenge(
  db: Database,
  url: URL,
  options: unknown,
  pending: Omit<Challenge, 'id' | 'expiresAt'>,
): Promise<Response> {
  const id = crypto.randomUUID();
  const now = Date.now();
  await db.batch([
    db.delete(challenges).where(lt(challenges.expiresAt, now)),
    db.insert(challenges).values({ id, ...pending, expiresAt: now + CHALLENGE_SECONDS * 1000 }),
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
    db.delete(sessions).where(lt(sessions.expiresAt, now)),
    db.insert(sessions).values({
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
