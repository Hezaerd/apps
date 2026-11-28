import { createFileRoute } from '@tanstack/react-router';
import { useEffect, useState } from 'react';

import { ErrorLine, explain, useAttempt } from '../account/actions.tsx';
import { answerConsent, loadConsent } from '../account/agents.ts';
import { signIn, useAccount } from '../account/session.ts';

export const Route = createFileRoute('/autoriser')({ component: AuthorizePage });

function AuthorizePage() {
  const account = useAccount();
  const query = location.search;
  const { error, busy, attempt } = useAttempt();
  return (
    <main className="page">
      <header className="title">
        <h1>Autoriser un assistant</h1>
      </header>
      {account.status === 'signed-in' ? (
        <Consent key={`${account.userId}:${query}`} query={query} />
      ) : account.status === 'signed-out' ? (
        <section>
          <p className="soft">Connecte-toi pour répondre à cette demande d'accès.</p>
          <div className="form-actions">
            <button
              className="primary"
              type="button"
              disabled={busy}
              onClick={() => void attempt(signIn)}
            >
              Se connecter avec ma clé d'accès
            </button>
          </div>
          <ErrorLine error={error} />
        </section>
      ) : (
        <p className="soft">Un instant…</p>
      )}
    </main>
  );
}

function Consent({ query }: { query: string }) {
  const [consent, setConsent] = useState<Awaited<ReturnType<typeof loadConsent>> | null>(null);
  const [loadError, setLoadError] = useState('');
  const { error, busy, attempt } = useAttempt();
  const redirect = new URLSearchParams(query).get('redirect_uri');
  const callback = redirect && URL.parse(redirect)?.host;

  useEffect(() => {
    let active = true;
    loadConsent(query).then(
      (loaded) => active && setConsent(loaded),
      (failure: unknown) => active && setLoadError(explain(failure)),
    );
    return () => {
      active = false;
    };
  }, [query]);

  function answer(approve: boolean) {
    void attempt(async () => {
      const result = await answerConsent(query, approve);
      location.assign(result.redirect);
    });
  }

  if (!consent) {
    return loadError ? <ErrorLine error={loadError} /> : <p className="soft">Un instant…</p>;
  }
  return (
    <section>
      <div className="prose">
        <p>
          <strong>« {consent.clientName} »</strong> veut accéder à{' '}
          <strong>{consent.householdName}</strong> en ton nom.
        </p>
        <p className="soft">
          Avec le compte de {consent.memberName}, l'assistant pourra voir et cocher les corvées,
          gérer la liste de courses et relancer les autres membres.
        </p>
        {callback && (
          <p className="soft agent-value">L'assistant recevra ta réponse sur {callback}.</p>
        )}
      </div>
      <ErrorLine error={error} />
      <div className="form-actions">
        <button type="button" className="primary" disabled={busy} onClick={() => answer(true)}>
          Autoriser
        </button>
        <button
          type="button"
          className="text-button quiet"
          disabled={busy}
          onClick={() => answer(false)}
        >
          Refuser
        </button>
      </div>
    </section>
  );
}
