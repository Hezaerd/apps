/** Marks a row that no longer exists, where a content hash would otherwise go. */
export const DELETED = 'deleted';

/** The row as plain data. TanStack DB adds `$`-prefixed bookkeeping fields that must not sync. */
export function plainRow(row: object): Record<string, unknown> {
  const plain: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(row)) {
    if (!key.startsWith('$') && value !== undefined) plain[key] = value;
  }
  return plain;
}

function stable(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`;
  const entries = Object.entries(value)
    .filter(([, entry]) => entry !== undefined)
    .toSorted(([a], [b]) => (a < b ? -1 : 1));
  return `{${entries.map(([key, entry]) => `${JSON.stringify(key)}:${stable(entry)}`).join(',')}}`;
}

/** A short fingerprint of a row's content, the same whatever order its fields are in. */
export function hashRow(row: object): string {
  const text = stable(plainRow(row));
  // cyrb53: a fast 53-bit string hash, ample for telling two versions of one row apart.
  let h1 = 0xde_ad_be_ef;
  let h2 = 0x41_c6_ce_57;
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    h1 = Math.imul(h1 ^ code, 2_654_435_761);
    h2 = Math.imul(h2 ^ code, 1_597_334_677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2_246_822_507) ^ Math.imul(h2 ^ (h2 >>> 13), 3_266_489_909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2_246_822_507) ^ Math.imul(h1 ^ (h1 >>> 13), 3_266_489_909);
  return (4_294_967_296 * (2_097_151 & h2) + (h1 >>> 0)).toString(36);
}

/** What the device knows about one row's standing with the server. */
export interface RowMeta {
  /** Fingerprint of the version the server holds, `DELETED`, or null if it has never had the row. */
  hash: string | null;
  /** When the row last changed, here or on another device. Zero when unknown. */
  updatedAt: number;
  /**
   * The time of the version the server holds, as far as this device knows. Meta saved before
   * this field existed lacks it, and reads as `updatedAt`.
   */
  serverAt?: number;
}

/**
 * True when the server does not hold the local version yet: its contents differ, or it has a
 * newer time. An edit back to the contents the server holds must still go out with its time, or
 * an older edit that reaches the server later would win over it.
 */
export function isDirty(meta: RowMeta | undefined, localHash: string): boolean {
  if (!meta) return localHash !== DELETED;
  return meta.hash !== localHash || meta.updatedAt > (meta.serverAt ?? meta.updatedAt);
}

/**
 * What to do with a row version arriving from the server.
 * A local change that has not reached the server yet survives only if it is the newer one, even
 * when its contents match: the server must still learn its time.
 */
export function mergeRemote(
  meta: RowMeta | undefined,
  localHash: string,
  remoteHash: string,
  remoteUpdatedAt: number,
): 'same' | 'keep-local' | 'take-remote' {
  if (isDirty(meta, localHash) && (meta?.updatedAt ?? 0) > remoteUpdatedAt) return 'keep-local';
  if (localHash === remoteHash) return 'same';
  return 'take-remote';
}
