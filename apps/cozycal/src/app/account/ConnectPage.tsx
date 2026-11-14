import { useEffect, useState } from 'react';

import { explain } from './AccountPage.tsx';
import { proveIdentity } from './session.ts';

type Screen =
  | { name: 'loading' }
  | { name: 'problem'; known: boolean }
  | { name: 'signed-out'; assistant: string }
  | { name: 'ask'; assistant: string }
  | { name: 'leaving'; text: string };

type Asked = { assistant: string; signedIn: boolean } | { problem: string };

// From the Worker's authorize redirect: these mean the link did not come from an assistant it knows.
const UNKNOWN = new Set(['unknown_client', 'bad_redirect_uri']);

async function ask(query: string): Promise<Screen> {
  const response = await fetch(`/api/oauth/request?${query}`);
  if (!response.ok) throw new Error(`request ${response.status}`);
  const body = (await response.json()) as Asked;
  if ('problem' in body) return { name: 'problem', known: !UNKNOWN.has(body.problem) };
  return { name: body.signedIn ? 'ask' : 'signed-out', assistant: body.assistant };
}

/**
 * Where an assistant sends them to approve a connection. The Worker makes every decision: this page
 * shows what /api/oauth/request says and posts the same query back with them answer.
 */
export function ConnectPage() {
  const [query] = useState(() => location.search.slice(1));
  const [screen, setScreen] = useState<Screen>({ name: 'loading' });
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');

  useEffect(() => {
    let current = true;
    const problem = new URLSearchParams(query).get('problem');
    const first = problem
      ? Promise.resolve<Screen>({ name: 'problem', known: !UNKNOWN.has(problem) })
      : ask(query);
    first
      .then((next) => {
        if (current) setScreen(next);
      })
      .catch(() => {
        if (current) setMessage('Impossible de joindre le serveur pour le moment.');
      });
    return () => {
      current = false;
    };
  }, [query]);

  async function run(action: () => Promise<void>) {
    setBusy(true);
    setMessage('');
    try {
      await action();
    } catch (error) {
      setMessage(explain(error));
    } finally {
      setBusy(false);
    }
  }

  const signIn = () =>
    run(async () => {
      await proveIdentity();
      setScreen(await ask(query));
    });

  const answer = (assistant: string, allow: boolean) =>
    run(async () => {
      const response = await fetch('/api/oauth/consent', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          query,
          allow,
          timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        }),
      });
      if (response.status === 401) {
        setScreen({ name: 'signed-out', assistant });
        return;
      }
      if (!response.ok) throw new Error(`consent ${response.status}`);
      const { redirect } = (await response.json()) as { redirect: string };
      setScreen({
        name: 'leaving',
        text: allow
          ? `C’est fait ! Tu retournes sur ${assistant}…`
          : `D’accord. ${assistant} n’aura pas accès à ton agenda.`,
      });
      location.assign(redirect);
    });

  const assistant = 'assistant' in screen ? screen.assistant : null;

  return (
    <main className="account">
      <h1 className="page-title">{assistant ? `Connecter ${assistant}` : 'Cozycal'}</h1>

      {screen.name === 'loading' && !message && <p className="account-text">Un instant…</p>}

      {screen.name === 'problem' && (
        <p className="account-text">
          {screen.known
            ? 'Ce lien n’est pas complet. Ferme cette page et réessaie depuis ton assistant.'
            : 'Ce lien ne vient pas d’un assistant connu. Tu peux fermer cette page.'}
        </p>
      )}

      {screen.name === 'signed-out' && (
        <>
          <p className="account-text">
            {screen.assistant} aimerait accéder à ton agenda Cozycal. D’abord, montre-moi que c’est
            bien toi.
          </p>
          <div className="account-actions">
            <button
              type="button"
              className="button button-large"
              disabled={busy}
              onClick={() => void signIn()}
            >
              Me connecter avec ma clé d’accès
            </button>
          </div>
        </>
      )}

      {screen.name === 'ask' && (
        <>
          <div className="card card-tint account-status connect-scope">
            <p className="account-text">{screen.assistant} pourra voir ton agenda.</p>
            <p className="account-text">
              Il pourra aussi ajouter, changer ou supprimer tes créneaux et tes tâches, et écrire
              dans ta note du jour.
            </p>
            <p className="account-text">Il ne touchera pas à tes dessins ni à tes autocollants.</p>
          </div>
          <p className="account-text">Tu pourras le déconnecter quand tu veux, dans Réglages.</p>
          <div className="account-actions">
            <button
              type="button"
              className="button button-large"
              disabled={busy}
              onClick={() => void answer(screen.assistant, true)}
            >
              Autoriser
            </button>
            <button
              type="button"
              className="button button-soft button-large"
              disabled={busy}
              onClick={() => void answer(screen.assistant, false)}
            >
              Pas maintenant
            </button>
          </div>
        </>
      )}

      {screen.name === 'leaving' && <p className="account-text">{screen.text}</p>}

      <p className="account-message" role="alert">
        {message}
      </p>
    </main>
  );
}
