import { PUSH_BATCH } from '../../shared/protocol.ts';
import type { ClientMessage, ServerMessage, ServerRow, SyncRow } from '../../shared/protocol.ts';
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
import { MetaStore } from './metaStore.ts';
import { DELETED, hashRow, isDirty, mergeRemote, plainRow } from './rows.ts';
import type { RowMeta } from './rows.ts';
import { setSyncStatus } from './status.ts';

/**
 * Keeps the on-device collections and the notebook on the server in step.
 *
 * The collections stay the source of truth for the UI and work with no network. This engine
 * watches them, remembers for each row which version the server holds, and exchanges whatever
 * differs. Every step can be repeated safely, so a crash or a lost connection only delays it.
 */

/** The slice of a TanStack DB collection the engine needs, without each collection's row type. */
interface Syncable {
  preload(): Promise<void>;
  entries(): IterableIterator<[string | number, object]>;
  get(key: string): object | undefined;
  has(key: string): boolean;
  insert(row: object): unknown;
  update(key: string, change: (draft: Record<string, unknown>) => void): unknown;
  delete(key: string): unknown;
  subscribeChanges(
    listener: (changes: { type: string; key: string | number; value: object }[]) => void,
    options: { includeInitialState: false },
  ): { unsubscribe(): void };
}

const COLLECTIONS: Record<string, Syncable> = {
  tasks: tasks as unknown as Syncable,
  subjects: subjects as unknown as Syncable,
  blocks: blocks as unknown as Syncable,
  dayNotes: dayNotes as unknown as Syncable,
  decorations: decorations as unknown as Syncable,
  assets: assets as unknown as Syncable,
  settings: settings as unknown as Syncable,
  strokes: strokes as unknown as Syncable,
} satisfies Record<CollectionName, Syncable>;

const SEPARATOR = '\n';
const metaKey = (collection: string, key: string) => `${collection}${SEPARATOR}${key}`;

function splitKey(key: string): [collection: string, id: string] {
  const at = key.indexOf(SEPARATOR);
  return [key.slice(0, at), key.slice(at + 1)];
}

let store: MetaStore | undefined;
let meta = new Map<string, RowMeta>();
let cursor = 0;
const dirty = new Set<string>();

let running = false;
let socket: WebSocket | undefined;
let inflight: { id: number; sent: Map<string, string> } | undefined;
let nextPushId = 1;
let lastClock = 0;
let retryDelay = 1000;
let retryTimer: ReturnType<typeof setTimeout> | undefined;
let pushTimer: ReturnType<typeof setTimeout> | undefined;
let subscriptions: { unsubscribe(): void }[] = [];
let onSignedOut: (() => void) | undefined;

/** A clock that never repeats or goes back, so two quick edits keep their order. */
function clock(): number {
  lastClock = Math.max(Date.now(), lastClock + 1);
  return lastClock;
}

function localHash(key: string): string {
  const [collection, id] = splitKey(key);
  const row = COLLECTIONS[collection]?.get(id);
  return row ? hashRow(row) : DELETED;
}

function setMeta(key: string, value: RowMeta): void {
  meta.set(key, value);
  store?.put(key, value);
}

function track(key: string): void {
  if (isDirty(meta.get(key), localHash(key))) dirty.add(key);
  else dirty.delete(key);
}

function reportPending(): void {
  setSyncStatus({ pending: dirty.size });
}

/** Finds every difference between the device and what the server is known to hold. */
function reconcile(): void {
  dirty.clear();
  for (const [name, collection] of Object.entries(COLLECTIONS)) {
    for (const [id] of collection.entries()) {
      const key = metaKey(name, String(id));
      // A row the engine never saw change has an unknown age: it must not override the server.
      if (!meta.has(key)) setMeta(key, { hash: null, updatedAt: 0 });
      track(key);
    }
  }
  for (const key of meta.keys()) {
    const [collection] = splitKey(key);
    if (Object.hasOwn(COLLECTIONS, collection)) track(key);
  }
  reportPending();
}

function onLocalChanges(
  name: string,
  changes: { type: string; key: string | number; value: object }[],
): void {
  for (const change of changes) {
    const key = metaKey(name, String(change.key));
    const hash = change.type === 'delete' ? DELETED : hashRow(change.value);
    const known = meta.get(key);
    // Rows written by `applyRemote` arrive here too; their meta already matches, so they stay clean.
    if (known?.hash === hash) {
      dirty.delete(key);
      continue;
    }
    setMeta(key, { hash: known?.hash ?? null, updatedAt: clock() });
    dirty.add(key);
  }
  reportPending();
  pushTimer ??= setTimeout(() => {
    pushTimer = undefined;
    push();
  }, 300);
}

function applyRemote(rows: ServerRow[]): void {
  for (const row of rows) {
    const collection = COLLECTIONS[row.c];
    if (!collection) continue;
    const key = metaKey(row.c, row.k);
    const remoteHash = row.v === null ? DELETED : hashRow(row.v);
    const decision = mergeRemote(meta.get(key), localHash(key), remoteHash, row.u);
    if (decision === 'keep-local') continue;

    setMeta(key, { hash: remoteHash, updatedAt: row.u });
    dirty.delete(key);
    if (decision === 'same') continue;

    const value = row.v;
    if (value === null) {
      if (collection.has(row.k)) collection.delete(row.k);
    } else if (collection.has(row.k)) {
      collection.update(row.k, (draft) => {
        for (const field of Object.keys(draft)) {
          if (!field.startsWith('$') && !(field in value)) delete draft[field];
        }
        Object.assign(draft, value);
      });
    } else {
      collection.insert(value);
    }
  }
  reportPending();
}

