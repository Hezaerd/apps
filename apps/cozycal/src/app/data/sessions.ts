import type { IsoDate } from '../lib/dates.ts';
import { toLocalDate } from '../lib/dates.ts';
import { sessions } from './db.ts';
import type { Block, Session } from './db.ts';

interface StartOptions {
  date: IsoDate;
  title: string;
  subjectId: string | null;
  /** Start from a planned block to count down to its end. */
  block?: Block;
}

export function startSession({ date, title, subjectId, block }: StartOptions): void {
  const now = Date.now();
  let targetEnd: number | null = null;
  if (block) {
    const end = toLocalDate(block.date);
    end.setMinutes(block.end);
    // A block that has already ended gives nothing to count down to.
    if (end.getTime() > now) targetEnd = end.getTime();
  }

  sessions.insert({
    id: crypto.randomUUID(),
    date,
    subjectId,
    blockId: block?.id ?? null,
    title,
    startedAt: now,
    endedAt: null,
    pausedAt: null,
    pausedMs: 0,
    targetEnd,
    done: false,
  });
}

export function pauseSession(session: Session): void {
  if (session.pausedAt !== null) return;
  sessions.update(session.id, (draft) => {
    draft.pausedAt = Date.now();
  });
}

export function resumeSession(session: Session): void {
  const { pausedAt } = session;
  if (pausedAt === null) return;
  sessions.update(session.id, (draft) => {
    draft.pausedMs += Date.now() - pausedAt;
    draft.pausedAt = null;
  });
}

export function finishSession(session: Session): void {
  const now = Date.now();
  sessions.update(session.id, (draft) => {
    if (draft.pausedAt !== null) draft.pausedMs += now - draft.pausedAt;
    draft.pausedAt = null;
    draft.endedAt = now;
    draft.done = true;
  });
}
