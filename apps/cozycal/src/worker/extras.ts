import { eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/d1';

import type { Notebook, PushDevice } from './notebook.ts';
import { feeds } from './schema.ts';

/** Reminders are only ever sent to the push services of real browsers. */
const PUSH_HOSTS = [
  '.push.apple.com',
  'fcm.googleapis.com',
  '.push.services.mozilla.com',
  '.notify.windows.com',
];

function parseDevice(body: unknown): PushDevice | null {
  const subscription = (body as { subscription?: { endpoint?: unknown; keys?: unknown } })
    .subscription;
  const keys = subscription?.keys as { p256dh?: unknown; auth?: unknown } | undefined;
  if (
    typeof subscription?.endpoint !== 'string' ||
    typeof keys?.p256dh !== 'string' ||
    typeof keys.auth !== 'string'
  ) {
    return null;
  }
  let url: URL;
  try {
    url = new URL(subscription.endpoint);
  } catch {
    return null;
  }
  const known = PUSH_HOSTS.some((host) =>
    host.startsWith('.') ? url.hostname.endsWith(host) : url.hostname === host,
  );
  if (url.protocol !== 'https:' || !known) return null;
  return { endpoint: subscription.endpoint, p256dh: keys.p256dh, auth: keys.auth };
}

export function validTimeZone(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  try {
    return new Intl.DateTimeFormat('en-US', { timeZone: value }).resolvedOptions().timeZone !== '';
  } catch {
    return false;
  }
}

/** Turning reminders on and off for one device. */
export async function handlePush(
  request: Request,
  env: Env,
  notebook: DurableObjectStub<Notebook>,
  route: string,
): Promise<Response> {
  if (route === 'GET /key') return Response.json({ key: env.VAPID_PUBLIC_KEY });

  if (route === 'POST /subscribe') {
    const body = await request.json<{ timeZone?: unknown }>();
    const device = parseDevice(body);
    if (!device || !validTimeZone(body.timeZone)) {
      return Response.json({ error: 'bad_subscription' }, { status: 400 });
    }
    await notebook.addDevice(device, body.timeZone);
    return Response.json({ ok: true });
  }

  if (route === 'POST /unsubscribe') {
    const body = await request.json<{ endpoint?: unknown }>();
    if (typeof body.endpoint === 'string') await notebook.removeDevice(body.endpoint);
    return Response.json({ ok: true });
  }

  return Response.json({ error: 'not_found' }, { status: 404 });
}

const feedAddress = (request: Request, token: string) =>
  new URL(`/api/calendar/${token}.ics`, request.url).href;

/** Creating, showing and removing the secret address of the user's calendar feed. */
export async function handleFeed(request: Request, env: Env, userId: string): Promise<Response> {
  const db = drizzle(env.DB);
  if (request.method === 'GET') {
    const row = await db
      .select({ token: feeds.token })
      .from(feeds)
      .where(eq(feeds.userId, userId))
      .get();
    return Response.json({ url: row ? feedAddress(request, row.token) : null });
  }

  if (request.method === 'POST') {
    // A new address replaces the old one, which stops working at once.
    const token = [...crypto.getRandomValues(new Uint8Array(24))]
      .map((byte) => byte.toString(16).padStart(2, '0'))
      .join('');
    await db
      .insert(feeds)
      .values({ userId, token })
      .onConflictDoUpdate({ target: feeds.userId, set: { token } });
    return Response.json({ url: feedAddress(request, token) });
  }

  if (request.method === 'DELETE') {
    await db.delete(feeds).where(eq(feeds.userId, userId));
    return Response.json({ url: null });
  }

  return Response.json({ error: 'method_not_allowed' }, { status: 405 });
}

/** The calendar file itself. No sign-in: knowing the address is what gives access. */
export async function findFeedOwner(env: Env, pathname: string): Promise<string | null> {
  const token = /^\/api\/calendar\/([0-9a-f]{48})\.ics$/.exec(pathname)?.[1];
  if (!token) return null;
  const row = await drizzle(env.DB)
    .select({ userId: feeds.userId })
    .from(feeds)
    .where(eq(feeds.token, token))
    .get();
  return row?.userId ?? null;
}
