import type { MemberId } from '../shared/records.ts';
import type { Home, PushDevice } from './home.ts';

/** Notifications only ever go to the push services of real browsers. */
const PUSH_HOSTS = [
  '.push.apple.com',
  'fcm.googleapis.com',
  '.push.services.mozilla.com',
  '.notify.windows.com',
];

function knownHost(hostname: string): boolean {
  // `pnpm seed` gives members devices on a host that resolves nowhere, so dev sends reach no one.
  if (import.meta.env.DEV) return true;
  return PUSH_HOSTS.some((host) =>
    host.startsWith('.') ? hostname.endsWith(host) : hostname === host,
  );
}

function parseDevice(body: unknown): PushDevice | null {
  const subscription = (body as { subscription?: { endpoint?: unknown; keys?: unknown } } | null)
    ?.subscription;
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
  if (url.protocol !== 'https:' || !knownHost(url.hostname)) return null;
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

async function readJson(request: Request): Promise<unknown> {
  try {
    return await request.json();
  } catch {
    return null;
  }
}

/** Turning notifications on and off for one device, and « Relancer ». */
export async function handlePush(
  request: Request,
  env: Env,
  home: DurableObjectStub<Home>,
  memberId: MemberId,
  route: string,
): Promise<Response> {
  if (route === 'GET /api/push/key') return Response.json({ key: env.VAPID_PUBLIC_KEY });

  if (route === 'POST /api/push/subscribe') {
    const device = parseDevice(await readJson(request));
    if (!device) return Response.json({ error: 'bad_subscription' }, { status: 400 });
    await home.subscribe(device, memberId);
    return Response.json({ ok: true });
  }

  if (route === 'POST /api/push/unsubscribe') {
    const body = (await readJson(request)) as { endpoint?: unknown } | null;
    if (typeof body?.endpoint === 'string') await home.unsubscribe(body.endpoint, memberId);
    return Response.json({ ok: true });
  }

  if (route === 'POST /api/nudge') {
    const body = (await readJson(request)) as { key?: unknown } | null;
    if (typeof body?.key !== 'string') {
      return Response.json({ error: 'unknown_occurrence' }, { status: 400 });
    }
    const result = await home.nudge(body.key, memberId);
    if (result.ok) return Response.json({ nudge: result.nudge });
    const { ok: _, code, ...details } = result;
    return Response.json({ error: code, ...details }, { status: 409 });
  }

  // Lets a browser check run in the daytime of another zone, outside the quiet hours.
  if (import.meta.env.DEV && route === 'POST /api/push/dev-time-zone') {
    const body = (await readJson(request)) as { timeZone?: unknown } | null;
    if (!validTimeZone(body?.timeZone))
      return Response.json({ error: 'bad_zone' }, { status: 400 });
    await home.setTimeZone(body.timeZone);
    return Response.json({ ok: true });
  }

  return Response.json({ error: 'not_found' }, { status: 404 });
}
