import { useLiveQuery } from '@tanstack/react-db';
import { useState } from 'react';
import type { FormEvent } from 'react';

import { MEMBER_COLORS } from '../../shared/records.ts';
import type { Member } from '../../shared/records.ts';
import type { HomeData } from '../data/db.ts';
import { useSyncStatus } from '../sync/status.ts';
import { Avatar } from '../ui/bits.tsx';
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

const COLOR_NAMES: Record<Member['color'], string> = {
  rose: 'Rose',
  ciel: 'Ciel',
  menthe: 'Menthe',
  lilas: 'Lilas',
  beurre: 'Beurre',
  peche: 'Pêche',
};

const SYNC_TEXT = {
  off: 'Non connecté',
  connecting: 'Connexion…',
  synced: 'À jour ✓',
  offline: 'Hors ligne, tout est gardé ici',
};

export function SettingsPage() {
  const account = useAccount();
  const [recoveryCode, setRecoveryCode] = useState<string | null>(null);

  return (
    <main className="page settings">
      <h1 className="hand title">Réglages</h1>
      {recoveryCode ? (
        <RecoveryCode code={recoveryCode} onDone={() => setRecoveryCode(null)} />
      ) : account.status === 'signed-in' ? (
        <SignedIn key={account.userId} userId={account.userId} data={account.data} />
      ) : account.status === 'signed-out' ? (
        <SignedOut onRecoveryCode={setRecoveryCode} />
      ) : (
        <p className="sub">Un instant…</p>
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
      <h2 className="section">La maison</h2>
      <ul className="list">
        {sorted.map((member) => (
          <li key={member.id} className="row static">
            <Avatar member={member} />
            <span className="grow">
              <span className="t">{member.name}</span>
              {member.id === userId && <span className="m">C'est toi</span>}
            </span>
          </li>
        ))}
      </ul>
      <h2 className="section">Notifications</h2>
      <NotificationsRow userId={userId} />
      <h2 className="section">Synchronisation</h2>
      <p className={`panel sync sync-${status.phase}`}>
        {status.pending > 0 && status.phase === 'synced' ? 'Envoi…' : SYNC_TEXT[status.phase]}
      </p>
      <button type="button" className="big soft" onClick={() => void signOut()}>
        Se déconnecter
      </button>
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
    <section className="panel">
      {panel === 'choices' && (
        <div className="stack">
          <p className="soft">
            Chaque membre de la maison a sa clé d'accès, sur son iPhone et son iPad.
          </p>
          <button
            type="button"
            className="big"
            disabled={busy}
            onClick={() => void attempt(signIn)}
          >
            Se connecter avec ma clé d'accès
          </button>
          <button type="button" className="big soft" onClick={() => setPanel('signup')}>
            Rejoindre la maison
          </button>
          <button type="button" className="link" onClick={() => setPanel('recover')}>
            J'ai perdu ma clé d'accès
          </button>
        </div>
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
    <form className="stack" onSubmit={submit}>
      <label className="field">
        <span className="section">Code d'invitation</span>
        <input
          className="input"
          value={setupCode}
          onChange={(event) => setSetupCode(event.target.value)}
          autoComplete="off"
          required
        />
      </label>
      <label className="field">
        <span className="section">Prénom</span>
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
        <legend className="section">Ma couleur</legend>
        <div className="colors">
          {MEMBER_COLORS.map((option) => (
            <label
              key={option}
              className={`color-chip tone-${option}${option === color ? ' on' : ''}`}
            >
              <input
                type="radio"
                name="color"
                value={option}
                checked={option === color}
                onChange={() => setColor(option)}
              />
              {COLOR_NAMES[option]}
            </label>
          ))}
        </div>
      </fieldset>
      <button type="submit" className="big" disabled={props.busy || !name.trim() || !setupCode}>
        Créer ma clé d'accès
      </button>
      <button type="button" className="link" onClick={props.onBack}>
        Retour
      </button>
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
    <form className="stack" onSubmit={submit}>
      <label className="field">
        <span className="section">Code de secours</span>
        <input
          className="input"
          value={code}
          onChange={(event) => setCode(event.target.value)}
          autoComplete="off"
          autoCapitalize="characters"
          required
        />
      </label>
      <button type="submit" className="big" disabled={props.busy || !code}>
        Créer une nouvelle clé d'accès
      </button>
      <button type="button" className="link" onClick={props.onBack}>
        Retour
      </button>
    </form>
  );
}

function RecoveryCode({ code, onDone }: { code: string; onDone: () => void }) {
  return (
    <section className="panel stack">
      <h2 className="panel-title">Ton code de secours</h2>
      <p className="soft">
        Garde-le en lieu sûr. Il te permet de créer une nouvelle clé d'accès si tu perds la tienne.
        Il ne s'affiche qu'une fois.
      </p>
      <output className="recovery">{code}</output>
      <button type="button" className="big" onClick={onDone}>
        C'est noté
      </button>
    </section>
  );
}
