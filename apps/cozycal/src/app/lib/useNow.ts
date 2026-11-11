import { useEffect, useState } from 'react';

/**
 * The current time, refreshed on an interval and whenever the app comes back to the foreground.
 * iOS freezes timers in a suspended app, so nothing may be derived from counting ticks.
 */
export function useNow(intervalMs: number, enabled = true): number {
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    if (!enabled) return;
    const refresh = () => setNow(Date.now());
    refresh();
    const timer = setInterval(refresh, intervalMs);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [intervalMs, enabled]);

  return now;
}
