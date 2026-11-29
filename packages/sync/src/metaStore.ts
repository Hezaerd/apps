import type { RowMeta } from './rows.ts';

/**
 * The sync bookkeeping of one account, kept in its own small IndexedDB database beside its data.
 * Losing any of it is safe: rows are simply compared and exchanged again.
 */
const META = 'meta';
const STATE = 'state';

function request<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.addEventListener('success', () => resolve(req.result));
    req.addEventListener('error', () => reject(req.error ?? new Error('IndexedDB request failed')));
  });
}

function open(name: string): Promise<IDBDatabase> {
  const req = indexedDB.open(name, 1);
  req.addEventListener('upgradeneeded', () => {
    req.result.createObjectStore(META);
    req.result.createObjectStore(STATE);
  });
  return request(req);
}

export interface SyncSnapshot {
  meta: Map<string, RowMeta>;
  cursor: number;
}

export class MetaStore {
  private pending = new Map<string, RowMeta>();
  private flushing: ReturnType<typeof setTimeout> | undefined;

  private constructor(private readonly db: IDBDatabase) {}

  /** Opens the bookkeeping kept in the IndexedDB database `name`. Use one database per account. */
  static async open(name: string): Promise<MetaStore> {
    return new MetaStore(await open(name));
  }

  async load(): Promise<SyncSnapshot> {
    const tx = this.db.transaction([META, STATE], 'readonly');
    const [keys, values, cursor] = await Promise.all([
      request(tx.objectStore(META).getAllKeys()),
      request(tx.objectStore(META).getAll() as IDBRequest<RowMeta[]>),
      request(tx.objectStore(STATE).get('cursor') as IDBRequest<number | undefined>),
    ]);
    const meta = new Map<string, RowMeta>();
    keys.forEach((key, index) => {
      const value = values[index];
      if (value) meta.set(String(key), value);
    });
    return { meta, cursor: cursor ?? 0 };
  }

  /** Queues a write; writes made in the same moment share one transaction. */
  put(key: string, value: RowMeta): void {
    this.pending.set(key, value);
    this.flushing ??= setTimeout(() => this.flush(), 50);
  }

  private flush(): void {
    this.flushing = undefined;
    if (this.pending.size === 0) return;
    const store = this.db.transaction(META, 'readwrite').objectStore(META);
    for (const [key, value] of this.pending) store.put(value, key);
    this.pending.clear();
  }

  setCursor(cursor: number): void {
    this.db.transaction(STATE, 'readwrite').objectStore(STATE).put(cursor, 'cursor');
  }

  close(): void {
    clearTimeout(this.flushing);
    this.flush();
    this.db.close();
  }
}
