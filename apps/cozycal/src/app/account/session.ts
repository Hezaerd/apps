import { startAuthentication, startRegistration } from '@simplewebauthn/browser';
import { useSyncExternalStore } from 'react';

import { uploadPending } from '../decor/images.ts';
import { startSync, stopSync } from '../sync/engine.ts';

/** `unknown` until the server has answered once; the app is fully usable meanwhile. */
export type Account = 'unknown' | 'signed-out' | 'signed-in';

// Remembers the account across launches, so sync can resume while offline.
const USER_KEY = 'cozycal.user';

let account: Account = 'unknown';
const listeners = new Set<() => void>();

function setAccount(next: Account): void {
  if (account === next) return;
  account = next;
  for (const listener of listeners) listener();
}

export function useAccount(): Account {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => account,
  );
}

export class AccountError extends Error {
  constructor(readonly code: string) {
    super(code);
  }
}

async function post<T>(path: string, body: unknown = {}): Promise<T> {
  const response = await fetch(`/api/auth${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const data = (await response.json()) as T & { error?: string };
  if (!response.ok) throw new AccountError(data.error ?? 'failed');
  return data;
}

function signedIn(userId: string): void {
  localStorage.setItem(USER_KEY, userId);
  setAccount('signed-in');
  void uploadPending();
  void startSync(userId, () => {
    localStorage.removeItem(USER_KEY);
    stopSync();
    setAccount('signed-out');
  });
}

/** Asks the server who is signed in. Offline, the last known account keeps syncing later. */
export async function refreshAccount(): Promise<void> {
  try {
    const response = await fetch('/api/auth/me');
    const body = (await response.json()) as { userId: string | null };
    if (body.userId) {
      signedIn(body.userId);
    } else {
      localStorage.removeItem(USER_KEY);
      stopSync();
      setAccount('signed-out');
    }
  } catch {
    const remembered = localStorage.getItem(USER_KEY);
    if (remembered) signedIn(remembered);
    else setAccount('signed-out');
  }
}

type Registration = Parameters<typeof startRegistration>[0]['optionsJSON'];
type Authentication = Parameters<typeof startAuthentication>[0]['optionsJSON'];

/** Creates a passkey, for a new account or to get back into one. Returns the new recovery code. */
export async function register(
  code: { setupCode: string } | { recoveryCode: string },
): Promise<string> {
  const optionsJSON = await post<Registration>('/register/options', code);
  const response = await startRegistration({ optionsJSON });
  const { recoveryCode } = await post<{ recoveryCode: string }>('/register/verify', { response });
  await refreshAccount();
  return recoveryCode;
}

/**
 * Signs in with them passkey without starting sync. The /connect page often runs in a browser they
 * only uses for that, which should not download their whole notebook.
 */
export async function proveIdentity(): Promise<void> {
  const optionsJSON = await post<Authentication>('/login/options');
  const response = await startAuthentication({ optionsJSON });
  await post('/login/verify', { response });
}

export async function signIn(): Promise<void> {
  await proveIdentity();
  await refreshAccount();
}

export async function signOut(): Promise<void> {
  await post('/logout');
  await refreshAccount();
}
