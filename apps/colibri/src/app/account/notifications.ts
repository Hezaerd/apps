/**
 * Notifications for this device: chore reminders and « Relancer ». The server sends them, so they
 * arrive with the app closed and the phone locked. On an iPhone or iPad this only works once the
 * app is on the Home Screen.
 */
export type NotificationState =
  | 'unsupported'
  /** An iPhone or iPad where the app is still open in Safari. */
  | 'needs-install'
  /** Notifications were refused; only the system settings can undo that. */
  | 'blocked'
  | 'off'
  | 'on';

// The member this browser's subscription was last registered for. A shared iPad keeps one
// subscription across accounts, and the next member must turn it on for themselves.
const OWNER_KEY = 'colibri.push';

async function registration(): Promise<ServiceWorkerRegistration | undefined> {
  if (!('serviceWorker' in navigator) || !('PushManager' in globalThis)) return undefined;
  return navigator.serviceWorker.getRegistration();
}

export async function notificationState(userId: string): Promise<NotificationState> {
  const current = await registration();
  if (!current || !('Notification' in globalThis)) {
    // Only iOS defines `standalone`; false there means "not on the Home Screen yet".
    const standalone = (navigator as { standalone?: boolean }).standalone;
    return standalone === false ? 'needs-install' : 'unsupported';
  }
  if (Notification.permission === 'denied') return 'blocked';
  const subscription = await current.pushManager.getSubscription();
  const mine = localStorage.getItem(OWNER_KEY) === userId;
  return subscription && mine && Notification.permission === 'granted' ? 'on' : 'off';
}

function decodeKey(key: string): Uint8Array<ArrayBuffer> {
  const base64 = key.replaceAll('-', '+').replaceAll('_', '/');
  return Uint8Array.from(atob(base64), (character) => character.codePointAt(0) ?? 0);
}

async function post(path: string, body: unknown): Promise<void> {
  const response = await fetch(`/api/push${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!response.ok) throw new Error(`push ${response.status}`);
}

/** Must be called from a tap: browsers only ask for the permission in answer to one. */
export async function enableNotifications(userId: string): Promise<NotificationState> {
  const current = await registration();
  if (!current) return notificationState(userId);
  if ((await Notification.requestPermission()) !== 'granted') return notificationState(userId);

  const response = await fetch('/api/push/key');
  if (!response.ok) throw new Error(`key ${response.status}`);
  const { key } = (await response.json()) as { key: string };

  const subscription =
    (await current.pushManager.getSubscription()) ??
    (await current.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: decodeKey(key),
    }));
  await post('/subscribe', { subscription: subscription.toJSON() });
  localStorage.setItem(OWNER_KEY, userId);
  return 'on';
}

/**
 * Stops notifications on this device. The browser drops its subscription even when the server
 * cannot be reached, so the push service answers 410 and the server forgets the device then.
 */
export async function disableNotifications(userId: string): Promise<NotificationState> {
  const current = await registration();
  const subscription = await current?.pushManager.getSubscription();
  localStorage.removeItem(OWNER_KEY);
  if (subscription) {
    try {
      await post('/unsubscribe', { endpoint: subscription.endpoint });
    } finally {
      await subscription.unsubscribe();
    }
  }
  return notificationState(userId);
}
