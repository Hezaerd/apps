import { MetaStore } from './metaStore.ts';
import { PUSH_BATCH } from './protocol.ts';
import type { ClientMessage, ServerMessage, ServerRow, SyncRow } from './protocol.ts';
import { DELETED, hashRow, isDirty, mergeRemote, plainRow } from './rows.ts';
import type { RowMeta } from './rows.ts';
import { setSyncStatus } from './status.ts';

/**
 * Keeps one user's on-device collections and their Durable Object on the server in step.
 *
 * The collections stay the source of truth for the UI and work with no network. The engine
 * watches them, remembers for each row which version the server holds, and exchanges whatever
 * differs. Every step can be repeated safely, so a crash or a lost connection only delays it.
 */

/** The slice of a TanStack DB collection the engine needs, without each collection's row type. */
export interface Syncable {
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

const SEPARATOR = '\n';
const metaKey = (collection: string, key: string) => `${collection}${SEPARATOR}${key}`;

function splitKey(key: string): [collection: string, id: string] {
  const at = key.indexOf(SEPARATOR);
  return [key.slice(0, at), key.slice(at + 1)];
}

export interface Sync {
  /** Stops syncing. The user's data stays on the device. */
  stop(): void;
}

export interface SyncOptions {
  /** The signed-in user. A run syncs this user's rows and no one else's. */
  userId: string;
  /** The on-device collections, under the collection names the server uses. */
  collections: Record<string, Syncable>;
  /** Collections only the server writes. Devices receive them and never push them. */
  receiveOnly?: readonly string[];
  /** The IndexedDB database that keeps this user's sync bookkeeping. */
  database: string;
  /** The sync socket's address. Asked again for every connection. */
  socketUrl(): URL;
  /** Who the session belongs to now, or null when signed out. May throw when offline. */
  currentUser(): Promise<string | null>;
  /** Called when the session no longer belongs to `userId`. */
  sessionChanged(): void;
}

/**
 * Starts syncing `collections` for the signed-in user. Every piece of state lives in this one
 * run, so a run that was stopped can never touch the next account's rows.
 */
export function startSync(options: SyncOptions): Sync {
  const { userId, sessionChanged } = options;
  const all = options.collections;
  // Devices never write the server's collections, so those only receive.
  const receiveOnly = new Set(options.receiveOnly);
  const pushed = Object.fromEntries(Object.entries(all).filter(([name]) => !receiveOnly.has(name)));

  let store: MetaStore | undefined;
  let meta = new Map<string, RowMeta>();
  let cursor = 0;
  const dirty = new Set<string>();

  let running = true;
  let socket: WebSocket | undefined;
  /** For each row in flight: the hash and the time that were sent. */
  let inflight: { id: number; sent: Map<string, { hash: string; at: number }> } | undefined;
  /** The row `applyRemote` is writing. Its change event comes back synchronously, and is no edit. */
  let applying: string | undefined;
  let nextPushId = 1;
  let lastClock = 0;
  let retryDelay = 1000;
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  let pushTimer: ReturnType<typeof setTimeout> | undefined;
  let subscriptions: { unsubscribe(): void }[] = [];

  /** A clock that never repeats or goes back, so two quick edits keep their order. */
  function clock(): number {
    lastClock = Math.max(Date.now(), lastClock + 1);
    return lastClock;
  }

  function localHash(key: string): string {
    const [collection, id] = splitKey(key);
    const row = Object.hasOwn(all, collection) ? all[collection]?.get(id) : null;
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

  function reconcile(): void {
    dirty.clear();
    for (const [name, collection] of Object.entries(pushed)) {
      for (const [id] of collection.entries()) {
        const key = metaKey(name, String(id));
        // A row the engine never saw change has an unknown age: it must not override the server.
        if (!meta.has(key)) setMeta(key, { hash: null, updatedAt: 0, serverAt: 0 });
        track(key);
      }
    }
    for (const key of meta.keys()) {
      const [collection] = splitKey(key);
      if (Object.hasOwn(pushed, collection)) track(key);
    }
    reportPending();
  }

  function onLocalChanges(
    name: string,
    changes: { type: string; key: string | number; value: object }[],
  ): void {
    for (const change of changes) {
      const key = metaKey(name, String(change.key));
      if (key === applying) continue;
      // Every edit gets its own time, also one back to the contents the server holds.
      const known = meta.get(key);
      setMeta(key, {
        hash: known?.hash ?? null,
        updatedAt: clock(),
        serverAt: known ? (known.serverAt ?? known.updatedAt) : 0,
      });
      track(key);
    }
    reportPending();
    pushTimer ??= setTimeout(() => {
      pushTimer = undefined;
      push();
    }, 300);
  }

  function applyRemote(rows: ServerRow[]): void {
    for (const row of rows) {
      const collection = all[row.c];
      if (!Object.hasOwn(all, row.c) || !collection) continue;
      const key = metaKey(row.c, row.k);
      const remoteHash = row.v === null ? DELETED : hashRow(row.v);
      const decision = mergeRemote(meta.get(key), localHash(key), remoteHash, row.u);
      if (decision === 'keep-local') continue;

      setMeta(key, { hash: remoteHash, updatedAt: row.u, serverAt: row.u });
      dirty.delete(key);
      if (decision === 'same') continue;

      const value = row.v;
      applying = key;
      try {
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
      } finally {
        applying = undefined;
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
    const sent = new Map<string, { hash: string; at: number }>();
    for (const key of dirty) {
      if (rows.length === PUSH_BATCH) break;
      const [collection, id] = splitKey(key);
      const row = pushed[collection]?.get(id);
      const at = meta.get(key)?.updatedAt ?? 0;
      rows.push({ c: collection, k: id, v: row ? plainRow(row) : null, u: at });
      sent.set(key, { hash: row ? hashRow(row) : DELETED, at });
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
    for (const [key, { hash, at }] of inflight.sent) {
      if (refused.has(key)) continue;
      setMeta(key, { hash, updatedAt: meta.get(key)?.updatedAt ?? 0, serverAt: at });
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

    const url = options.socketUrl();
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
      if (socket === current && typeof event.data === 'string')
        onMessage(JSON.parse(event.data) as ServerMessage);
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
      const current = await options.currentUser();
      if (running && current !== userId) sessionChanged();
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

  async function begin(): Promise<void> {
    const opened = await MetaStore.open(options.database);
    if (!running) {
      opened.close();
      return;
    }
    store = opened;
    const snapshot = await opened.load();
    if (!running) return;
    ({ meta, cursor } = snapshot);

    await Promise.all(Object.values(all).map((collection) => collection.preload()));
    if (!running) return;

    reconcile();
    // Saying "no initial state" out loud matters: left unset, the subscription silently drops
    // deletes of rows it has not itself announced, and those deletes would never reach the server.
    subscriptions = Object.entries(pushed).map(([name, collection]) =>
      collection.subscribeChanges((changes) => onLocalChanges(name, changes), {
        includeInitialState: false,
      }),
    );
    globalThis.addEventListener('online', wake);
    document.addEventListener('visibilitychange', wake);
    connect();
  }

  void begin();

  return {
    stop() {
      running = false;
      clearTimeout(retryTimer);
      clearTimeout(pushTimer);
      for (const subscription of subscriptions) subscription.unsubscribe();
      subscriptions = [];
      globalThis.removeEventListener('online', wake);
      document.removeEventListener('visibilitychange', wake);
      socket?.close();
      socket = undefined;
      store?.close();
      store = undefined;
      setSyncStatus({ phase: 'off', pending: 0 });
    },
  };
}
