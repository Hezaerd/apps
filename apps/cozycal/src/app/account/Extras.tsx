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

type Grant = { id: string; assistant: string; since: number };

async function grants(): Promise<Grant[]> {
  const response = await fetch('/api/oauth/grants');
  if (!response.ok) throw new Error(`grants ${response.status}`);
  return ((await response.json()) as { grants: Grant[] }).grants;
}

function sinceDay(time: number): string {
  const day = new Date(time);
  return day.toLocaleDateString('fr-FR', {
    day: 'numeric',
    month: 'long',
    ...(day.getFullYear() === new Date().getFullYear() ? {} : { year: 'numeric' }),
  });
}

export function AssistantsCard() {
  // `undefined` until the server has answered.
  const [list, setList] = useState<Grant[] | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState('');

  useEffect(() => {
    let current = true;
    grants()
      .then((next) => {
        if (current) setList(next);
      })
      .catch(() => {
        if (current) setNote('Impossible de joindre le serveur pour le moment.');
      });
    return () => {
      current = false;
    };
  }, []);

  // ChatGPT gets one grant each time it connects, so they sees one line per assistant.
  const assistants = new Map<string, { since: number; ids: string[] }>();
  for (const grant of list ?? []) {
    const held = assistants.get(grant.assistant) ?? { since: grant.since, ids: [] };
    held.ids.push(grant.id);
    assistants.set(grant.assistant, held);
  }

  function disconnect(assistant: string, ids: string[]) {
    setBusy(true);
    setNote('');
    Promise.all(
      ids.map(async (id) => {
        const response = await fetch(`/api/oauth/grants/${id}`, { method: 'DELETE' });
        if (!response.ok) throw new Error(`grant ${response.status}`);
      }),
    )
      .then(grants)
      .then((next) => {
        setList(next);
        setNote(`${assistant} est déconnecté.`);
      })
      .catch(() => setNote("Ça n'a pas marché. Réessaie dans un instant."))
      .finally(() => setBusy(false));
  }

  return (
    <section className="card extras-card" aria-labelledby="assistants-title">
      <h2 id="assistants-title" className="card-title">
        Assistants
      </h2>
      {list?.length === 0 && (
        <p className="account-text">
          Tu peux relier Cozycal à ChatGPT. Tu pourras lui demander ton programme, ou lui faire
          ajouter des tâches. Ça se lance depuis ChatGPT.
        </p>
      )}
      {[...assistants].map(([assistant, held]) => (
        <div key={assistant} className="account-actions">
          <p className="account-text">
            {assistant} peut voir et modifier ton agenda depuis le {sinceDay(held.since)}.
          </p>
          <button
            type="button"
            className="button button-soft button-large"
            disabled={busy}
            onClick={() => disconnect(assistant, held.ids)}
          >
            Déconnecter {assistant}
          </button>
        </div>
      ))}
      <output className="account-message">{note}</output>
    </section>
  );
}
