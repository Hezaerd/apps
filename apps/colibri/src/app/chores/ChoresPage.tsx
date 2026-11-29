import { useState } from 'react';

import { freeDueDate } from '../../shared/plan.ts';
import type { Chore, IsoDate } from '../../shared/records.ts';
import { weekOwnerOf } from '../../shared/rotation.ts';
import { SUGGESTIONS } from '../../shared/suggestions.ts';
import type { Suggestion } from '../../shared/suggestions.ts';
import { WithAccount } from '../account/WithAccount.tsx';
import type { HomeData } from '../data/db.ts';
import { saveChore, useHousehold } from '../data/household.ts';
import type { HouseholdView } from '../data/household.ts';
import { useToday } from '../data/today.ts';
import { Avatar, displayName } from '../ui/bits.tsx';
import { daysLabel, shortDate } from '../ui/format.ts';
import { SwipeRow } from '../ui/SwipeRow.tsx';
import { ChoreEditor, deleteWithUndo, newChoreId } from './ChoreEditor.tsx';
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
    saveChore(data, {
      id: newChoreId(),
      ...suggestion,
      start: today,
      rotation: everyone,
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
                  className="item chore-item"
                  onClick={() => addSuggestion(suggestion)}
                >
                  <span className="chore-emoji" aria-hidden="true">
                    {suggestion.emoji}
                  </span>
                  <span className="body">
                    <span className="what">{suggestion.title}</span>
                    <span className="sub">{whenLabel(suggestion)}</span>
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
            <ChoreRow
              key={chore.id}
              home={home}
              data={data}
              chore={chore}
              today={today}
              onOpen={setTarget}
            />
          ))}
        </ul>
      )}

      {archived.length > 0 && (
        <details className="archived disclosure">
          <summary>Archivées ({archived.length})</summary>
          <ul className="list">
            {archived.map((chore) => (
              <ChoreRow
                key={chore.id}
                home={home}
                data={data}
                chore={chore}
                today={today}
                onOpen={setTarget}
              />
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
  data,
  chore,
  today,
  onOpen,
}: {
  home: HouseholdView;
  data: HomeData;
  chore: Chore;
  today: IsoDate;
  onOpen: (target: EditorTarget) => void;
}) {
  const owner = chore.turns === 'week' ? weekOwnerOf(chore, today) : null;
  const members = owner === null ? chore.rotation : [owner];
  const names =
    members.length === 0
      ? 'Qui veut'
      : new Intl.ListFormat('fr', { type: 'conjunction' }).format(
          members.map((id) => displayName(home, id)),
        );
  const due =
    chore.schedule.kind === 'free' ? freeDueDate(chore, home.completions.values()) : undefined;
  const next = due && due < today ? today : due;
  const when = whenLabel(chore, next);
  const longSchedule = chore.schedule.kind === 'free' || chore.schedule.every > 1;
  const label = [chore.title, when.replaceAll(', ', ' et ').replaceAll(' · ', ', '), names]
    .filter(Boolean)
    .join(', ');
  return (
    <SwipeRow
      action={{
        side: 'end',
        label: 'Supprimer',
        name: `Supprimer ${chore.title}`,
        className: 'danger',
        full: 'remove',
        onAction: () => deleteWithUndo(data, chore),
      }}
    >
      <button
        type="button"
        className="item chore-item"
        aria-label={label}
        onClick={() => onOpen({ kind: 'edit', chore })}
      >
        <span className="chore-emoji" aria-hidden="true">
          {chore.emoji}
        </span>
        <span className="body">
          <span className="what">{chore.title}</span>
          <span className={longSchedule ? 'sub schedule-summary' : 'sub'}>{when}</span>
        </span>
        <span className="chore-members" aria-hidden="true">
          {members.length === 0 ? (
            <span className="end">{names}</span>
          ) : (
            members.map((id) => <Avatar key={id} home={home} id={id} />)
          )}
        </span>
      </button>
    </SwipeRow>
  );
}

function whenLabel(chore: Pick<Chore, 'schedule' | 'times'>, next?: IsoDate): string {
  const { schedule } = chore;
  const times =
    chore.times.length > 1 && chore.times.some((time) => time === null)
      ? `${chore.times.length} fois par jour`
      : chore.times.filter(Boolean).join(', ');
  const interval =
    schedule.every === 1 ? 'Chaque semaine' : `Toutes les ${schedule.every} semaines`;
  const timing =
    schedule.kind === 'free'
      ? [interval, next && `prochaine fois ${shortDate(next)}`]
      : schedule.every === 1
        ? [daysLabel(schedule.days)]
        : [interval, daysLabel(schedule.days, true)];
  return [...timing, times].filter(Boolean).join(' · ');
}
