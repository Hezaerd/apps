import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
} from '@simplewebauthn/server';
import type {
  AuthenticationResponseJSON,
  AuthenticatorTransport,
  RegistrationResponseJSON,
} from '@simplewebauthn/server';
import { isoBase64URL } from '@simplewebauthn/server/helpers';

const SESSION_COOKIE = 'cz_session';
const CHALLENGE_COOKIE = 'cz_challenge';
const SESSION_SECONDS = 365 * 24 * 60 * 60;
const CHALLENGE_SECONDS = 5 * 60;

type Purpose = 'signup' | 'recover' | 'login';

interface ChallengeRow {
  id: string;
  challenge: string;
  purpose: Purpose;
  user_id: string | null;
  expires_at: number;
}

interface CredentialRow {
  id: string;
  user_id: string;
  public_key: string;
  counter: number;
  transports: string | null;
}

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
  try {
    switch (route) {
      case 'GET /me':
        return Response.json({ userId: await currentUser(request, env) });
      case 'POST /register/options':
        return await registerOptions(request, env, url);
      case 'POST /register/verify':
        return await registerVerify(request, env, url);
      case 'POST /login/options':
        return await loginOptions(env, url);
      case 'POST /login/verify':
        return await loginVerify(request, env, url);
      case 'POST /logout':
        return await logout(request, env, url);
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
  const row = await env.DB.prepare(
    'SELECT user_id FROM auth_sessions WHERE token_hash = ? AND expires_at > ?',
  )
    .bind(await sha256(token), Date.now())
    .first<{ user_id: string }>();
  return row?.user_id ?? null;
}

async function registerOptions(request: Request, env: Env, url: URL): Promise<Response> {
  const body = await readJson<{ setupCode?: string; recoveryCode?: string }>(request);

  let userId: string;
  let purpose: Purpose;
  if (body.recoveryCode) {
    const user = await env.DB.prepare('SELECT id FROM users WHERE recovery_hash = ?')
      .bind(await sha256(normalizeCode(body.recoveryCode)))
      .first<{ id: string }>();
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

  return withChallenge(env, url, options, options.challenge, purpose, userId);
}

async function registerVerify(request: Request, env: Env, url: URL): Promise<Response> {
  const { response } = await readJson<{ response: RegistrationResponseJSON }>(request);
  const challenge = await takeChallenge(request, env);
  if (!challenge.user_id || challenge.purpose === 'login')
    throw new HttpError(400, 'bad_challenge');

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
      ? env.DB.prepare('INSERT INTO users (id, recovery_hash, created_at) VALUES (?, ?, ?)').bind(
          challenge.user_id,
          recoveryHash,
          now,
        )
      : env.DB.prepare('UPDATE users SET recovery_hash = ? WHERE id = ?').bind(
          recoveryHash,
          challenge.user_id,
        );

  await env.DB.batch([
    saveUser,
    env.DB.prepare(
      'INSERT INTO credentials (id, user_id, public_key, counter, transports, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    ).bind(
      credential.id,
      challenge.user_id,
      isoBase64URL.fromBuffer(credential.publicKey),
      credential.counter,
      JSON.stringify(credential.transports ?? []),
      now,
    ),
  ]);

  return withSession(env, url, challenge.user_id, { recoveryCode });
}

async function loginOptions(env: Env, url: URL): Promise<Response> {
  const options = await generateAuthenticationOptions({
    rpID: url.hostname,
    userVerification: 'preferred',
  });
  return withChallenge(env, url, options, options.challenge, 'login', null);
}

async function loginVerify(request: Request, env: Env, url: URL): Promise<Response> {
  const { response } = await readJson<{ response: AuthenticationResponseJSON }>(request);
  const challenge = await takeChallenge(request, env);
  if (challenge.purpose !== 'login') throw new HttpError(400, 'bad_challenge');

  const stored = await env.DB.prepare(
    'SELECT id, user_id, public_key, counter, transports FROM credentials WHERE id = ?',
  )
    .bind(response.id)
    .first<CredentialRow>();
  if (!stored) throw new HttpError(403, 'unknown_passkey');

  const verification = await verifyAuthenticationResponse({
    response,
    expectedChallenge: challenge.challenge,
    expectedOrigin: url.origin,
    expectedRPID: url.hostname,
    credential: {
      id: stored.id,
      publicKey: isoBase64URL.toBuffer(stored.public_key),
      counter: stored.counter,
      transports: JSON.parse(stored.transports ?? '[]') as AuthenticatorTransport[],
    },
  }).catch(() => null);
  if (!verification?.verified) throw new HttpError(403, 'not_verified');

  await env.DB.prepare('UPDATE credentials SET counter = ? WHERE id = ?')
    .bind(verification.authenticationInfo.newCounter, stored.id)
    .run();

  return withSession(env, url, stored.user_id, {});
}

async function logout(request: Request, env: Env, url: URL): Promise<Response> {
  const token = readCookie(request, SESSION_COOKIE);
  if (token) {
    await env.DB.prepare('DELETE FROM auth_sessions WHERE token_hash = ?')
      .bind(await sha256(token))
      .run();
  }
  return Response.json({}, { headers: { 'Set-Cookie': cookie(url, SESSION_COOKIE, '', 0) } });
}

async function withChallenge(
  env: Env,
  url: URL,
  options: unknown,
  challenge: string,
  purpose: Purpose,
  userId: string | null,
): Promise<Response> {
  const id = crypto.randomUUID();
  const now = Date.now();
  await env.DB.batch([
    env.DB.prepare('DELETE FROM challenges WHERE expires_at < ?').bind(now),
    env.DB.prepare(
      'INSERT INTO challenges (id, challenge, purpose, user_id, expires_at) VALUES (?, ?, ?, ?, ?)',
    ).bind(id, challenge, purpose, userId, now + CHALLENGE_SECONDS * 1000),
  ]);
  return Response.json(options, {
    headers: { 'Set-Cookie': cookie(url, CHALLENGE_COOKIE, id, CHALLENGE_SECONDS) },
  });
}

/** Reads the pending challenge and deletes it, so it can be answered only once. */
async function takeChallenge(request: Request, env: Env): Promise<ChallengeRow> {
  const id = readCookie(request, CHALLENGE_COOKIE);
  if (!id) throw new HttpError(400, 'bad_challenge');
  const row = await env.DB.prepare(
    'DELETE FROM challenges WHERE id = ? AND expires_at > ? RETURNING *',
  )
    .bind(id, Date.now())
    .first<ChallengeRow>();
  if (!row) throw new HttpError(400, 'bad_challenge');
  return row;
}

async function withSession(env: Env, url: URL, userId: string, body: object): Promise<Response> {
  const token = isoBase64URL.fromBuffer(crypto.getRandomValues(new Uint8Array(32)));
  const now = Date.now();
  await env.DB.batch([
    env.DB.prepare('DELETE FROM auth_sessions WHERE expires_at < ?').bind(now),
    env.DB.prepare(
      'INSERT INTO auth_sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)',
    ).bind(await sha256(token), userId, now + SESSION_SECONDS * 1000),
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

async function sha256(text: string): Promise<string> {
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
