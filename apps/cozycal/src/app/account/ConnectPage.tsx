import { useEffect, useState, type ReactNode } from 'react';

import type { Destination } from '../../shared/destination.ts';

import { explain } from './AccountPage.tsx';
import { proveIdentity } from './session.ts';

type Screen =
  | { name: 'loading' }
  | { name: 'problem'; known: boolean }
  | { name: 'signed-out'; destination: Destination }
  | { name: 'ask'; destination: Destination }
  | { name: 'leaving'; text: string };

type Asked = { destination: Destination; signedIn: boolean } | { problem: string };

const UNKNOWN = new Set(['unknown_client', 'bad_redirect_uri']);

async function ask(query: string): Promise<Screen> {
  const response = await fetch(`/api/oauth/request?${query}`);
  if (!response.ok) throw new Error(`request ${response.status}`);
  const body = (await response.json()) as Asked;
  if ('problem' in body) return { name: 'problem', known: !UNKNOWN.has(body.problem) };
  return { name: body.signedIn ? 'ask' : 'signed-out', destination: body.destination };
}

type ConsentCopy = {
  title: string;
  request: string;
  scope: string;
  changes: string;
  warning: ReactNode;
  allowed: string;
  refused: string;
};

const CHANGES =
  'ajouter, changer ou supprimer tes créneaux et tes tâches, et écrire dans ta note du jour.';

function copyFor(destination: Destination): ConsentCopy {
  switch (destination.kind) {
    case 'assistant': {
      const { name } = destination;
      return {
        title: `Connecter ${name}`,
        request: `${name} aimerait accéder à ton agenda Cozycal.`,
        scope: `${name} pourra voir ton agenda.`,
        changes: `Il pourra aussi ${CHANGES}`,
        warning: null,
        allowed: `C’est fait ! Tu retournes sur ${name}…`,
        refused: `D’accord. ${name} n’aura pas accès à ton agenda.`,
      };
    }
    case 'site': {
      const { host } = destination;
      return {
        title: 'Connecter un assistant',
        request: `${host} aimerait accéder à ton agenda Cozycal.`,
        scope: `${host} pourra voir ton agenda.`,
        changes: `Cet accès permet aussi d’${CHANGES}`,
        warning: (
          <p className="card card-tint account-status account-text">
            L’accès ira à <strong>{host}</strong>. Autorise-le seulement si tu viens de connecter
            toi-même un assistant sur ce site.
          </p>
        ),
        allowed: `C’est fait ! Tu retournes sur ${host}…`,
        refused: `D’accord. ${host} n’aura pas accès à ton agenda.`,
      };
    }
    case 'device': {
      const { app } = destination;
      const changes = `Cette app pourra aussi ${CHANGES}`;
      if (!app) {
        return {
          title: 'Connecter une app de ton ordinateur',
          request: 'Une app sur cet ordinateur aimerait accéder à ton agenda Cozycal.',
          scope: 'Cette app pourra voir ton agenda.',
          changes,
          warning: (
            <p className="card card-tint account-status account-text">
              Une app sur cet ordinateur a demandé cet accès. Autorise-la seulement si tu viens de
              la lancer toi-même.
            </p>
          ),
          allowed: 'C’est fait ! Tu peux retourner dans ton app.',
          refused: 'D’accord. Cette app n’aura pas accès à ton agenda.',
        };
      }
      return {
        title: `Connecter ${app}`,
        request: `${app} aimerait accéder à ton agenda Cozycal.`,
        scope: `${app} pourra voir ton agenda.`,
        changes,
        warning: (
          <p className="card card-tint account-status account-text">
            <strong>{app}</strong> a demandé cet accès. Autorise cette app seulement si tu viens de
            la lancer toi-même.
          </p>
        ),
        allowed: `C’est fait ! Tu peux retourner dans ${app}.`,
        refused: `D’accord. ${app} n’aura pas accès à ton agenda.`,
      };
    }
  }
}

/**
 * Where an assistant sends the user to approve a connection. The Worker makes every decision: this page
 * shows what /api/oauth/request says and posts the same query back with the user's answer.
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

  const answer = (destination: Destination, allow: boolean) =>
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
        setScreen({ name: 'signed-out', destination });
        return;
      }
      if (!response.ok) throw new Error(`consent ${response.status}`);
      const { redirect } = (await response.json()) as { redirect: string };
      const { allowed, refused } = copyFor(destination);
      setScreen({ name: 'leaving', text: allow ? allowed : refused });
      location.assign(redirect);
    });

  const copy = 'destination' in screen ? copyFor(screen.destination) : null;

  return (
    <main className="account">
      <h1 className="page-title">{copy?.title ?? 'Cozycal'}</h1>

      {screen.name === 'loading' && !message && <p className="account-text">Un instant…</p>}

      {screen.name === 'problem' && (
        <p className="account-text">
          {screen.known
            ? 'Ce lien n’est pas complet. Ferme cette page et réessaie depuis ton assistant.'
            : 'Ce lien n’est pas valable. Tu peux fermer cette page.'}
        </p>
      )}

      {screen.name === 'signed-out' && (
        <>
          <p className="account-text">{copy?.request} D’abord, montre-moi que c’est bien toi.</p>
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
          {copy?.warning}
          <div className="card card-tint account-status connect-scope">
            <p className="account-text">{copy?.scope}</p>
            <p className="account-text">{copy?.changes}</p>
            <p className="account-text">Tes dessins et tes autocollants restent privés.</p>
          </div>
          <p className="account-text">Tu pourras couper cet accès quand tu veux, dans Réglages.</p>
          <div className="account-actions">
            <button
              type="button"
              className="button button-large"
              disabled={busy}
              onClick={() => void answer(screen.destination, true)}
            >
              Autoriser
            </button>
            <button
              type="button"
              className="button button-soft button-large"
              disabled={busy}
              onClick={() => void answer(screen.destination, false)}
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
