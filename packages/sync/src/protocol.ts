/**
 * The sync wire format between a device and its Durable Object, as JSON over a WebSocket.
 *
 * Sync is last-write-wins per row: each row carries the time of its latest change, and the newer
 * change replaces the older one. The server numbers every accepted change with a growing `seq`, so
 * a device asks for "everything after the last seq I saw".
 */
import * as z from 'zod/mini';

/** One row of one collection. A null value means the row was deleted. */
export const syncRowSchema = z.object({
  /** Collection name. */
  c: z.string(),
  /** Row key. */
  k: z.string(),
  /** Row content. */
  v: z.nullable(z.record(z.string(), z.unknown())),
  /** When the row last changed on the device that changed it, in epoch milliseconds. */
  u: z.number(),
});
export type SyncRow = z.infer<typeof syncRowSchema>;

export interface ServerRow extends SyncRow {
  /** The server's sequence number for this change. */
  s: number;
}

export const PUSH_BATCH = 200;
export const PULL_PAGE = 500;

export const clientMessageSchema = z.discriminatedUnion('t', [
  z.object({ t: z.literal('hello'), cursor: z.int().check(z.nonnegative()) }),
  z.object({
    t: z.literal('push'),
    id: z.number(),
    rows: z.array(syncRowSchema).check(z.maxLength(PUSH_BATCH)),
  }),
]);
export type ClientMessage = z.infer<typeof clientMessageSchema>;

export type ServerMessage =
  | { t: 'rows'; rows: ServerRow[]; cursor: number; more: boolean }
  | {
      t: 'ack';
      id: number;
      /** Sequence range given to the accepted rows, or null when none were accepted. */
      range: { from: number; to: number } | null;
      /** Rows the server refused or already holds a newer version of, as it holds them. */
      newer: ServerRow[];
    };