function send(message: ClientMessage): void {
  socket?.send(JSON.stringify(message));
}

function push(): void {
  if (socket?.readyState !== WebSocket.OPEN || inflight || dirty.size === 0) return;

  const rows: SyncRow[] = [];
  const sent = new Map<string, string>();
  for (const key of dirty) {
    if (rows.length === PUSH_BATCH) break;
    const [collection, id] = splitKey(key);
    const row = COLLECTIONS[collection]?.get(id);
    rows.push({
      c: collection,
      k: id,
      v: row ? plainRow(row) : null,
      u: meta.get(key)?.updatedAt ?? 0,
    });
    sent.set(key, row ? hashRow(row) : DELETED);
  }

  inflight = { id: nextPushId, sent };
  nextPushId += 1;
  send({ t: 'push', id: inflight.id, rows });
}

function onMessage(message: ServerMessage): void {
  if (message.t === 'rows') {
    applyRemote(message.rows);
    if (message.cursor > cursor) {
      cursor = message.cursor;
      store?.setCursor(cursor);
    }
    if (!message.more) {
      setSyncStatus({ phase: 'synced' });
      push();
    }
    return;
  }

  if (message.id !== inflight?.id) return;
  const refused = new Set(message.newer.map((row) => metaKey(row.c, row.k)));
  for (const [key, hash] of inflight.sent) {
    if (refused.has(key)) continue;
    setMeta(key, { hash, updatedAt: meta.get(key)?.updatedAt ?? 0 });
    track(key);
  }
  inflight = undefined;
  applyRemote(message.newer);

  // Our own rows are not sent back to us: skip over them when nothing else came in between.
  if (message.range && cursor === message.range.from - 1) {
    cursor = message.range.to;
    store?.setCursor(cursor);
  }
  reportPending();
  push();
}

function connect(): void {
  if (!running || socket) return;
  clearTimeout(retryTimer);
  setSyncStatus({ phase: navigator.onLine ? 'connecting' : 'offline' });

  const url = new URL('/api/sync', location.href);
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
  const current = new WebSocket(url);
  socket = current;
  let opened = false;

  current.addEventListener('open', () => {
    opened = true;
    retryDelay = 1000;
    send({ t: 'hello', cursor });
  });
  current.addEventListener('message', (event) => {
    if (typeof event.data === 'string') onMessage(JSON.parse(event.data) as ServerMessage);
  });
  current.addEventListener('close', () => {
    if (socket !== current) return;
    socket = undefined;
    inflight = undefined;
    if (!running) return;
    setSyncStatus({ phase: 'offline' });
    // A socket that never opened may mean the session has ended rather than the network.
    if (!opened) void checkSession();
    retryTimer = setTimeout(connect, retryDelay);
    retryDelay = Math.min(retryDelay * 2, 30_000);
  });
}

async function checkSession(): Promise<void> {
  try {
    const response = await fetch('/api/auth/me');
    const body = (await response.json()) as { userId: string | null };
    if (!body.userId) onSignedOut?.();
  } catch {
    // Offline: keep retrying quietly.
  }
}

function wake(): void {
  if (!running || document.visibilityState !== 'visible') return;
  if (socket) push();
  else {
    retryDelay = 1000;
    connect();
  }
}

/** Starts syncing for the signed-in user. Safe to call again while running. */
export async function startSync(userId: string, signedOut: () => void): Promise<void> {
  if (running) return;
  running = true;
  onSignedOut = signedOut;

  store ??= await MetaStore.open();
  let snapshot = await store.load();
  if (snapshot.userId !== userId) {
    await store.reset(userId);
    snapshot = { meta: new Map(), cursor: 0, userId };
  }
  meta = snapshot.meta;
  cursor = snapshot.cursor;

  await Promise.all(Object.values(COLLECTIONS).map((collection) => collection.preload()));
  if (!running) return;

  reconcile();
  // Saying "no initial state" out loud matters: left unset, the subscription silently drops
  // deletes of rows it has not itself announced, and those deletes would never reach the server.
  subscriptions = Object.entries(COLLECTIONS).map(([name, collection]) =>
    collection.subscribeChanges((changes) => onLocalChanges(name, changes), {
      includeInitialState: false,
    }),
  );
  globalThis.addEventListener('online', wake);
  document.addEventListener('visibilitychange', wake);
  connect();
}

/** Stops syncing. Their data stays on the device. */
export function stopSync(): void {
  running = false;
  clearTimeout(retryTimer);
  clearTimeout(pushTimer);
  pushTimer = undefined;
  for (const subscription of subscriptions) subscription.unsubscribe();
  subscriptions = [];
  globalThis.removeEventListener('online', wake);
  document.removeEventListener('visibilitychange', wake);
  socket?.close();
  socket = undefined;
  inflight = undefined;
  dirty.clear();
  setSyncStatus({ phase: 'off', pending: 0 });
}
