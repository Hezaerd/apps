import { Link, useNavigate } from '@tanstack/react-router';

import type { Block, Session, Subject } from '../data/db.ts';
import { startSession } from '../data/sessions.ts';
import type { IsoDate } from '../lib/dates.ts';
import { formatClock, pickNow, remainingMs, studiedMs } from '../lib/session.ts';
import { formatTime, minutesNow } from '../lib/time.ts';
import { useNow } from '../lib/useNow.ts';
import { blockLabel } from './blockLabel.ts';

interface NowCardProps {
  date: IsoDate;
  blocks: readonly Block[];
  subjects: ReadonlyMap<string, Subject>;
  active: Session | undefined;
}

/** Today's single next step: the running session, or the block to start. */
export function NowCard({ date, blocks, subjects, active }: NowCardProps) {
  const navigate = useNavigate();
  const now = useNow(active ? 1000 : 30_000);

  if (active) {
    const remaining = remainingMs(active, now);
    const paused = active.pausedAt !== null;
    let status = `${formatClock(studiedMs(active, now))} étudié`;
    if (paused) status = 'En pause';
    else if (remaining !== null && remaining >= 0) status = `Il reste ${formatClock(remaining)}`;

    return (
      <section className="card now-card is-active" aria-label="Session en cours">
        <div className="now-text">
          <span className="card-title">Session en cours</span>
          <span className="now-title">{active.title}</span>
          <span className="now-meta" role="timer">
            {status}
          </span>
        </div>
        <Link className="button" to="/focus">
          Voir le minuteur
        </Link>
      </section>
    );
  }

  const pick = pickNow(blocks, minutesNow(new Date(now)));

  function start(block?: Block) {
    const subject = block?.subjectId ? subjects.get(block.subjectId) : undefined;
    startSession({
      date,
      title: block ? blockLabel(block, subject) : 'Session libre',
      subjectId: block?.subjectId ?? null,
      block,
    });
    void navigate({ to: '/focus' });
  }

  if (!pick) {
    return (
      <section className="card now-card" aria-label="Maintenant">
        <div className="now-text">
          <span className="card-title">Maintenant</span>
          <span className="now-title">Rien de prévu</span>
        </div>
        <button type="button" className="button" onClick={() => start()}>
          Session libre
        </button>
      </section>
    );
  }

  const { kind, block } = pick;
  const subject = block.subjectId ? subjects.get(block.subjectId) : undefined;

  return (
    <section className="card now-card" aria-label={kind === 'current' ? 'Maintenant' : 'Ensuite'}>
      <div className="now-text">
        <span className="card-title">{kind === 'current' ? 'Maintenant' : 'Ensuite'}</span>
        <span className="now-title">{blockLabel(block, subject)}</span>
        <span className="now-meta">
          {kind === 'current' ? `jusqu'à ${formatTime(block.end)}` : `à ${formatTime(block.start)}`}
        </span>
      </div>
      <button type="button" className="button" onClick={() => start(block)}>
        Commencer
      </button>
    </section>
  );
}
