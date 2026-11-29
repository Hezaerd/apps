/**
 * Reminders for this device. The server sends them, so they arrive with the app closed and the
 * phone locked. On an iPhone or iPad this only works once the app is on the Home Screen.
 */
export type ReminderState =
  /** This browser cannot receive reminders at all. */
  | 'unsupported'
  /** An iPhone or iPad where the app is still open in Safari. */
  | 'needs-install'
  /** The user refused notifications; only the system settings can undo that. */
  | 'blocked'
  | 'off'
  | 'on';

async function registration(): Promise<ServiceWorkerRegistration | undefined> {
  if (!('serviceWorker' in navigator) || !('PushManager' in globalThis)) return undefined;
  return navigator.serviceWorker.getRegistration();
}

export async function reminderState(): Promise<ReminderState> {
  const current = await registration();
  if (!current || !('Notification' in globalThis)) {
    // Only iOS defines `standalone`; false there means "not on the Home Screen yet".
    const standalone = (navigator as { standalone?: boolean }).standalone;
    return standalone === false ? 'needs-install' : 'unsupported';
  }
  if (Notification.permission === 'denied') return 'blocked';
  const subscription = await current.pushManager.getSubscription();
  return subscription && Notification.permission === 'granted' ? 'on' : 'off';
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
export async function enableReminders(): Promise<ReminderState> {
  const current = await registration();
  if (!current) return reminderState();
  if ((await Notification.requestPermission()) !== 'granted') return reminderState();

  const response = await fetch('/api/push/key');
  if (!response.ok) throw new Error(`key ${response.status}`);
  const { key } = (await response.json()) as { key: string };

  const subscription =
    (await current.pushManager.getSubscription()) ??
    (await current.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: decodeKey(key),
    }));
  await post('/subscribe', {
    subscription: subscription.toJSON(),
    timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
  });
  return 'on';
}

export async function disableReminders(): Promise<ReminderState> {
  const current = await registration();
  const subscription = await current?.pushManager.getSubscription();
  if (subscription) {
    await post('/unsubscribe', { endpoint: subscription.endpoint });
    await subscription.unsubscribe();
  }
  return reminderState();
}
