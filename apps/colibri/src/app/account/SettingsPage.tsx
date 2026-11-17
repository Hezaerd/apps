import { useLiveQuery } from '@tanstack/react-db';
import { Link } from '@tanstack/react-router';
import { useState } from 'react';
import type { FormEvent } from 'react';

import { MEMBER_COLORS } from '../../shared/records.ts';
import type { Member } from '../../shared/records.ts';
import type { HomeData } from '../data/db.ts';
import { useSyncStatus } from '../sync/status.ts';
import { toneOf } from '../ui/bits.tsx';
import { NotificationsRow } from './NotificationsRow.tsx';
import { AccountError, register, signIn, signOut, useAccount } from './session.ts';

const ERRORS: Record<string, string> = {
  wrong_code: "Ce code n'est pas le bon.",
  household_full: 'La maison a déjà ses trois membres.',
  unknown_passkey: "Cette clé d'accès n'est pas reconnue.",
  slow_down: 'Trop d’essais. Réessaie dans une minute.',
};

function explain(error: unknown): string {
  if (error instanceof AccountError && Object.hasOwn(ERRORS, error.code)) {
    return ERRORS[error.code]!;
  }
  // Closing the passkey sheet is not an error worth a message.
  if (error instanceof Error && error.name === 'NotAllowedError') return '';
  return "Ça n'a pas marché. Réessaie dans un instant.";
}

/** Named for the hue each stored key shows, which no longer matches every key's own name. */
const COLOR_NAMES: Record<Member['color'], string> = {
  rose: 'Vermillon',
  ciel: 'Bleu',
  menthe: 'Vert',
  lilas: 'Violet',
  beurre: 'Ocre',
  peche: 'Framboise',
};

const SYNC_TEXT = {
  off: 'Non connecté',
  connecting: 'Connexion…',
  synced: 'À jour',
  offline: 'Hors ligne, tout est gardé ici',
};

export function SettingsPage() {
  const account = useAccount();
  const [recoveryCode, setRecoveryCode] = useState<string | null>(null);

  return (
    <main className="page">
      <header className="title">
        <h1>Réglages</h1>
        <Link to="/" className="text-button">
          Fermer
        </Link>
      </header>
      {recoveryCode ? (
        <RecoveryCode code={recoveryCode} onDone={() => setRecoveryCode(null)} />
      ) : account.status === 'signed-in' ? (
        <SignedIn key={account.userId} userId={account.userId} data={account.data} />
      ) : account.status === 'signed-out' ? (
        <SignedOut onRecoveryCode={setRecoveryCode} />
      ) : (
        <p className="soft">Un instant…</p>
      )}
    </main>
  );
}

