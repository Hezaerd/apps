import type { Notebook, PushDevice } from './notebook.ts';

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

function validTimeZone(value: unknown): value is string {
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

/** Creating, showing and removing the secret address of them calendar feed. */
export async function handleFeed(request: Request, env: Env, userId: string): Promise<Response> {
  if (request.method === 'GET') {
    const row = await env.DB.prepare('SELECT token FROM feeds WHERE user_id = ?')
      .bind(userId)
      .first<{ token: string }>();
    return Response.json({ url: row ? feedAddress(request, row.token) : null });
  }

  if (request.method === 'POST') {
    // A new address replaces the old one, which stops working at once.
    const token = [...crypto.getRandomValues(new Uint8Array(24))]
      .map((byte) => byte.toString(16).padStart(2, '0'))
      .join('');
    await env.DB.prepare('INSERT OR REPLACE INTO feeds (user_id, token) VALUES (?, ?)')
      .bind(userId, token)
      .run();
    return Response.json({ url: feedAddress(request, token) });
  }

  if (request.method === 'DELETE') {
    await env.DB.prepare('DELETE FROM feeds WHERE user_id = ?').bind(userId).run();
    return Response.json({ url: null });
  }

  return Response.json({ error: 'method_not_allowed' }, { status: 405 });
}

/** The calendar file itself. No sign-in: knowing the address is what gives access. */
export async function findFeedOwner(env: Env, pathname: string): Promise<string | null> {
  const token = /^\/api\/calendar\/([0-9a-f]{48})\.ics$/.exec(pathname)?.[1];
  if (!token) return null;
  const row = await env.DB.prepare('SELECT user_id FROM feeds WHERE token = ?')
    .bind(token)
    .first<{ user_id: string }>();
  return row?.user_id ?? null;
}
