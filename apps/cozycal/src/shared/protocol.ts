/**
 * The sync wire format between a device and its notebook, as JSON over a WebSocket.
 *
 * Sync is last-write-wins per row: each row carries the time of its latest change, and the newer
 * change replaces the older one. The server numbers every accepted change with a growing `seq`, so
 * a device asks for "everything after the last seq I saw".
 */

/** One row of one collection. A null value means the row was deleted. */
export interface SyncRow {
  /** Collection name. */
  c: string;
  /** Row key. */
  k: string;
  /** Row content. */
  v: Record<string, unknown> | null;
  /** When the row last changed on the device that changed it, in epoch milliseconds. */
  u: number;
}

export interface ServerRow extends SyncRow {
  /** The server's sequence number for this change. */
  s: number;
}

export type ClientMessage =
  | { t: 'hello'; cursor: number }
  | { t: 'push'; id: number; rows: SyncRow[] };

export type ServerMessage =
  | { t: 'rows'; rows: ServerRow[]; cursor: number; more: boolean }
  | {
      t: 'ack';
      id: number;
      /** Sequence range given to the accepted rows, or null when none were accepted. */
      range: { from: number; to: number } | null;
      /** Rows the server already holds a newer version of. */
      newer: ServerRow[];
    };

export const PUSH_BATCH = 200;
export const PULL_PAGE = 500;
