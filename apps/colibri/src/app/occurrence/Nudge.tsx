import { useState } from 'react';

import { NUDGE_COOLDOWN_MS } from '../../shared/nudges.ts';
import type { NudgeRefusal } from '../../shared/nudges.ts';
import type { Occurrence } from '../../shared/plan.ts';
import type { HouseholdView } from '../data/household.ts';
import { useMinute } from '../data/today.ts';
import { clockTime } from '../ui/format.ts';
import { showToast } from '../ui/Toast.tsx';

type Outcome = { ok: true } | NudgeRefusal | { code: 'offline' | 'failed' };

async function sendNudge(key: string): Promise<Outcome> {
  let response: Response;
  try {
    response = await fetch('/api/nudge', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ key }),
    });
  } catch {
    return { code: 'offline' };
  }
  if (response.ok) return { ok: true };
  const body = (await response.json().catch(() => ({}))) as { error?: string; until?: number };
  if (response.status !== 409 || !body.error) return { code: 'failed' };
  return { code: body.error, until: body.until } as NudgeRefusal;
}

function toastFor(outcome: Outcome, name: string, title: string): [title: string, body: string] {
  if ('ok' in outcome) return [`Envoyé à ${name}`, `« ${title} », sur ses appareils.`];
  switch (outcome.code) {
    case 'cooldown':
      return ['Déjà relancé', `Encore possible à ${clockTime(outcome.until)}.`];
    case 'quiet_hours':
      return ['Pas maintenant', "Personne n'est relancé entre 22:00 et 07:00."];
    case 'no_devices':
      return [
        `${name} n'a pas les notifications`,
        "Elles s'activent dans Réglages, sur son appareil.",
      ];
    case 'self':
      return ["C'est ton tour", 'Pas besoin de te relancer toi-même.'];
    case 'done':
      return ['Déjà fait', "Quelqu'un l'a coché entre-temps."];
    case 'not_today':
      return ['Pas aujourd’hui', 'On ne relance que pour les corvées du jour.'];
    case 'unknown_occurrence':
      return ['Introuvable', "Cette corvée n'a pas lieu ce jour-là."];
    case 'offline':
      return ['Pas envoyé', 'Pas de connexion. Réessaie dans un instant.'];
    case 'failed':
      return ['Pas envoyé', "Ça n'a pas marché. Réessaie dans un instant."];
  }
}

const bell = (
  <svg viewBox="0 0 24 24" aria-hidden="true">
    <path d="M6 8a6 6 0 1 1 12 0c0 7 3 8 3 8H3s3-1 3-8" />
    <path d="M10 20a2 2 0 0 0 4 0" />
  </svg>
);

/**
 * « Relancer » for an occurrence that is someone else's and not done yet. While any member's
 * nudge of it is under an hour old, it reads « Relancé à HH:MM » on every device.
 */
export function NudgeButton({
  home,
  occurrence,
  size,
  onSent,
}: {
  home: HouseholdView;
  occurrence: Occurrence;
  size: 'big' | 'small';
  onSent?: () => void;
}) {
  const minute = useMinute();
  const [busy, setBusy] = useState(false);
  const name = home.memberOf.get(occurrence.assignee)?.name ?? '?';
  const last = home.nudges.get(occurrence.key);
  const sentAt = last && last.at + NUDGE_COOLDOWN_MS > minute ? clockTime(last.at) : null;

  async function send() {
    setBusy(true);
    const outcome = await sendNudge(occurrence.key);
    setBusy(false);
    showToast(...toastFor(outcome, name, occurrence.chore.title));
    if ('ok' in outcome) onSent?.();
  }

  if (size === 'big') {
    return (
      <button type="button" className="big ghost" disabled={busy} onClick={() => void send()}>
        {sentAt ? `Relancé à ${sentAt}` : `Relancer ${name}`}
      </button>
    );
  }
  return (
    <button
      type="button"
      className={sentAt ? 'nudge sent' : 'nudge'}
      disabled={busy}
      aria-label={sentAt ? `Relancé à ${sentAt}` : `Relancer ${name}`}
      onClick={() => void send()}
    >
      {bell}
      {sentAt ? `Relancé à ${sentAt}` : 'Relancer'}
    </button>
  );
}
