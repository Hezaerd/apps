import { Fragment, useState } from 'react';

import { occurrenceAt } from '../../shared/plan.ts';
import type { Occurrence } from '../../shared/plan.ts';
import type { MemberId, OccurrenceKey } from '../../shared/records.ts';
import type { HomeData } from '../data/db.ts';
import { assign, toggleDone } from '../data/household.ts';
import { useToday } from '../data/today.ts';
import type { HouseholdView } from '../data/household.ts';
import { turnNote } from '../../shared/roster.ts';
import { displayName, Name, toneOf } from '../ui/bits.tsx';
import { dayTitle, slotLabel } from '../ui/format.ts';
import { noteText } from '../ui/Roster.tsx';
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
  const note = noteText(home, turnNote(occurrence, home.me));
  const week = chore.turns === 'week';
  let whose = turn === home.me ? 'Ton tour' : `Le tour de ${displayName(home, turn)}`;
  if (week) whose = turn === home.me ? 'Ta semaine' : `La semaine de ${displayName(home, turn)}`;

  let action = "C'est fait";
  if (completion) action = `Annuler · fait par ${nameFor(home, completion.by)}`;
  else if (assignee !== home.me) action = `Je l'ai fait à la place de ${nameFor(home, assignee)}`;

  return (
    <>
      <SheetTitle className="sheet-title">
        <span aria-hidden="true">{chore.emoji}</span>
        {chore.title}
      </SheetTitle>
      <p className="sheet-facts">
        {[
          dayTitle(occurrence.date),
          occurrence.time ?? (chore.times.length > 1 ? slotLabel(occurrence.slot) : null),
          note && note.charAt(0).toUpperCase() + note.slice(1),
        ]
          .filter(Boolean)
          .join(' · ')}
      </p>
      <dl className="facts">
        <div>
          <dt>Tours</dt>
          <dd>{week ? 'Une semaine chacun' : 'Chacun son tour'}</dd>
        </div>
        <div>
          <dt>Ordre</dt>
          <dd>
            {chore.rotation.map((id, index) => (
              <Fragment key={id}>
                {index > 0 && ' → '}
                <Name home={home} id={id} />
              </Fragment>
            ))}
          </dd>
        </div>
      </dl>
      <fieldset>
        <legend className="lbl">Qui s'en occupe</legend>
        <div className="seg">
          {home.members.map((member) => (
            <button
              key={member.id}
              type="button"
              className={toneOf(member)}
              aria-pressed={member.id === assignee}
              onClick={() => assign(data, occurrence, member.id, home.me)}
            >
              {displayName(home, member.id)}
            </button>
          ))}
        </div>
      </fieldset>
      <p className="hint">{whose}</p>
      <div className="actions">
        <button
          type="button"
          className="primary"
          onClick={() => {
            toggleDone(data, occurrence, home.me);
            onClose();
          }}
        >
          {action}
        </button>
        {!completion && assignee !== home.me && occurrence.date === today && (
          <NudgeButton home={home} occurrence={occurrence} variant="sheet" onSent={onClose} />
        )}
      </div>
    </>
  );
}
