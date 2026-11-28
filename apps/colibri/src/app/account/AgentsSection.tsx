import { useEffect, useState } from 'react';
import type { FormEvent } from 'react';

import { ErrorLine, explain, useAttempt } from './actions.tsx';
import { createAgentToken, listAgents, revokeAgent } from './agents.ts';
import type { AgentGrant } from './agents.ts';

function CopyValue({ label, value }: { label: string; value: string }) {
  const [copied, setCopied] = useState(false);
  const { error, busy, attempt } = useAttempt();
  return (
    <>
      <code className="agent-value" aria-label={label}>
        {value}
      </code>
      <div className="actions">
        <button
          type="button"
          className="text-button"
          aria-label={copied ? `${label} copié` : `Copier · ${label}`}
          disabled={busy}
          onClick={() =>
            void attempt(async () => {
              await navigator.clipboard.writeText(value);
              setCopied(true);
            })
          }
        >
          {copied ? 'Copié' : 'Copier'}
        </button>
      </div>
      <ErrorLine error={error} />
    </>
  );
}

export function AgentsSection() {
  const [agents, setAgents] = useState<AgentGrant[] | null>(null);
  const [loadError, setLoadError] = useState('');
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState('');
  const [token, setToken] = useState<string | null>(null);
  const { error, busy, attempt } = useAttempt();

  useEffect(() => {
    let active = true;
    listAgents().then(
      (loaded) => active && setAgents(loaded),
      (failure: unknown) => active && setLoadError(explain(failure)),
    );
    return () => {
      active = false;
    };
  }, []);

  function create(event: FormEvent) {
    event.preventDefault();
    void attempt(async () => {
      const created = await createAgentToken(name.trim());
      setToken(created.token);
      setCreating(false);
      setName('');
      setAgents(await listAgents());
      setLoadError('');
    });
  }

  return (
    <section>
      <h2 className="lbl">Assistants IA</h2>
      <p className="soft">Adresse MCP</p>
      <CopyValue label="Lien MCP" value={`${location.origin}/mcp`} />
      {agents?.length ? (
        <ul className="list">
          {agents.map((agent) => (
            <li className="item" key={agent.id}>
              <span className="body">
                <span className="what agent-value">{agent.name}</span>
                <span className="sub">
                  {agent.kind === 'token' ? 'Jeton personnel' : 'Compte connecté'}
                </span>
              </span>
              <button
                type="button"
                className="text-button danger end"
                aria-label={`Déconnecter ${agent.name}`}
                disabled={busy}
                onClick={() =>
                  void attempt(async () => {
                    await revokeAgent(agent.id);
                    setAgents((current) => current?.filter(({ id }) => id !== agent.id) ?? null);
                  })
                }
              >
                Déconnecter
              </button>
            </li>
          ))}
        </ul>
      ) : agents ? (
        <p className="soft">Aucun assistant connecté.</p>
      ) : (
        !loadError && <p className="soft">Un instant…</p>
      )}
      <ErrorLine error={loadError || error} />
      {token ? (
        <>
          <div className="prose">
            <p>Copie ce jeton maintenant. Il ne s'affiche qu'une fois.</p>
            <p className="soft">
              Envoie-le dans l'en-tête <code>Authorization</code> avec le préfixe{' '}
              <code>Bearer</code>.
            </p>
          </div>
          <CopyValue label="Jeton personnel" value={token} />
          <div className="form-actions">
            <button
              type="button"
              className="primary"
              disabled={busy}
              onClick={() => setToken(null)}
            >
              C'est noté
            </button>
          </div>
        </>
      ) : creating ? (
        <form className="form" onSubmit={create}>
          <label className="field">
            <span className="lbl">Nom de l'assistant</span>
            <input
              className="input"
              maxLength={80}
              required
              value={name}
              onChange={(event) => setName(event.target.value)}
              autoComplete="off"
            />
          </label>
          <div className="form-actions">
            <button type="submit" className="primary" disabled={busy || !name.trim()}>
              Créer le jeton
            </button>
            <button
              type="button"
              className="text-button quiet"
              disabled={busy}
              onClick={() => setCreating(false)}
            >
              Annuler
            </button>
          </div>
        </form>
      ) : (
        <div className="actions">
          <button
            type="button"
            className="text-button"
            disabled={busy}
            onClick={() => setCreating(true)}
          >
            Créer un jeton
          </button>
        </div>
      )}
    </section>
  );
}
