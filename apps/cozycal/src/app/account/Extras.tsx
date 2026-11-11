import { useEffect, useState } from 'react';

import { disableReminders, enableReminders, reminderState } from './reminders.ts';
import type { ReminderState } from './reminders.ts';

const REMINDER_TEXT: Record<ReminderState, string> = {
  unsupported: 'Cet appareil ne peut pas recevoir de rappels.',
  'needs-install':
    'Pour recevoir des rappels, ajoute d’abord Cozycal à ton écran d’accueil : bouton Partager, puis « Sur l’écran d’accueil ».',
  blocked:
    'Les notifications sont bloquées pour Cozycal. Tu peux les autoriser dans les Réglages de ton appareil.',
  off: 'Reçois une notification 5 minutes avant un créneau, et quand le temps prévu est écoulé.',
  on: 'Les rappels sont activés sur cet appareil.',
};

export function RemindersCard() {
  const [state, setState] = useState<ReminderState | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let current = true;
    void reminderState().then((next) => {
      if (current) setState(next);
    });
    return () => {
      current = false;
    };
  }, []);

  function run(action: () => Promise<ReminderState>) {
    setBusy(true);
    setFailed(false);
    action()
      .then(setState)
      .catch(() => setFailed(true))
      .finally(() => setBusy(false));
  }

  return (
    <section className="card extras-card" aria-labelledby="reminders-title">
      <h2 id="reminders-title" className="card-title">
        Rappels
      </h2>
      <p className="account-text">{state ? REMINDER_TEXT[state] : 'Un instant…'}</p>
      {state === 'off' && (
        <button
          type="button"
          className="button button-large"
          disabled={busy}
          onClick={() => run(enableReminders)}
        >
          Activer les rappels
        </button>
      )}
      {state === 'on' && (
        <button
          type="button"
          className="button button-soft button-large"
          disabled={busy}
          onClick={() => run(disableReminders)}
        >
          Désactiver sur cet appareil
        </button>
      )}
      <p className="account-message" role="alert">
        {failed ? "Ça n'a pas marché. Réessaie dans un instant." : ''}
      </p>
    </section>
  );
}

async function feed(method: 'GET' | 'POST' | 'DELETE'): Promise<string | null> {
  const response = await fetch('/api/feed', { method });
  if (!response.ok) throw new Error(`feed ${response.status}`);
  return ((await response.json()) as { url: string | null }).url;
}

export function CalendarCard() {
  // `undefined` until the server has answered.
  const [url, setUrl] = useState<string | null | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState('');

  useEffect(() => {
    let current = true;
    feed('GET')
      .then((next) => {
        if (current) setUrl(next);
      })
      .catch(() => {
        if (current) setNote('Impossible de joindre le serveur pour le moment.');
      });
    return () => {
      current = false;
    };
  }, []);

  function run(method: 'POST' | 'DELETE') {
    setBusy(true);
    setNote('');
    feed(method)
      .then(setUrl)
      .catch(() => setNote("Ça n'a pas marché. Réessaie dans un instant."))
      .finally(() => setBusy(false));
  }

  async function copy() {
    if (!url) return;
    try {
      await navigator.clipboard.writeText(url);
      setNote('Adresse copiée.');
    } catch {
      setNote('Copie impossible ici. Utilise plutôt « Ouvrir dans Calendrier ».');
    }
  }

  return (
    <section className="card extras-card" aria-labelledby="calendar-title">
      <h2 id="calendar-title" className="card-title">
        Calendrier Apple
      </h2>
      <p className="account-text">
        {url
          ? 'Tes créneaux apparaissent dans l’app Calendrier. Garde cette adresse pour toi : toute personne qui la connaît peut voir ton horaire.'
          : 'Affiche tes créneaux dans l’app Calendrier de ton iPhone et de ton iPad. Ils s’y mettent à jour tout seuls.'}
      </p>
      {url === null && (
        <button
          type="button"
          className="button button-large"
          disabled={busy}
          onClick={() => run('POST')}
        >
          Créer mon calendrier
        </button>
      )}
      {url && (
        <div className="account-actions">
          <a className="button button-large" href={url.replace(/^https?:/, 'webcal:')}>
            Ouvrir dans Calendrier
          </a>
          <button
            type="button"
            className="button button-soft button-large"
            onClick={() => void copy()}
          >
            Copier l’adresse
          </button>
          <button
            type="button"
            className="link-button"
            disabled={busy}
            onClick={() => run('DELETE')}
          >
            Arrêter le partage
          </button>
        </div>
      )}
      <output className="account-message">{note}</output>
    </section>
  );
}
