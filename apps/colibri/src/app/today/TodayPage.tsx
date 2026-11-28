import { Link, useNavigate, useSearch } from '@tanstack/react-router';
import { useState } from 'react';

import { localClock, occurrencesOn } from '../../shared/plan.ts';
import type { Occurrence } from '../../shared/plan.ts';
import { parseOccurrenceKey } from '../../shared/records.ts';
import type { IsoDate, OccurrenceKey } from '../../shared/records.ts';
import { turnNote } from '../../shared/roster.ts';
import { addDays, weekdayOf, weekOf } from '../../shared/rotation.ts';
import { WithAccount } from '../account/WithAccount.tsx';
import type { HomeData } from '../data/db.ts';
import { toggleDone, useHousehold } from '../data/household.ts';
import type { HouseholdView } from '../data/household.ts';
import { useMinute, useToday } from '../data/today.ts';
import { OccurrenceSheet } from '../occurrence/OccurrenceSheet.tsx';
import { Avatar, Check, toneOf } from '../ui/bits.tsx';
import { clockTime, DAY_NAMES, dayOfMonth, dayTitle, shortDate, slotLabel } from '../ui/format.ts';
import { SwipeRow } from '../ui/SwipeRow.tsx';
import { noteText, TimelineRow } from '../ui/Timeline.tsx';

export function TodayPage() {
  return <WithAccount>{({ userId, data }) => <Today userId={userId} data={data} />}</WithAccount>;
}

function keyOrNull(value: string | undefined): OccurrenceKey | null {
  try {
    return value === undefined ? null : parseOccurrenceKey(value);
  } catch {
    return null;
  }
}

function dayWord(day: IsoDate, today: IsoDate): string {
  if (day === today) return "aujourd'hui";
  if (day === addDays(today, 1)) return 'demain';
  if (day === addDays(today, -1)) return 'hier';
  return 'ce jour-là';
}

const capitalized = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

function Today({ userId, data }: { userId: string; data: HomeData }) {
  const home = useHousehold(data, userId);
  const today = useToday();
  const clock = localClock(new Date(useMinute()));
  // The open sheet lives in the address, so a notification's `/?open=<key>` opens it.
  const openKey = keyOrNull(useSearch({ from: '/' }).open);
  const navigate = useNavigate({ from: '/' });
  const setOpenKey = (key: OccurrenceKey | null) =>
    void navigate({ search: key ? { open: key } : {}, replace: true });
  // A picked day belongs to the day it was picked on, so the page comes back to today at midnight.
  const [picked, setPicked] = useState<{ day: IsoDate; on: IsoDate } | null>(null);
  const day = picked?.on === today ? picked.day : today;

  const occurrences = occurrencesOn(home, day, today);
  const mine = occurrences.filter((occurrence) => occurrence.assignee === home.me);
  const open = occurrences.filter((occurrence) => occurrence.assignee === null);
  const others = occurrences.filter(
    (occurrence) => occurrence.assignee !== null && occurrence.assignee !== home.me,
  );
  const done = mine.filter((occurrence) => occurrence.completion).length;
  const when = dayWord(day, today);

  return (
    <main className="page">
      <header className="title">
        <h1>
          {DAY_NAMES[weekdayOf(day)]} <span>{shortDate(day)}</span>
        </h1>
        <Link to="/reglages" className="me" aria-label="Réglages">
          <Avatar home={home} id={home.me} />
        </Link>
      </header>

      <nav className="strip" aria-label="Jours de la semaine">
        {weekOf(today).map((date) => (
          <button
            key={date}
            type="button"
            className={[date < today ? 'past' : '', date === today ? 'today' : ''].join(' ')}
            aria-pressed={date === day}
            aria-label={date === today ? `${dayTitle(date)}, aujourd'hui` : dayTitle(date)}
            onClick={() => setPicked(date === today ? null : { day: date, on: today })}
          >
            <small>{DAY_NAMES[weekdayOf(date)]![0]}</small>
            <b>{dayOfMonth(date)}</b>
          </button>
        ))}
      </nav>

      {occurrences.length === 0 ? (
        home.ready && <p className="card empty">Rien de prévu.</p>
      ) : (
        <>
          <section>
            <h2 className="lbl">
              À toi {when}
              {mine.length > 0 && ` · ${done} sur ${mine.length}`}
            </h2>
            <ul className="cards">
              {mine.map((occurrence) => (
                <MyCard
                  key={occurrence.key}
                  home={home}
                  data={data}
                  occurrence={occurrence}
                  today={today}
                  clock={clock}
                  onOpen={setOpenKey}
                />
              ))}
              {mine.length === 0 && <li className="card empty">Rien pour toi {when}.</li>}
            </ul>
          </section>

          {[
            { title: 'Qui veut', rows: open },
            { title: 'Les autres', rows: others },
          ].map(
            ({ title, rows }) =>
              rows.length > 0 && (
                <section key={title}>
                  <h2 className="lbl">{title}</h2>
                  <ul className="timeline">
                    {rows.map((occurrence) => (
                      <TimelineRow
                        key={occurrence.key}
                        home={home}
                        data={data}
                        occurrence={occurrence}
                        today={today}
                        onOpen={setOpenKey}
                      />
                    ))}
                  </ul>
                </section>
              ),
          )}
        </>
      )}

      <OccurrenceSheet home={home} data={data} openKey={openKey} onClose={() => setOpenKey(null)} />
    </main>
  );
}

function MyCard({
  home,
  data,
  occurrence,
  today,
  clock,
  onOpen,
}: {
  home: HouseholdView;
  data: HomeData;
  occurrence: Occurrence;
  today: IsoDate;
  clock: string;
  onOpen: (key: OccurrenceKey) => void;
}) {
  const { chore, time, completion } = occurrence;
  const when = time ?? (chore.times.length > 1 ? slotLabel(occurrence.slot) : null);
  const overdue =
    !completion &&
    time !== null &&
    (occurrence.date < today || (occurrence.date === today && time < clock));
  const rest = [
    noteText(home, turnNote(occurrence, home.me)),
    completion && `fait à ${clockTime(completion.at)}`,
  ]
    .filter(Boolean)
    .join(' · ');
  const member = home.memberOf.get(home.me);
  const toggle = () => toggleDone(data, occurrence, home.me);

  return (
    <SwipeRow
      className={completion ? 'card done' : 'card'}
      action={{
        side: 'start',
        label: completion ? 'Pas fait' : 'Fait',
        name: `Marquer ${chore.title} comme ${completion ? 'pas fait' : 'fait'}`,
        className: `toned ${toneOf(member)}`,
        full: 'toggle',
        onAction: toggle,
      }}
    >
      <Check
        checked={completion !== undefined}
        label={chore.title}
        member={member}
        onToggle={toggle}
      />
      <button type="button" className="card-open" onClick={() => onOpen(occurrence.key)}>
        <span className="what">{chore.title}</span>
        {(when || rest) && (
          <span className="sub">
            {when ? (
              <>
                <span className={overdue ? 'overdue' : undefined}>{when}</span>
                {rest && ` · ${rest}`}
              </>
            ) : (
              capitalized(rest)
            )}
          </span>
        )}
      </button>
    </SwipeRow>
  );
}
