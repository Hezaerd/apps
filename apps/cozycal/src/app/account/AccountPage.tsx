import { Link } from '@tanstack/react-router';
import { useState } from 'react';
import type { FormEvent } from 'react';

import { useSyncStatus } from '../sync/status.ts';
import { DataCard, DisplayCard } from './Display.tsx';
import { AssistantsCard, CalendarCard, RemindersCard } from './Extras.tsx';
import { AccountError, register, signIn, signOut, useAccount } from './session.ts';

type Panel = 'choices' | 'signup' | 'recover';

export function explain(error: unknown): string {
  if (error instanceof AccountError && error.code === 'wrong_code') {
    return "Ce code n'est pas le bon.";
  }
  if (error instanceof AccountError && error.code === 'unknown_passkey') {
    return "Cette clé d'accès n'est pas reconnue.";
  }
  // Closing the passkey sheet is not an error worth a message.
  if (error instanceof Error && error.name === 'NotAllowedError') return '';
  return "Ça n'a pas marché. Réessaie dans un instant.";
}

export function AccountPage() {
  const account = useAccount();
  const [recoveryCode, setRecoveryCode] = useState<string | null>(null);

  return (
    <main className="account">
      <Link className="focus-back" to="/">
        ‹ Ma journée
      </Link>
      <h1 className="page-title">Réglages</h1>

      <DisplayCard />

      <h2 className="settings-heading">Mon compte</h2>

      {recoveryCode ? (
        <RecoveryCode code={recoveryCode} onDone={() => setRecoveryCode(null)} />
      ) : account === 'signed-in' ? (
        <SignedIn />
      ) : account === 'signed-out' ? (
        <SignedOut onRecoveryCode={setRecoveryCode} />
      ) : (
        <p className="account-text">Un instant…</p>
      )}

      <DataCard />
    </main>
  );
}

function SignedIn() {
  const status = useSyncStatus();
  const [busy, setBusy] = useState(false);

  let line = 'Tout est synchronisé.';
  if (status.phase === 'connecting') line = 'Connexion en cours…';
  else if (status.phase === 'offline') line = 'Hors ligne. Tout est gardé sur cet appareil.';
  else if (status.pending > 0) line = 'Envoi de tes dernières modifications…';

  return (
    <>
      <p className="account-text">Ton agenda se retrouve sur ton iPad et ton iPhone.</p>
      <output className="card card-tint account-status">{line}</output>
      <button
        type="button"
        className="button button-soft button-large"
        disabled={busy}
        onClick={() => {
          setBusy(true);
          void signOut().finally(() => setBusy(false));
        }}
      >
        Me déconnecter
      </button>
      <RemindersCard />
      <CalendarCard />
      <AssistantsCard />
    </>
  );
}

function SignedOut({ onRecoveryCode }: { onRecoveryCode: (code: string) => void }) {
  const [panel, setPanel] = useState<Panel>('choices');
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');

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

  function submitCode(event: FormEvent) {
    event.preventDefault();
    const typed = code.trim();
    if (!typed) return;
    void run(async () => {
      onRecoveryCode(
        await register(panel === 'signup' ? { setupCode: typed } : { recoveryCode: typed }),
      );
    });
  }

  function show(next: Panel) {
    setPanel(next);
    setCode('');
    setMessage('');
  }

  return (
    <>
      <p className="account-text">
        Ton agenda est gardé sur cet appareil. Connecte-toi pour le retrouver aussi sur ton iPad et
        ton iPhone.
      </p>

      {panel === 'choices' ? (
        <div className="account-actions">
          <button
            type="button"
            className="button button-large"
            disabled={busy}
            onClick={() => void run(signIn)}
          >
            Me connecter
          </button>
          <button
            type="button"
            className="button button-soft button-large"
            disabled={busy}
            onClick={() => show('signup')}
          >
            Créer mon compte
          </button>
          <button type="button" className="link-button" onClick={() => show('recover')}>
            J'ai un code de secours
          </button>
        </div>
      ) : (
        <form className="form" onSubmit={submitCode}>
          <label className="field">
            <span className="field-label">
              {panel === 'signup' ? "Code d'invitation" : 'Code de secours'}
            </span>
            <input
              className="input"
              value={code}
              onChange={(event) => setCode(event.target.value)}
              autoCapitalize="characters"
              autoCorrect="off"
              autoComplete="off"
              spellCheck={false}
            />
          </label>
          <div className="account-actions">
            <button type="submit" className="button button-large" disabled={busy}>
              Continuer
            </button>
            <button type="button" className="link-button" onClick={() => show('choices')}>
              Retour
            </button>
          </div>
        </form>
      )}

      <p className="account-message" role="alert">
        {message}
      </p>
    </>
  );
}

function RecoveryCode({ code, onDone }: { code: string; onDone: () => void }) {
  return (
    <>
      <p className="account-text">
        C'est fait ! Voici ton code de secours. Il sert à revenir dans ton agenda si tu perds ta clé
        d'accès. Note-le dans un endroit sûr : il ne sera plus affiché.
      </p>
      <p className="card card-tint recovery-code">{code}</p>
      <button type="button" className="button button-large" onClick={onDone}>
        Je l'ai noté
      </button>
    </>
  );
}