function SignedIn({ userId, data }: { userId: string; data: HomeData }) {
  const status = useSyncStatus();
  const { data: members } = useLiveQuery({ query: (q) => q.from({ member: data.members }) });
  const sorted = members.toSorted((a, b) => a.name.localeCompare(b.name, 'fr'));

  return (
    <>
      <section>
        <h2 className="lbl">La maison</h2>
        <ul className="list">
          {sorted.map((member) => (
            <li key={member.id} className={`item ${toneOf(member)}`}>
              <span className="body">
                <span className="what name">{member.name}</span>
              </span>
              {member.id === userId && <span className="end">C'est toi</span>}
            </li>
          ))}
        </ul>
      </section>
      <section>
        <h2 className="lbl">Cet appareil</h2>
        <ul className="list">
          <NotificationsRow userId={userId} />
          <li className="item">
            <span className="body">
              <span className="what">Synchronisation</span>
            </span>
            <span className="end">
              {status.pending > 0 && status.phase === 'synced' ? 'Envoi…' : SYNC_TEXT[status.phase]}
            </span>
          </li>
        </ul>
      </section>
      <div className="actions">
        <button type="button" className="text-button quiet" onClick={() => void signOut()}>
          Se déconnecter
        </button>
      </div>
    </>
  );
}

type Panel = 'choices' | 'signup' | 'recover';

function SignedOut({ onRecoveryCode }: { onRecoveryCode: (code: string) => void }) {
  const [panel, setPanel] = useState<Panel>('choices');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function attempt(action: () => Promise<void>) {
    setBusy(true);
    setError('');
    try {
      await action();
    } catch (failure) {
      setError(explain(failure));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section>
      {panel === 'choices' && (
        <>
          <div className="prose">
            <p className="soft">
              Chaque membre de la maison a sa clé d'accès, sur son iPhone et son iPad.
            </p>
          </div>
          <div className="actions">
            <button
              type="button"
              className="primary"
              disabled={busy}
              onClick={() => void attempt(signIn)}
            >
              Se connecter avec ma clé d'accès
            </button>
            <button type="button" className="text-button" onClick={() => setPanel('signup')}>
              Rejoindre la maison
            </button>
            <button type="button" className="text-button quiet" onClick={() => setPanel('recover')}>
              J'ai perdu ma clé d'accès
            </button>
          </div>
        </>
      )}
      {panel === 'signup' && (
        <SignUpForm
          busy={busy}
          onSubmit={(fields) => void attempt(async () => onRecoveryCode(await register(fields)))}
          onBack={() => setPanel('choices')}
        />
      )}
      {panel === 'recover' && (
        <RecoveryForm
          busy={busy}
          onSubmit={(recoveryCode) =>
            void attempt(async () => onRecoveryCode(await register({ recoveryCode })))
          }
          onBack={() => setPanel('choices')}
        />
      )}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}

function SignUpForm(props: {
  busy: boolean;
  onSubmit: (fields: { setupCode: string; name: string; color: Member['color'] }) => void;
  onBack: () => void;
}) {
  const [setupCode, setSetupCode] = useState('');
  const [name, setName] = useState('');
  const [color, setColor] = useState<Member['color']>('rose');

  function submit(event: FormEvent) {
    event.preventDefault();
    props.onSubmit({ setupCode, name: name.trim(), color });
  }

  return (
    <form className="form" onSubmit={submit}>
      <label className="field">
        <span className="lbl">Code d'invitation</span>
        <input
          className="input"
          value={setupCode}
          onChange={(event) => setSetupCode(event.target.value)}
          autoComplete="off"
          required
        />
      </label>
      <label className="field">
        <span className="lbl">Prénom</span>
        <input
          className="input"
          value={name}
          onChange={(event) => setName(event.target.value)}
          autoComplete="off"
          maxLength={40}
          required
        />
      </label>
      <fieldset className="field">
        <legend className="lbl">Ma couleur</legend>
        <div className="choices">
          {MEMBER_COLORS.map((option) => (
            <label key={option} className={`choice tone-${option}`}>
              {COLOR_NAMES[option]}
              <input
                type="radio"
                name="color"
                value={option}
                checked={option === color}
                onChange={() => setColor(option)}
              />
            </label>
          ))}
        </div>
      </fieldset>
      <div className="form-actions">
        <button
          type="submit"
          className="primary"
          disabled={props.busy || !name.trim() || !setupCode}
        >
          Créer ma clé d'accès
        </button>
        <button type="button" className="text-button quiet" onClick={props.onBack}>
          Retour
        </button>
      </div>
    </form>
  );
}

function RecoveryForm(props: {
  busy: boolean;
  onSubmit: (code: string) => void;
  onBack: () => void;
}) {
  const [code, setCode] = useState('');

  function submit(event: FormEvent) {
    event.preventDefault();
    props.onSubmit(code);
  }

  return (
    <form className="form" onSubmit={submit}>
      <label className="field">
        <span className="lbl">Code de secours</span>
        <input
          className="input"
          value={code}
          onChange={(event) => setCode(event.target.value)}
          autoComplete="off"
          autoCapitalize="characters"
          required
        />
      </label>
      <div className="form-actions">
        <button type="submit" className="primary" disabled={props.busy || !code}>
          Créer une nouvelle clé d'accès
        </button>
        <button type="button" className="text-button quiet" onClick={props.onBack}>
          Retour
        </button>
      </div>
    </form>
  );
}

function RecoveryCode({ code, onDone }: { code: string; onDone: () => void }) {
  return (
    <section>
      <h2 className="lbl">Ton code de secours</h2>
      <div className="prose">
        <p>
          Garde-le en lieu sûr. Il te permet de créer une nouvelle clé d'accès si tu perds la
          tienne. Il ne s'affiche qu'une fois.
        </p>
      </div>
      <output className="recovery">{code}</output>
      <div className="form-actions">
        <button type="button" className="primary" onClick={onDone}>
          C'est noté
        </button>
      </div>
    </section>
  );
}
