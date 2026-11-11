import { Link, useNavigate } from '@tanstack/react-router';
import { useEffect } from 'react';

import type { Session } from '../data/db.ts';
import { finishSession, pauseSession, resumeSession } from '../data/sessions.ts';
import { useActiveSession } from '../data/useActiveSession.ts';
import { formatClock, progress, remainingMs, studiedMs } from '../lib/session.ts';
import { useNow } from '../lib/useNow.ts';

const RADIUS = 88;
const CIRCUMFERENCE = 2 * Math.PI * RADIUS;

/** One thing on screen while they studies: the timer. */
export function FocusPage() {
  const session = useActiveSession();

  if (!session) {
    return (
      <main className="focus">
        <h1 className="focus-title">Aucune session en cours</h1>
        <Link className="button" to="/">
          Retour à ma journée
        </Link>
      </main>
    );
  }

  return <Timer session={session} />;
}

function Timer({ session }: { session: Session }) {
  const navigate = useNavigate();
  const paused = session.pausedAt !== null;
  const now = useNow(1000);
  useScreenAwake(!paused);

  const studied = studiedMs(session, now);
  const remaining = remainingMs(session, now);
  const done = progress(session, now);
  const overtime = remaining !== null && remaining < 0;

  let big = formatClock(studied);
  let caption = 'étudié';
  if (remaining !== null) {
    big = overtime ? `+${formatClock(remaining)}` : formatClock(remaining);
    caption = overtime ? 'en plus' : 'il reste';
  }

  function finish() {
    finishSession(session);
    void navigate({ to: '/' });
  }

  return (
    <main className="focus">
      <Link className="focus-back" to="/">
        ‹ Ma journée
      </Link>

      <h1 className="focus-title">{session.title}</h1>
      <p className="focus-status">
        {paused ? 'En pause' : overtime ? "C'est l'heure !" : 'En cours'}
      </p>

      <div className={paused ? 'ring is-paused' : 'ring'}>
        <svg viewBox="0 0 200 200" aria-hidden="true">
          <circle className="ring-track" cx="100" cy="100" r={RADIUS} />
          {done !== null && (
            <circle
              className="ring-fill"
              cx="100"
              cy="100"
              r={RADIUS}
              strokeDasharray={CIRCUMFERENCE}
              strokeDashoffset={CIRCUMFERENCE * (1 - done)}
            />
          )}
        </svg>
        <div className="ring-text" role="timer">
          <span className="ring-big">{big}</span>
          <span className="ring-caption">{caption}</span>
        </div>
      </div>

      {remaining !== null && <p className="focus-studied">{formatClock(studied)} étudié</p>}

      <div className="focus-actions">
        <button
          type="button"
          className="button button-large"
          onClick={() => (paused ? resumeSession(session) : pauseSession(session))}
        >
          {paused ? 'Reprendre' : 'Pause'}
        </button>
        <button type="button" className="button button-quiet button-large" onClick={finish}>
          J'ai fini
        </button>
      </div>
    </main>
  );
}

/** Keeps the screen on while the timer runs. Browsers without the API simply dim as usual. */
function useScreenAwake(enabled: boolean) {
  useEffect(() => {
    if (!enabled || !('wakeLock' in navigator)) return;
    let lock: WakeLockSentinel | undefined;
    let released = false;

    const acquire = async () => {
      if (document.visibilityState !== 'visible') return;
      try {
        lock = await navigator.wakeLock.request('screen');
        if (released) void lock.release();
      } catch {
        // Refused on low battery or in the background: the timer still works.
      }
    };

    void acquire();
    document.addEventListener('visibilitychange', acquire);
    return () => {
      released = true;
      document.removeEventListener('visibilitychange', acquire);
      void lock?.release();
    };
  }, [enabled]);
}
