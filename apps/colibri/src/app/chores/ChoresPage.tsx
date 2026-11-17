import { Fragment, useState } from 'react';

import type { Chore, IsoDate } from '../../shared/records.ts';
import { weekOwnerOf } from '../../shared/rotation.ts';
import { SUGGESTIONS } from '../../shared/suggestions.ts';
import type { Suggestion } from '../../shared/suggestions.ts';
import { WithAccount } from '../account/WithAccount.tsx';
import type { HomeData } from '../data/db.ts';
import { saveChore, useHousehold } from '../data/household.ts';
import type { HouseholdView } from '../data/household.ts';
import { useToday } from '../data/today.ts';
import { Name } from '../ui/bits.tsx';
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
      <header className="title">
        <h1>Corvées</h1>
        <button
          type="button"
          className="text-button"
          disabled={!home.ready}
          onClick={() => setTarget({ kind: 'new', id: newChoreId() })}
        >
          Nouvelle
        </button>
      </header>

      {home.ready && home.chores.length === 0 && (
        <section>
          <h2 className="lbl">Par quoi commencer ? Touche une corvée pour l'ajouter.</h2>
          <ul className="list">
            {SUGGESTIONS.map((suggestion) => (
              <li key={suggestion.title}>
                <button
                  type="button"
                  className="item"
                  disabled={everyone.length === 0}
                  onClick={() => addSuggestion(suggestion)}
                >
                  <span className="body">
                    <span className="what">{suggestion.title}</span>
                    <span className="sub">
                      {[daysLabel(suggestion.days), suggestion.times.filter(Boolean).join(', ')]
                        .filter(Boolean)
                        .join(' · ')}
                    </span>
                  </span>
                  <span className="end">Ajouter</span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}

      {active.length > 0 && (
        <ul className="list">
          {active.map((chore) => (
            <ChoreRow key={chore.id} home={home} chore={chore} today={today} onOpen={setTarget} />
          ))}
        </ul>
      )}

      {archived.length > 0 && (
        <details className="archived disclosure">
          <summary>Archivées ({archived.length})</summary>
          <ul className="list">
            {archived.map((chore) => (
              <ChoreRow key={chore.id} home={home} chore={chore} today={today} onOpen={setTarget} />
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
  today,
  onOpen,
}: {
  home: HouseholdView;
  chore: Chore;
  today: IsoDate;
  onOpen: (target: EditorTarget) => void;
}) {
  const owner = chore.turns === 'week' ? weekOwnerOf(chore, today) : undefined;
  const facts = [
    daysLabel(chore.days),
    chore.times.some((time) => time === null) && chore.times.length > 1
      ? `${chore.times.length} fois par jour`
      : chore.times.filter(Boolean).join(', '),
    chore.remind && chore.times.some((time) => time !== null) && 'rappel',
  ];
  return (
    <li>
      <button type="button" className="item" onClick={() => onOpen({ kind: 'edit', chore })}>
        <span className="body">
          <span className="what">{chore.title}</span>
          <span className="sub">
            {facts.filter(Boolean).join(' · ')}
            {' · '}
            {owner ? (
              <>
                <Name home={home} id={owner} /> cette semaine
              </>
            ) : (
              chore.rotation.map((id, index) => (
                <Fragment key={id}>
                  {index > 0 && ' → '}
                  <Name home={home} id={id} />
                </Fragment>
              ))
            )}
          </span>
        </span>
      </button>
    </li>
  );
}
