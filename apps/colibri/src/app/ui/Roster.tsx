import { occurrenceState } from '../../shared/plan.ts';
import type { Occurrence } from '../../shared/plan.ts';
import type { IsoDate, OccurrenceKey } from '../../shared/records.ts';
import { turnNote } from '../../shared/roster.ts';
import type { RosterLine, TurnNote } from '../../shared/roster.ts';
import type { HomeData } from '../data/db.ts';
import { toggleDone } from '../data/household.ts';
import type { HouseholdView } from '../data/household.ts';
import { NudgeButton } from '../occurrence/Nudge.tsx';
import { Check, displayName, Name, toneOf } from './bits.tsx';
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

export function RosterLines({
  home,
  lines,
  today,
}: {
  home: HouseholdView;
  lines: readonly RosterLine[];
  today: IsoDate;
}) {
  return (
    <ul className="roster">
      {lines.map((line) => {
        const days = line.days.flat();
        const done = days.filter((day) => day.completion).length;
        return (
          <li
            key={line.chore.id}
            className={`${line.owner === home.me ? 'r mine' : 'r'} ${toneOf(home.memberOf.get(line.owner))}`}
          >
            <span className="who">{displayName(home, line.owner)}</span>
            <span className="what">{line.chore.title}</span>
            <span className="hidden">{`, ${done} sur ${days.length} fait`}</span>
            <span className="ticks" aria-hidden="true">
              {line.days
                .filter((slots) => slots.length > 0)
                .map((slots) => (
                  <span className="tick-day" key={slots[0]!.date}>
                    {slots.map((day) => (
                      <i
                        key={day.key}
                        className={[
                          day.assignee === line.owner
                            ? ''
                            : toneOf(home.memberOf.get(day.assignee)),
                          day.completion ? 'f' : day.date === today ? 't' : '',
                        ].join(' ')}
                      />
                    ))}
                  </span>
                ))}
            </span>
          </li>
        );
      })}
    </ul>
  );
}

export function NowLine({ clock }: { clock: string }) {
  return (
    <li className="now" aria-label={`Il est ${clock}`}>
      <span>{clock}</span>
      <i />
    </li>
  );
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
  const note = noteText(home, turnNote(occurrence, home.me));
  const classes = ['line', mine ? '' : 'other', completion ? 'done' : ''].join(' ');

  let end = null;
  if (mine) {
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
  } else if (occurrence.date === today) {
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
          {mine ? (
            note && <span className="sub">{note.charAt(0).toUpperCase() + note.slice(1)}</span>
          ) : (
            <span className="sub">
              <Name home={home} id={assignee} />
              {note && ` · ${note}`}
            </span>
          )}
        </span>
      </button>
      {end}
    </li>
  );
}
