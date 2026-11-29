import type { ServerRow, SyncRow } from '@hezaerd/sync/protocol';
import type { MemberId } from './records.ts';
import type { Push, ReminderHousehold } from './reminders.ts';

export interface NotificationChange {
  home: ReminderHousehold;
  rows: readonly ServerRow[];
  before: ReadonlyMap<string, SyncRow['v']>;
  memberId: MemberId;
  trip: { hadClaims: boolean; holders: ReadonlySet<MemberId> } | null;
  now: number;
  timeZone: string;
}

export type Delivery = { to: MemberId; push: Push };
export type Notifier = (change: NotificationChange) => Delivery[];

export function rowKey(row: Pick<SyncRow, 'c' | 'k'>): string {
  return `${row.c}:${row.k}`;
}
