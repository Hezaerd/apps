import { startSync } from '@hezaerd/sync/engine';
import type { Sync, Syncable } from '@hezaerd/sync/engine';
import { startAuthentication, startRegistration } from '@simplewebauthn/browser';
import { useSyncExternalStore } from 'react';

import { COLLECTIONS } from '../../shared/records.ts';
import type { Member } from '../../shared/records.ts';
import { openHomeData } from '../data/db.ts';
import { disableNotifications } from './notifications.ts';
import type { HomeData } from '../data/db.ts';

/** `unknown` until the server has answered once, or the device remembers someone. */
export type Account =
  | { status: 'unknown' }
  | { status: 'signed-out' }
  | { status: 'signed-in'; userId: string; data: HomeData };

// Remembers the account across launches, so sync can resume while offline.
const USER_KEY = 'colibri.user';

let account: Account = { status: 'unknown' };
let sync: Sync | undefined;
/** Bumped on every change of account, so a slow sign-in that lost the race does nothing. */
let generation = 0;
const listeners = new Set<() => void>();

function setAccount(next: Account): void {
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

function leave(): void {
  generation += 1;
  sync?.stop();
  sync = undefined;
}

async function signedIn(userId: string): Promise<void> {
  if (account.status === 'signed-in' && account.userId === userId) return;
  leave();
  const mine = generation;
  localStorage.setItem(USER_KEY, userId);
  const data = await openHomeData(userId);
  if (mine !== generation) return;
  setAccount({ status: 'signed-in', userId, data });
  sync = startSync({
    userId,
    collections: data as unknown as Record<string, Syncable>,
    receiveOnly: Object.entries(COLLECTIONS)
      .filter(([, collection]) => collection.writer === 'server')
      .map(([name]) => name),
    database: `colibri-sync-${userId}`,
    socketUrl: () => {
      const url = new URL('/api/sync', location.href);
      // The session cookie is shared by every tab. If another tab signed in as someone else, the
      // server refuses this socket rather than take this member's rows as theirs.
      url.searchParams.set('member', userId);
      return url;
    },
    currentUser: async () => {
      const response = await fetch('/api/auth/me');
      return ((await response.json()) as { userId: string | null }).userId;
    },
    sessionChanged: () => void refreshAccount(),
  });
}

function signedOut(): void {
  leave();
  localStorage.removeItem(USER_KEY);
  setAccount({ status: 'signed-out' });
}

/** Asks the server who is signed in. Offline, the last known account keeps syncing later. */
export async function refreshAccount(): Promise<void> {
  let userId: string | null;
  try {
    const response = await fetch('/api/auth/me');
    userId = ((await response.json()) as { userId: string | null }).userId;
  } catch {
    userId = localStorage.getItem(USER_KEY);
  }
  if (userId) await signedIn(userId);
  else signedOut();
}

type Registration = Parameters<typeof startRegistration>[0]['optionsJSON'];
type Authentication = Parameters<typeof startAuthentication>[0]['optionsJSON'];

type Profile = { name: string; color: Member['color'] };

/** Signing up either starts a household or joins one with its invitation code. */
export type SignUp = Profile &
  ({ householdName: string; timeZone: string } | { inviteCode: string });

/** Creates a passkey, for a new member or to get back into one. Returns the new recovery code. */
export async function register(code: SignUp | { recoveryCode: string }): Promise<string> {
  const optionsJSON = await post<Registration>('/register/options', code);
  const response = await startRegistration({ optionsJSON });
  const { recoveryCode } = await post<{ recoveryCode: string }>('/register/verify', { response });
  await refreshAccount();
  return recoveryCode;
}

export async function signIn(): Promise<void> {
  const optionsJSON = await post<Authentication>('/login/options');
  const response = await startAuthentication({ optionsJSON });
  await post('/login/verify', { response });
  await refreshAccount();
}

export async function signOut(): Promise<void> {
  // The next member on a shared iPad must not get this member's reminders.
  if (account.status === 'signed-in') await disableNotifications(account.userId).catch(() => {});
  await post('/logout');
  await refreshAccount();
}
