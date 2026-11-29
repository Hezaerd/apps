import { useEffect, useState } from 'react';

import { disableReminders, enableReminders, reminderState } from './reminders.ts';
import type { ReminderState } from './reminders.ts';
import { SettingsRow } from './SettingsRow.tsx';

const REMINDER_TEXT: Record<ReminderState | 'loading' | 'failed', string> = {
  unsupported: 'Pas possible sur cet appareil.',
  'needs-install':
    'Ajoute d’abord Cozycal à ton écran d’accueil : bouton Partager, puis « Sur l’écran d’accueil ».',
  blocked: 'Bloqués. Autorise-les dans les Réglages de ton appareil.',
  off: '5 minutes avant un créneau, et quand il est fini.',
  on: 'Activés sur cet appareil.',
  loading: 'Un instant…',
  failed: "Ça n'a pas marché. Réessaie dans un instant.",
};

export function RemindersRow() {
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
    <SettingsRow
      label="Rappels"
      hint={
        <span role={failed ? 'alert' : undefined}>
          {REMINDER_TEXT[failed ? 'failed' : (state ?? 'loading')]}
        </span>
      }
    >
      {state === 'off' && (
        <button
          type="button"
          className="button"
          disabled={busy}
          onClick={() => run(enableReminders)}
        >
          Activer
        </button>
      )}
      {state === 'on' && (
        <button
          type="button"
          className="button button-soft"
          disabled={busy}
          onClick={() => run(disableReminders)}
        >
          Désactiver
        </button>
      )}
    </SettingsRow>
  );
}

async function feed(method: 'GET' | 'POST' | 'DELETE'): Promise<string | null> {
  const response = await fetch('/api/feed', { method });
  if (!response.ok) throw new Error(`feed ${response.status}`);
  return ((await response.json()) as { url: string | null }).url;
}

const CALENDAR_TEXT = {
  loading: 'Un instant…',
  off: 'Tes créneaux dans l’app Calendrier, à jour tout seuls.',
  on: 'Adresse privée : qui l’a voit ton horaire.',
};

export function CalendarRow() {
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
      setNote('Copie impossible ici. Utilise plutôt « Ouvrir ».');
    }
  }

  return (
    <SettingsRow
      label="Calendrier Apple"
      stack={!!url}
      hint={
        <output>{note || CALENDAR_TEXT[url === undefined ? 'loading' : url ? 'on' : 'off']}</output>
      }
    >
      {url === null && (
        <button type="button" className="button" disabled={busy} onClick={() => run('POST')}>
          Créer
        </button>
      )}
      {url && (
        <>
          <a className="button" href={url.replace(/^https?:/, 'webcal:')}>
            Ouvrir
          </a>
          <button type="button" className="button button-soft" onClick={() => void copy()}>
            Copier l’adresse
          </button>
          <button
            type="button"
            className="link-button"
            disabled={busy}
            aria-label="Arrêter le partage"
            onClick={() => run('DELETE')}
          >
            Arrêter
          </button>
        </>
      )}
    </SettingsRow>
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

export function ConnectorRows() {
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

  // ChatGPT gets one grant each time it connects, so the user sees one line per assistant.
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

  async function copy() {
    const url = `${location.origin}/mcp`;
    try {
      await navigator.clipboard.writeText(url);
      setNote('Adresse copiée.');
    } catch {
      setNote(`Copie impossible ici. L’adresse : ${url}`);
    }
  }

  return (
    <>
      {[...assistants].map(([assistant, held]) => {
        const name = assistant.charAt(0).toUpperCase() + assistant.slice(1);
        return (
          <SettingsRow
            key={assistant}
            label={name}
            hint={`Relié depuis le ${sinceDay(held.since)}`}
          >
            <button
              type="button"
              className="button button-soft"
              disabled={busy}
              aria-label={`Déconnecter ${name}`}
              onClick={() => disconnect(name, held.ids)}
            >
              Déconnecter
            </button>
          </SettingsRow>
        );
      })}
      <SettingsRow
        label="Ajouter un assistant"
        hint={<output>{note || 'Pour ChatGPT, Claude ou un autre assistant.'}</output>}
      >
        <button type="button" className="button button-soft" onClick={() => void copy()}>
          Copier l’adresse
        </button>
      </SettingsRow>
    </>
  );
}
