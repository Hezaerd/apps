import { eq, useLiveQuery } from '@tanstack/react-db';

import { sessions } from './db.ts';
import type { Session } from './db.ts';

/** The session being studied right now, if any. Only one runs at a time. */
export function useActiveSession(): Session | undefined {
  const { data } = useLiveQuery({
    query: (q) => q.from({ session: sessions }).where(({ session }) => eq(session.done, false)),
  });
  return data[0];
}
