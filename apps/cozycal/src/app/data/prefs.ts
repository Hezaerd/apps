import { useLiveQuery } from '@tanstack/react-db';

import { settings } from './db.ts';
import type { Settings } from './db.ts';

/** The user's settings, with a value for everything. The stored row only holds what they changed. */
export type Prefs = Required<Omit<Settings, 'id'>>;

export const DEFAULT_PREFS: Prefs = {
  theme: 'rose',
  font: 'lexend',
  handTitles: true,
  dayStart: 7 * 60,
  dayEnd: 22 * 60,
};

export function usePrefs(): Prefs & { ready: boolean } {
  const { data, isReady } = useLiveQuery({ query: (q) => q.from({ row: settings }) });
  const { id: _id, ...stored } = data[0] ?? { id: 'me' };
  return { ...DEFAULT_PREFS, ...stored, ready: isReady };
}

export function savePrefs(patch: Partial<Prefs>): void {
  if (settings.has('me')) {
    settings.update('me', (row) => {
      Object.assign(row, patch);
    });
  } else {
    settings.insert({ id: 'me', ...patch });
  }
}
