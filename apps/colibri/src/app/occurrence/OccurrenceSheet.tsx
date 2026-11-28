import { useState } from 'react';

import { occurrenceAt, occurrenceDay } from '../../shared/plan.ts';
import type { Occurrence } from '../../shared/plan.ts';
import type { MemberId, OccurrenceKey } from '../../shared/records.ts';
import type { HomeData } from '../data/db.ts';
import { assign, toggleDone } from '../data/household.ts';
import { useToday } from '../data/today.ts';
import type { HouseholdView } from '../data/household.ts';
import { turnNote } from '../../shared/roster.ts';
import { displayName, toneOf } from '../ui/bits.tsx';
import { dayTitle, slotLabel } from '../ui/format.ts';
import { noteText } from '../ui/Timeline.tsx';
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
  const { chore, assignee, completion } = occurrence;
  const today = useToday();
  const note = noteText(home, turnNote(occurrence, home.me));

  let action = "C'est fait";
  if (completion) action = `Annuler · fait par ${nameFor(home, completion.by)}`;
  else if (assignee !== null && assignee !== home.me)
    action = `Je l'ai fait à la place de ${nameFor(home, assignee)}`;

  return (
    <>
      <SheetTitle className="sheet-title">
        <span aria-hidden="true">{chore.emoji}</span>
        {chore.title}
      </SheetTitle>
      <p className="sheet-facts">
        {[
          dayTitle(completion ? occurrenceDay(occurrence, today) : occurrence.date),
          occurrence.time ?? (chore.times.length > 1 ? slotLabel(occurrence.slot) : null),
          note && note.charAt(0).toUpperCase() + note.slice(1),
        ]
          .filter(Boolean)
          .join(' · ')}
      </p>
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
        {!completion &&
          assignee !== null &&
          assignee !== home.me &&
          occurrenceDay(occurrence, today) === today && (
            <NudgeButton home={home} occurrence={occurrence} variant="sheet" onSent={onClose} />
          )}
      </div>
      <fieldset className="reassign">
        <legend className="lbl">
          {occurrence.turn === null ? "Qui s'en occupe ?" : "Quelqu'un d'autre s'en occupe ?"}
        </legend>
        <div className="seg">
          {occurrence.turn === null && (
            <button
              type="button"
              aria-pressed={assignee === null}
              onClick={() => assign(data, occurrence, null, home.me)}
            >
              Personne
            </button>
          )}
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
    </>
  );
}
