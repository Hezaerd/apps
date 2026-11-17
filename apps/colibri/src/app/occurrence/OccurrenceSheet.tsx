import { useState } from 'react';

import { occurrenceAt } from '../../shared/plan.ts';
import type { Occurrence } from '../../shared/plan.ts';
import type { MemberId, OccurrenceKey } from '../../shared/records.ts';
import type { HomeData } from '../data/db.ts';
import { assign, toggleDone } from '../data/household.ts';
import { useToday } from '../data/today.ts';
import type { HouseholdView } from '../data/household.ts';
import { dayTitle } from '../ui/format.ts';
import { Sheet, SheetTitle } from '../ui/Sheet.tsx';
import { NudgeButton } from './Nudge.tsx';

export function nameFor(home: HouseholdView, id: MemberId): string {
  return id === home.me ? 'toi' : (home.memberOf.get(id)?.name ?? '?');
}

/** Reads the occurrence live by key, so a swap or a tick from another device shows while open. */
export function OccurrenceSheet({
  home,
  data,
  openKey,
  onClose,
}: {
  home: HouseholdView;
  data: HomeData;
  openKey: OccurrenceKey | null;
  onClose: () => void;
}) {
  // The last key stays so the sheet keeps its content while it slides away.
  const [lastKey, setLastKey] = useState(openKey);
  if (openKey && openKey !== lastKey) setLastKey(openKey);
  const shownKey = openKey ?? lastKey;
  const shown = shownKey ? occurrenceAt(home, shownKey) : undefined;

  return (
    <Sheet open={openKey !== null && shown !== undefined} onClose={onClose}>
      {shown && <Details home={home} data={data} occurrence={shown} onClose={onClose} />}
    </Sheet>
  );
}

function Details({
  home,
  data,
  occurrence,
  onClose,
}: {
  home: HouseholdView;
  data: HomeData;
  occurrence: Occurrence;
  onClose: () => void;
}) {
  const { chore, assignee, turn, completion } = occurrence;
  const today = useToday();
  const order = chore.rotation.map((id) => home.memberOf.get(id)?.name ?? '?').join(' → ');
  const facts = [dayTitle(occurrence.date), chore.time && `vers ${chore.time}`, `tour : ${order}`];

  let action = "C'est fait";
  if (completion) action = `Annuler · fait par ${nameFor(home, completion.by)}`;
  else if (assignee !== home.me) action = `Je l'ai fait à la place de ${nameFor(home, assignee)}`;

  return (
    <>
      <SheetTitle className="sheet-title">
        <span aria-hidden="true">{chore.emoji}</span>
        {chore.title}
      </SheetTitle>
      <p className="sheet-facts">{facts.filter(Boolean).join(' · ')}</p>
      <h3 className="section">Qui s'en occupe</h3>
      <div className="who">
        {home.members.map((member) => (
          <button
            key={member.id}
            type="button"
            className={`who-chip tone-${member.color}`}
            aria-pressed={member.id === assignee}
            onClick={() => assign(data, occurrence, member.id, home.me)}
          >
            {member.name}
            <small>{member.id === turn ? 'son tour' : ' '}</small>
          </button>
        ))}
      </div>
      <button
        type="button"
        className="big"
        onClick={() => {
          toggleDone(data, occurrence, home.me);
          onClose();
        }}
      >
        {action}
      </button>
      {!completion && assignee !== home.me && occurrence.date === today && (
        <NudgeButton home={home} occurrence={occurrence} size="big" onSent={onClose} />
      )}
    </>
  );
}
