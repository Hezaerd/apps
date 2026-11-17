import { Link, useNavigate, useSearch } from '@tanstack/react-router';
import { useState } from 'react';

import { localClock } from '../../shared/plan.ts';
import { parseOccurrenceKey } from '../../shared/records.ts';
import type { IsoDate, OccurrenceKey } from '../../shared/records.ts';
import { dayTimeline, nowIndex, weekPlan } from '../../shared/roster.ts';
import { addDays, weekdayOf } from '../../shared/rotation.ts';
import { WithAccount } from '../account/WithAccount.tsx';
import type { HomeData } from '../data/db.ts';
import { useHousehold } from '../data/household.ts';
import { useMinute, useToday } from '../data/today.ts';
import { OccurrenceSheet } from '../occurrence/OccurrenceSheet.tsx';
import { Avatar } from '../ui/bits.tsx';
import { DAY_NAMES, dayOfMonth, dayTitle, shortDate } from '../ui/format.ts';
import { NowLine, RosterLines, TimelineRow } from '../ui/Roster.tsx';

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

function dayLabel(day: IsoDate, today: IsoDate): string {
  if (day === today) return "Aujourd'hui";
  if (day === addDays(today, 1)) return 'Demain';
  if (day === addDays(today, -1)) return 'Hier';
  return 'Ce jour-là';
}

function Today({ userId, data }: { userId: string; data: HomeData }) {
  const home = useHousehold(data, userId);
  const today = useToday();
  const minute = useMinute();
  // The open sheet lives in the address, so a notification's `/?open=<key>` opens it.
  const openKey = keyOrNull(useSearch({ from: '/' }).open);
  const navigate = useNavigate({ from: '/' });
  const setOpenKey = (key: OccurrenceKey | null) =>
    void navigate({ search: key ? { open: key } : {}, replace: true });
  // A picked day belongs to the day it was picked on, so the page comes back to today at midnight.
  const [picked, setPicked] = useState<{ day: IsoDate; on: IsoDate } | null>(null);
  const day = picked?.on === today ? picked.day : today;

  const me = home.memberOf.get(home.me);
  const week = weekPlan(home, today, home.me);
  const { timed, untimed } = dayTimeline(home, day);
  const now =
    day === today && timed.length > 0 ? nowIndex(timed, localClock(new Date(minute))) : -1;
  const row = (occurrence: (typeof timed)[number]) => (
    <TimelineRow
      key={occurrence.key}
      home={home}
      data={data}
      occurrence={occurrence}
      today={today}
      onOpen={setOpenKey}
    />
  );

  return (
    <main className="page">
      <header className="title">
        <h1>
          {DAY_NAMES[weekdayOf(day)]} <span>{shortDate(day)}</span>
        </h1>
        <Link to="/reglages" className="me" aria-label="Réglages">
          <Avatar member={me} />
        </Link>
      </header>

      <nav className="strip" aria-label="Jours de la semaine">
        {week.dates.map((date) => (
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

      {week.roster.length > 0 && (
        <section>
          <h2 className="lbl">Cette semaine</h2>
          <RosterLines home={home} lines={week.roster} today={today} />
        </section>
      )}

      <section>
        <h2 className="lbl">{dayLabel(day, today)}</h2>
        <ul className="timeline">
          {timed.map((occurrence, index) => [
            index === now && <NowLine key="now" clock={localClock(new Date(minute))} />,
            row(occurrence),
          ])}
          {now === timed.length && <NowLine clock={localClock(new Date(minute))} />}
          {home.ready && timed.length === 0 && untimed.length === 0 && (
            <li className="note">Rien de prévu.</li>
          )}
        </ul>
      </section>

      {untimed.length > 0 && (
        <section>
          <h2 className="lbl">Dans la journée</h2>
          <ul className="timeline">{untimed.map(row)}</ul>
        </section>
      )}

      <OccurrenceSheet home={home} data={data} openKey={openKey} onClose={() => setOpenKey(null)} />
    </main>
  );
}
