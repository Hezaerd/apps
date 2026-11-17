import { useLiveQuery } from '@tanstack/react-db';
import { Link, useNavigate } from '@tanstack/react-router';
import { useEffect, useMemo, useState } from 'react';
import type { FormEvent } from 'react';

import { MEMBER_COLORS } from '../../shared/records.ts';
import type { Member } from '../../shared/records.ts';
import type { HomeData } from '../data/db.ts';
import { useSyncStatus } from '../sync/status.ts';
import { toneOf } from '../ui/bits.tsx';
import {
  invite,
  inviteLink,
  loadHousehold,
  qrImage,
  removeMember,
  renameHousehold,
  revokeInvite,
} from './household.ts';
import type { HouseholdInfo, Invite } from './household.ts';
import { NotificationsRow } from './NotificationsRow.tsx';
import { AccountError, register, signIn, signOut, useAccount } from './session.ts';
import type { SignUp } from './session.ts';

const ERRORS: Record<string, string> = {
  wrong_code: "Ce code n'est pas le bon, ou il a expiré.",
  household_full: 'Cette maison est déjà complète.',
  unknown_passkey: "Cette clé d'accès n'est pas reconnue.",
  owner_only: 'Seule la personne qui a créé la maison peut faire ça.',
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

/** Runs one action at a time and keeps the message of its failure. */
function useAttempt() {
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
  return { error, busy, attempt };
}

function ErrorLine({ error }: { error: string }) {
  if (!error) return null;
  return (
    <p className="error" role="alert">
      {error}
    </p>
  );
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

/** Réglages, also reached from an invitation link with its code in `invitation`. */
export function SettingsPage({ invitation }: { invitation?: string }) {
  const account = useAccount();
  const navigate = useNavigate();
  const [recoveryCode, setRecoveryCode] = useState<string | null>(null);
  // Set while this page signs someone up, so the new member is not told they already have a
  // household in the instant before their recovery code shows.
  const [signingUp, setSigningUp] = useState(false);

  function recoveryNoted() {
    setRecoveryCode(null);
    setSigningUp(false);
    if (invitation) void navigate({ to: '/' });
  }

  return (
    <main className="page">
      <header className="title">
        <h1>{invitation && account.status !== 'signed-in' ? 'Rejoindre' : 'Réglages'}</h1>
        <Link to="/" className="text-button">
          Fermer
        </Link>
      </header>
      {recoveryCode ? (
        <RecoveryCode code={recoveryCode} onDone={recoveryNoted} />
      ) : account.status === 'signed-in' ? (
        <>
          {invitation && !signingUp && <AlreadyMember />}
          <SignedIn key={account.userId} userId={account.userId} data={account.data} />
        </>
      ) : account.status === 'signed-out' ? (
        <SignedOut
          invitation={invitation}
          onSigningUp={() => setSigningUp(true)}
          onRecoveryCode={setRecoveryCode}
        />
      ) : (
        <p className="soft">Un instant…</p>
      )}
    </main>
  );
}

function AlreadyMember() {
  return (
    <div className="prose notice">
      <p>
        Ce lien sert à rejoindre une maison, et ce compte en a déjà une. Pour rejoindre celle-ci,
        déconnecte-toi, puis rouvre le lien.
      </p>
    </div>
  );
}

type HomePanel = 'home' | 'invite' | 'rename';

function SignedIn({ userId, data }: { userId: string; data: HomeData }) {
  const status = useSyncStatus();
  const { data: members } = useLiveQuery({ query: (q) => q.from({ member: data.members }) });
  const sorted = members.toSorted((a, b) => a.name.localeCompare(b.name, 'fr'));
  const [info, setInfo] = useState<HouseholdInfo | null>(null);
  const [panel, setPanel] = useState<HomePanel>('home');
  const { error, busy, attempt } = useAttempt();
  const owner = info?.ownerId === userId;

  useEffect(() => {
    let current = true;
    // Offline, the household's name and the owner's controls just wait for the next visit.
    loadHousehold().then(
      (loaded) => current && setInfo(loaded),
      () => {},
    );
    return () => {
      current = false;
    };
  }, []);

  function remove(member: Member) {
    const question =
      `Retirer ${member.name} de la maison ? Son compte et sa clé d'accès seront supprimés, ` +
      'et ses tours passeront aux autres.';
    if (!confirm(question)) return;
    void attempt(() => removeMember(member.id).then(() => {}));
  }

  if (panel === 'invite') {
    return <InvitePanel owner={owner} onClose={() => setPanel('home')} />;
  }
  if (panel === 'rename' && info) {
    return (
      <RenameForm
        current={info.name}
        onDone={(name) => {
          if (name) setInfo({ ...info, name });
          setPanel('home');
        }}
      />
    );
  }

  return (
    <>
      <section>
        <h2 className="lbl">{info?.name ?? 'La maison'}</h2>
        <ul className="list">
          {sorted.map((member) => (
            <li key={member.id} className={`item ${toneOf(member)}`}>
              <span className="body">
                <span className="what name">{member.name}</span>
              </span>
              {member.id === userId ? (
                <span className="end">C'est toi</span>
              ) : owner ? (
                <button
                  type="button"
                  className="text-button danger end"
                  disabled={busy}
                  onClick={() => remove(member)}
                >
                  Retirer
                </button>
              ) : member.id === info?.ownerId ? (
                <span className="end">Gère la maison</span>
              ) : null}
            </li>
          ))}
        </ul>
        <ErrorLine error={error} />
        <div className="actions">
          <button type="button" className="text-button" onClick={() => setPanel('invite')}>
            Inviter quelqu'un
          </button>
          {owner && (
            <button type="button" className="text-button quiet" onClick={() => setPanel('rename')}>
              Renommer la maison
            </button>
          )}
        </div>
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

function InvitePanel({ owner, onClose }: { owner: boolean; onClose: () => void }) {
  const [current, setCurrent] = useState<Invite | null>(null);
  const [loadError, setLoadError] = useState('');
  const [copied, setCopied] = useState(false);
  const { error, busy, attempt } = useAttempt();

  // Asked once per opening: the server hands back the same invitation until it expires.
  useEffect(() => {
    let open = true;
    invite().then(
      (loaded) => open && setCurrent(loaded),
      (failure: unknown) => open && setLoadError(explain(failure)),
    );
    return () => {
      open = false;
    };
  }, []);

  const link = current ? inviteLink(current.code) : null;
  const qr = useMemo(() => (link ? qrImage(link) : null), [link]);

  async function share(code: string, url: string) {
    if (navigator.share) {
      try {
        await navigator.share({
          title: 'Colibri',
          text: `Rejoins notre maison sur Colibri : ${code}`,
          url,
        });
      } catch (failure) {
        // Closing the share sheet is not a failure.
        if (!(failure instanceof Error && failure.name === 'AbortError')) throw failure;
      }
      return;
    }
    await navigator.clipboard.writeText(url);
    setCopied(true);
  }

  return (
    <section>
      <h2 className="lbl">Inviter quelqu'un</h2>
      {current && link && qr ? (
        <>
          <div className="prose">
            <p className="soft">
              Fais scanner ce code avec l'appareil photo de son téléphone, ou envoie-lui le lien. Le
              code se tape aussi à la main, dans « Rejoindre une maison ».
            </p>
          </div>
          <img className="qr" src={qr} alt="QR code de l'invitation" />
          <output className="recovery" aria-label="Code d'invitation">
            {current.code}
          </output>
          <p className="soft fine">
            Valable jusqu'au{' '}
            {new Date(current.expiresAt).toLocaleDateString('fr-FR', {
              day: 'numeric',
              month: 'long',
            })}
            .
          </p>
          <ErrorLine error={error} />
          <div className="form-actions">
            <button
              type="button"
              className="primary"
              disabled={busy}
              onClick={() => void attempt(() => share(current.code, link))}
            >
              {copied ? 'Lien copié' : 'Partager le lien'}
            </button>
            {owner && (
              <button
                type="button"
                className="text-button danger"
                disabled={busy}
                onClick={() =>
                  void attempt(async () => {
                    await revokeInvite();
                    onClose();
                  })
                }
              >
                Annuler l'invitation
              </button>
            )}
            <button type="button" className="text-button quiet" onClick={onClose}>
              Fermer
            </button>
          </div>
        </>
      ) : (
        <>
          {loadError ? <ErrorLine error={loadError} /> : <p className="soft">Un instant…</p>}
          <div className="form-actions">
            <button type="button" className="text-button quiet" onClick={onClose}>
              Retour
            </button>
          </div>
        </>
      )}
    </section>
  );
}

function RenameForm({ current, onDone }: { current: string; onDone: (name?: string) => void }) {
  const [name, setName] = useState(current);
  const { error, busy, attempt } = useAttempt();

  function submit(event: FormEvent) {
    event.preventDefault();
    void attempt(async () => onDone(await renameHousehold(name.trim())));
  }

  return (
    <form className="form" onSubmit={submit}>
      <label className="field">
        <span className="lbl">Nom de la maison</span>
        <input
          className="input"
          value={name}
          onChange={(event) => setName(event.target.value)}
          autoComplete="off"
          maxLength={40}
          required
        />
      </label>
      <ErrorLine error={error} />
      <div className="form-actions">
        <button type="submit" className="primary" disabled={busy || !name.trim()}>
          Renommer
        </button>
        <button type="button" className="text-button quiet" onClick={() => onDone()}>
          Retour
        </button>
      </div>
    </form>
  );
}

type Panel = 'choices' | 'create' | 'join' | 'recover';

function SignedOut(props: {
  invitation: string | undefined;
  onSigningUp: () => void;
  onRecoveryCode: (code: string) => void;
}) {
  const [panel, setPanel] = useState<Panel>(props.invitation ? 'join' : 'choices');
  const { error, busy, attempt } = useAttempt();
  const signUp = (fields: SignUp) =>
    void attempt(async () => {
      props.onSigningUp();
      props.onRecoveryCode(await register(fields));
    });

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
            <button type="button" className="text-button" onClick={() => setPanel('create')}>
              Créer une maison
            </button>
            <button type="button" className="text-button" onClick={() => setPanel('join')}>
              Rejoindre une maison
            </button>
            <button type="button" className="text-button quiet" onClick={() => setPanel('recover')}>
              J'ai perdu ma clé d'accès
            </button>
          </div>
        </>
      )}
      {(panel === 'create' || panel === 'join') && (
        <SignUpForm
          key={panel}
          mode={panel}
          invitation={props.invitation}
          busy={busy}
          onSubmit={signUp}
          onBack={() => setPanel('choices')}
        />
      )}
      {panel === 'recover' && (
        <RecoveryForm
          busy={busy}
          onSubmit={(recoveryCode) =>
            void attempt(async () => props.onRecoveryCode(await register({ recoveryCode })))
          }
          onBack={() => setPanel('choices')}
        />
      )}
      <ErrorLine error={error} />
    </section>
  );
}

function SignUpForm(props: {
  mode: 'create' | 'join';
  invitation: string | undefined;
  busy: boolean;
  onSubmit: (fields: SignUp) => void;
  onBack: () => void;
}) {
  const [household, setHousehold] = useState(props.mode === 'join' ? (props.invitation ?? '') : '');
  const [name, setName] = useState('');
  const [color, setColor] = useState<Member['color']>('rose');

  function submit(event: FormEvent) {
    event.preventDefault();
    const profile = { name: name.trim(), color };
    props.onSubmit(
      props.mode === 'create'
        ? {
            ...profile,
            householdName: household.trim(),
            timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
          }
        : { ...profile, inviteCode: household.trim() },
    );
  }

  return (
    <form className="form" onSubmit={submit}>
      {props.mode === 'create' ? (
        <label className="field">
          <span className="lbl">Nom de la maison</span>
          <input
            className="input"
            value={household}
            onChange={(event) => setHousehold(event.target.value)}
            placeholder="La maison"
            autoComplete="off"
            maxLength={40}
            required
          />
        </label>
      ) : (
        <label className="field">
          <span className="lbl">Code d'invitation</span>
          <input
            className="input"
            value={household}
            onChange={(event) => setHousehold(event.target.value)}
            autoComplete="off"
            autoCapitalize="characters"
            required
          />
        </label>
      )}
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
          disabled={props.busy || !name.trim() || !household.trim()}
        >
          {props.mode === 'create' ? 'Créer la maison et ma clé' : "Créer ma clé d'accès"}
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
