import { useSyncExternalStore } from 'react';

export interface SyncStatus {
  /** `off`: not signed in. `offline`: signed in, waiting for the network. */
  phase: 'off' | 'connecting' | 'synced' | 'offline';
  /** Local changes not yet confirmed by the server. */
  pending: number;
}

let status: SyncStatus = { phase: 'off', pending: 0 };
const listeners = new Set<() => void>();

export function setSyncStatus(patch: Partial<SyncStatus>): void {
  const next = { ...status, ...patch };
  if (next.phase === status.phase && next.pending === status.pending) return;
  status = next;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useSyncStatus(): SyncStatus {
  return useSyncExternalStore(subscribe, () => status);
}
