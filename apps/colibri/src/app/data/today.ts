import { useSyncExternalStore } from 'react';

import { localDate } from '../../shared/plan.ts';
import type { IsoDate } from '../../shared/records.ts';

function subscribe(onChange: () => void): () => void {
  // A home screen app can stay open past midnight, so the day is checked again over time too.
  const timer = setInterval(onChange, 60_000);
  document.addEventListener('visibilitychange', onChange);
  return () => {
    clearInterval(timer);
    document.removeEventListener('visibilitychange', onChange);
  };
}

export function useToday(): IsoDate {
  return useSyncExternalStore(subscribe, () => localDate(new Date()));
}

/** The current minute, for labels that expire, such as « Relancé à 18:02 ». */
export function useMinute(): number {
  return useSyncExternalStore(subscribe, () => Math.floor(Date.now() / 60_000) * 60_000);
}
