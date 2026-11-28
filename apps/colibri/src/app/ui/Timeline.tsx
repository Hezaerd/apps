import { occurrenceDay, occurrenceState } from '../../shared/plan.ts';
import type { Occurrence } from '../../shared/plan.ts';
import type { IsoDate, OccurrenceKey } from '../../shared/records.ts';
import { turnNote } from '../../shared/roster.ts';
import type { TurnNote } from '../../shared/roster.ts';
import type { HomeData } from '../data/db.ts';
import { toggleDone } from '../data/household.ts';
import type { HouseholdView } from '../data/household.ts';
import { NudgeButton } from '../occurrence/Nudge.tsx';
import { Check, displayName, Name } from './bits.tsx';
import { clockTime, slotLabel } from './format.ts';

export function noteText(home: HouseholdView, note: TurnNote): string {
  switch (note?.kind) {
    case 'my-week':
      return `Ta semaine, jour ${note.day} sur ${note.of}`;
    case 'their-week':
      return 'sa semaine';
    case 'instead-of':
      return `à la place de ${note.member === home.me ? 'toi' : displayName(home, note.member)}`;
    default:
      return '';
  }
}

export function TimelineRow({
  home,
  data,
  occurrence,
  today,
  onOpen,
}: {
  home: HouseholdView;
  data: HomeData;
  occurrence: Occurrence;
  today: IsoDate;
  onOpen: (key: OccurrenceKey) => void;
}) {
  const { chore, assignee, completion } = occurrence;
  const mine = assignee === home.me;
  const state = occurrenceState(occurrence, today);
  const onToday = occurrenceDay(occurrence, today) === today;
  const note = noteText(home, turnNote(occurrence, home.me));
  const classes = ['line', mine ? '' : 'other', completion ? 'done' : ''].join(' ');

  let end = null;
  if (mine || assignee === null) {
    end = (
      <Check
        checked={completion !== undefined}
        label={chore.title}
        member={home.memberOf.get(home.me)}
        onToggle={() => toggleDone(data, occurrence, home.me)}
      />
    );
  } else if (completion) {
    end = <span className="okay">fait {clockTime(completion.at)}</span>;
  } else if (onToday) {
    end = <NudgeButton home={home} occurrence={occurrence} variant="row" />;
  } else if (state === 'late') {
    end = <span className="late">oublié</span>;
  }

  return (
    <li className={classes}>
      <button type="button" className="line-open" onClick={() => onOpen(occurrence.key)}>
        <span className="time">{occurrence.time}</span>
        <span className="body">
          <span className="what">{chore.title}</span>
          {occurrence.time === null && chore.times.length > 1 && (
            <span className="sub">{slotLabel(occurrence.slot)}</span>
          )}
          {mine
            ? note && <span className="sub">{note.charAt(0).toUpperCase() + note.slice(1)}</span>
            : assignee !== null && (
                <span className="sub">
                  <Name home={home} id={assignee} />
                  {note && ` · ${note}`}
                  {onToday && state === 'late' && <span className="late"> · oublié</span>}
                </span>
              )}
        </span>
      </button>
      {end}
    </li>
  );
}
