import { useState } from 'react';

import type { Chore } from '../../shared/records.ts';
import { SUGGESTIONS } from '../../shared/suggestions.ts';
import type { Suggestion } from '../../shared/suggestions.ts';
import { WithAccount } from '../account/WithAccount.tsx';
import type { HomeData } from '../data/db.ts';
import { saveChore, useHousehold } from '../data/household.ts';
import type { HouseholdView } from '../data/household.ts';
import { useToday } from '../data/today.ts';
import { daysLabel } from '../ui/format.ts';
import { ChoreEditor, newChoreId } from './ChoreEditor.tsx';
import type { EditorTarget } from './ChoreEditor.tsx';

export function ChoresPage() {
  return <WithAccount>{({ userId, data }) => <Chores userId={userId} data={data} />}</WithAccount>;
}

function Chores({ userId, data }: { userId: string; data: HomeData }) {
  const home = useHousehold(data, userId);
  const today = useToday();
  const [target, setTarget] = useState<EditorTarget | null>(null);

  const byTitle = home.chores.toSorted((a, b) => a.title.localeCompare(b.title, 'fr'));
  const active = byTitle.filter((chore) => !chore.archived);
  const archived = byTitle.filter((chore) => chore.archived);
  const everyone = home.members.map((member) => member.id);

  function addSuggestion(suggestion: Suggestion) {
    const [first, ...rest] = everyone;
    if (!first) return;
    saveChore(data, {
      id: newChoreId(),
      ...suggestion,
      start: today,
      rotation: [first, ...rest],
      turns: 'each',
      remind: false,
      archived: false,
    });
  }

  return (
    <main className="page">
      <h1 className="hand title">Corvées</h1>

      {home.ready && home.chores.length === 0 && (
        <section className="suggest">
          <p className="sub">Par quoi commencer ? Touche une corvée pour l'ajouter.</p>
          <div className="suggest-grid">
            {SUGGESTIONS.map((suggestion) => (
              <button
                key={suggestion.title}
                type="button"
                className="suggest-item"
                disabled={everyone.length === 0}
                onClick={() => addSuggestion(suggestion)}
              >
                <span aria-hidden="true">{suggestion.emoji}</span>
                {suggestion.title}
              </button>
            ))}
          </div>
        </section>
      )}

      {active.length > 0 && (
        <ul className="list">
          {active.map((chore) => (
            <ChoreRow key={chore.id} home={home} chore={chore} onOpen={setTarget} />
          ))}
        </ul>
      )}

      <button
        type="button"
        className="big add"
        disabled={!home.ready}
        onClick={() => setTarget({ kind: 'new', id: newChoreId() })}
      >
        Nouvelle corvée
      </button>

      {archived.length > 0 && (
        <details className="archived">
          <summary>Archivées ({archived.length})</summary>
          <ul className="list">
            {archived.map((chore) => (
              <ChoreRow key={chore.id} home={home} chore={chore} onOpen={setTarget} />
            ))}
          </ul>
        </details>
      )}

      <ChoreEditor
        home={home}
        data={data}
        today={today}
        target={target}
        onClose={() => setTarget(null)}
      />
    </main>
  );
}

function ChoreRow({
  home,
  chore,
  onOpen,
}: {
  home: HouseholdView;
  chore: Chore;
  onOpen: (target: EditorTarget) => void;
}) {
  const order = chore.rotation.map((id) => home.memberOf.get(id)?.name ?? '?').join(' → ');
  const facts = [daysLabel(chore.days), chore.time, order].filter(Boolean).join(' · ');
  return (
    <li>
      <button type="button" className="row" onClick={() => onOpen({ kind: 'edit', chore })}>
        <span className="tile tile-small" aria-hidden="true">
          {chore.emoji}
        </span>
        <span className="grow">
          <span className="t">{chore.title}</span>
          <span className="m">{facts}</span>
        </span>
        {chore.remind && chore.time && (
          <span className="soft" aria-label="Rappel">
            🔔
          </span>
        )}
      </button>
    </li>
  );
}
