import { startSync } from '@hezaerd/sync/engine';
import type { Sync, Syncable } from '@hezaerd/sync/engine';
import { startAuthentication, startRegistration } from '@simplewebauthn/browser';
import { useSyncExternalStore } from 'react';

import type { CollectionName } from '../../shared/records.ts';
import {
  assets,
  blocks,
  dayNotes,
  decorations,
  settings,
  strokes,
  subjects,
  tasks,
} from '../data/db.ts';
import { uploadPending } from '../decor/images.ts';

/** `unknown` until the server has answered once; the app is fully usable meanwhile. */
export type Account = 'unknown' | 'signed-out' | 'signed-in';

// Remembers the account across launches, so sync can resume while offline.
const USER_KEY = 'cozycal.user';

/** Every collection syncs both ways: the user's devices and the assistants all write each one. */
const COLLECTIONS = {
  tasks,
  subjects,
  blocks,
  dayNotes,
  decorations,
  assets,
  settings,
  strokes,
} satisfies Record<CollectionName, unknown> as unknown as Record<string, Syncable>;

/**
 * Where the sync bookkeeping lived before each account got its own database. It was shared by
 * every account and recorded whose it was under `userId` in its `state` store.
 */
const LEGACY_SYNC_DB = 'cozycal-sync';

let account: Account = 'unknown';
let sync: { userId: string; run: Sync | undefined } | undefined;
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

/**
 * The database that keeps `userId`'s sync bookkeeping. The account that owned the old shared one
 * keeps it, so edits made offline before this version still reach the server with their time.
 */
async function syncDatabase(userId: string): Promise<string> {
  const owner = await legacyOwner().catch(() => null);
  return owner === userId ? LEGACY_SYNC_DB : `cozycal-sync-${userId}`;
}

async function legacyOwner(): Promise<string | null> {
  const databases = await indexedDB.databases();
  if (!databases.some((database) => database.name === LEGACY_SYNC_DB)) return null;
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open(LEGACY_SYNC_DB);
    req.addEventListener('success', () => resolve(req.result));
    req.addEventListener('error', () => reject(req.error));
  });
  try {
    if (!db.objectStoreNames.contains('state')) return null;
    const req = db.transaction('state', 'readonly').objectStore('state').get('userId');
    const owner = await new Promise<unknown>((resolve, reject) => {
      req.addEventListener('success', () => resolve(req.result));
      req.addEventListener('error', () => reject(req.error));
    });
    return typeof owner === 'string' ? owner : null;
  } finally {
    db.close();
  }
}

function stopSync(): void {
  sync?.run?.stop();
  sync = undefined;
}

async function signedIn(userId: string): Promise<void> {
  localStorage.setItem(USER_KEY, userId);
  setAccount('signed-in');
  void uploadPending();
  if (sync?.userId === userId) return;
  stopSync();
  const mine = { userId, run: undefined as Sync | undefined };
  sync = mine;
  const database = await syncDatabase(userId);
  // Signed out, or signed in as someone else, while the database was being found.
  if (sync !== mine) return;
  mine.run = startSync({
    userId,
    collections: COLLECTIONS,
    database,
    socketUrl: () => new URL('/api/sync', location.href),
    currentUser: async () => {
      const response = await fetch('/api/auth/me');
      return ((await response.json()) as { userId: string | null }).userId;
    },
    sessionChanged: () => void refreshAccount(),
  });
}

function signedOut(): void {
  stopSync();
  localStorage.removeItem(USER_KEY);
  setAccount('signed-out');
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
 * Signs in with the passkey without starting sync. The /connect page often runs in a browser the user
 * only opens for that, which should not download the whole notebook.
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
