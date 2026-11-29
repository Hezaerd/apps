import type { RowMeta } from './rows.ts';

/**
 * The sync bookkeeping, kept in its own small IndexedDB database beside their data.
 * Losing any of it is safe: rows are simply compared and exchanged again.
 */
const DB_NAME = 'cozycal-sync';
const META = 'meta';
const STATE = 'state';

function request<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.addEventListener('success', () => resolve(req.result));
    req.addEventListener('error', () => reject(req.error ?? new Error('IndexedDB request failed')));
  });
}

function open(): Promise<IDBDatabase> {
  const req = indexedDB.open(DB_NAME, 1);
  req.addEventListener('upgradeneeded', () => {
    req.result.createObjectStore(META);
    req.result.createObjectStore(STATE);
  });
  return request(req);
}

export interface SyncSnapshot {
  meta: Map<string, RowMeta>;
  cursor: number;
  userId: string | null;
}

export class MetaStore {
  private pending = new Map<string, RowMeta>();
  private flushing: ReturnType<typeof setTimeout> | undefined;

  private constructor(private readonly db: IDBDatabase) {}

  static async open(): Promise<MetaStore> {
    return new MetaStore(await open());
  }

  async load(): Promise<SyncSnapshot> {
    const tx = this.db.transaction([META, STATE], 'readonly');
    const [keys, values, cursor, userId] = await Promise.all([
      request(tx.objectStore(META).getAllKeys()),
      request(tx.objectStore(META).getAll() as IDBRequest<RowMeta[]>),
      request(tx.objectStore(STATE).get('cursor') as IDBRequest<number | undefined>),
      request(tx.objectStore(STATE).get('userId') as IDBRequest<string | undefined>),
    ]);
    const meta = new Map<string, RowMeta>();
    keys.forEach((key, index) => {
      const value = values[index];
      if (value) meta.set(String(key), value);
    });
    return { meta, cursor: cursor ?? 0, userId: userId ?? null };
  }

  /** Queues a write; writes made in the same moment share one transaction. */
  put(key: string, value: RowMeta): void {
    this.pending.set(key, value);
    this.flushing ??= setTimeout(() => this.flush(), 50);
  }

  private flush(): void {
    this.flushing = undefined;
    const store = this.db.transaction(META, 'readwrite').objectStore(META);
    for (const [key, value] of this.pending) store.put(value, key);
    this.pending.clear();
  }

  setCursor(cursor: number): void {
    this.db.transaction(STATE, 'readwrite').objectStore(STATE).put(cursor, 'cursor');
  }

  /** Forgets everything and binds the bookkeeping to another account. */
  async reset(userId: string): Promise<void> {
    this.pending.clear();
    const tx = this.db.transaction([META, STATE], 'readwrite');
    tx.objectStore(META).clear();
    tx.objectStore(STATE).clear();
    await request(tx.objectStore(STATE).put(userId, 'userId'));
  }
}
