import { useRef, useState } from 'react';

import { occurrenceState, occurrencesOn } from '../../shared/plan.ts';
import type { Occurrence } from '../../shared/plan.ts';
import type { IsoDate, OccurrenceKey } from '../../shared/records.ts';
import { addDays, weekdayOf, weekOf } from '../../shared/rotation.ts';
import { WithAccount } from '../account/WithAccount.tsx';
import type { HomeData } from '../data/db.ts';
import { toggleDone, useHousehold } from '../data/household.ts';
import type { HouseholdView } from '../data/household.ts';
import { useToday } from '../data/today.ts';
import { nameFor, OccurrenceSheet } from '../occurrence/OccurrenceSheet.tsx';
import { Avatar, Check, Tally } from '../ui/bits.tsx';
import { DAY_SHORT, clockTime, dayAndMonth, dayOfMonth, dayTitle } from '../ui/format.ts';
import { useWidth } from '../ui/useWidth.ts';

const BOARD_FROM = 760;

export function WeekPage() {
  return <WithAccount>{({ userId, data }) => <Week userId={userId} data={data} />}</WithAccount>;
}

interface Day {
  date: IsoDate;
  occurrences: Occurrence[];
}

function Week({ userId, data }: { userId: string; data: HomeData }) {
  const home = useHousehold(data, userId);
  const today = useToday();
  const [monday, setMonday] = useState(() => weekOf(today)[0]!);
  const [openKey, setOpenKey] = useState<OccurrenceKey | null>(null);
  const frame = useRef<HTMLDivElement>(null);
  const width = useWidth(frame);

  const dates = weekOf(monday);
  const days = dates.map((date) => ({ date, occurrences: occurrencesOn(home, date) }));
  const thisWeek = dates.includes(today);
  const board = width !== null && width >= BOARD_FROM;

  const header = (
    <header className="week-head">
      <h1 className="hand title">Semaine du {dayAndMonth(monday)}</h1>
      <nav className="week-nav" aria-label="Changer de semaine">
        {!thisWeek && (
          <button
            type="button"
            className="pill-button"
            onClick={() => setMonday(weekOf(today)[0]!)}
          >
            Cette semaine
          </button>
        )}
        <button
          type="button"
          className="arrow"
          aria-label="Semaine précédente"
          onClick={() => setMonday(addDays(monday, -7))}
        >
          ‹
        </button>
        <button
          type="button"
          className="arrow"
          aria-label="Semaine suivante"
          onClick={() => setMonday(addDays(monday, 7))}
        >
          ›
        </button>
      </nav>
    </header>
  );

  return (
    // Measured outside the page, whose own width is capped for reading.
    <div ref={frame}>
      <main className={board ? 'page page-board' : 'page'}>
        {width !== null &&
          (board ? (
            <div className="board-wrap">
              <div className="board">
                {header}
                <div className="board-grid">
                  {days.map((day) => (
                    <BoardDay
                      key={day.date}
                      home={home}
                      day={day}
                      today={today}
                      onOpen={setOpenKey}
                    />
                  ))}
                </div>
              </div>
              <aside className="side">
                <h2 className="section">Aujourd'hui pour toi</h2>
                <MineToday home={home} data={data} today={today} onOpen={setOpenKey} />
                <h2 className="section">{thisWeek ? 'Cette semaine' : 'Cette semaine-là'}</h2>
                <Tally home={home} days={dates} />
                <Legend home={home} />
              </aside>
            </div>
          ) : (
            <>
              {header}
              {days.map((day) => (
                <ListDay key={day.date} home={home} day={day} today={today} onOpen={setOpenKey} />
              ))}
              <h2 className="section">{thisWeek ? 'Cette semaine' : 'Cette semaine-là'}</h2>
              <div className="panel">
                <Tally home={home} days={dates} />
              </div>
            </>
          ))}
        <OccurrenceSheet
          home={home}
          data={data}
          openKey={openKey}
          onClose={() => setOpenKey(null)}
        />
      </main>
    </div>
  );
}

type DayProps = {
  home: HouseholdView;
  day: Day;
  today: IsoDate;
  onOpen: (key: OccurrenceKey) => void;
};

function BoardDay({ home, day, today, onOpen }: DayProps) {
  return (
    <section className={day.date === today ? 'board-day today' : 'board-day'}>
      <h2 className="board-day-head">
        {DAY_SHORT[weekdayOf(day.date)]}
        <b>{dayOfMonth(day.date)}</b>
      </h2>
      {day.occurrences.map((occurrence) => {
        const member = home.memberOf.get(occurrence.assignee);
        const state = occurrenceState(occurrence, today);
        return (
          <button
            key={occurrence.key}
            type="button"
            className={`pill tone-${member?.color ?? 'none'} ${state}`}
            onClick={() => onOpen(occurrence.key)}
            aria-label={`${occurrence.chore.title}, ${member?.name ?? '?'}${state === 'done' ? ', fait' : state === 'late' ? ', oublié' : ''}`}
          >
            <span className="pill-emoji" aria-hidden="true">
              {occurrence.chore.emoji}
            </span>
            <span>{occurrence.chore.title}</span>
          </button>
        );
      })}
    </section>
  );
}

function ListDay({ home, day, today, onOpen }: DayProps) {
  return (
    <section className={day.date === today ? 'list-day today' : 'list-day'}>
      <h2 className="hand list-day-head">
        {dayTitle(day.date)}
        {day.date === today && <small>aujourd'hui</small>}
      </h2>
      <ul className="list">
        {day.occurrences.map((occurrence) => {
          const member = home.memberOf.get(occurrence.assignee);
          const state = occurrenceState(occurrence, today);
          let meta = member?.name ?? '?';
          if (occurrence.chore.time) meta += ` · vers ${occurrence.chore.time}`;
          if (occurrence.completion) {
            meta = `Fait par ${nameFor(home, occurrence.completion.by)} · ${clockTime(occurrence.completion.at)}`;
          }
          return (
            <li key={occurrence.key}>
              <button
                type="button"
                className={`row ${state}`}
                onClick={() => onOpen(occurrence.key)}
              >
                <Avatar member={member} />
                <span className="grow">
                  <span className="t">
                    {occurrence.chore.emoji} {occurrence.chore.title}
                  </span>
                  <span className="m">{meta}</span>
                </span>
                {state === 'late' && <span className="late-tag">Oublié</span>}
              </button>
            </li>
          );
        })}
        {day.occurrences.length === 0 && <li className="row-note">Rien de prévu.</li>}
      </ul>
    </section>
  );
}

function MineToday({
  home,
  data,
  today,
  onOpen,
}: {
  home: HouseholdView;
  data: HomeData;
  today: IsoDate;
  onOpen: (key: OccurrenceKey) => void;
}) {
  const mine = occurrencesOn(home, today).filter((occurrence) => occurrence.assignee === home.me);
  return (
    <ul className="list list-tight">
      {mine.map((occurrence) => (
        <li key={occurrence.key} className={occurrence.completion ? 'mine done' : 'mine'}>
          <button type="button" className="row" onClick={() => onOpen(occurrence.key)}>
            <span className="t">
              {occurrence.chore.emoji} {occurrence.chore.title}
            </span>
          </button>
          <Check
            checked={occurrence.completion !== undefined}
            label={occurrence.chore.title}
            size="small"
            onToggle={() => toggleDone(data, occurrence, home.me)}
          />
        </li>
      ))}
      {home.ready && mine.length === 0 && <li className="row-note">Rien pour toi.</li>}
    </ul>
  );
}

function Legend({ home }: { home: HouseholdView }) {
  return (
    <ul className="legend">
      {home.members.map((member) => (
        <li key={member.id}>
          <i className={`tone-${member.color}`} aria-hidden="true" />
          {member.name}
        </li>
      ))}
      <li>
        <i className="legend-late" aria-hidden="true" />
        Oublié
      </li>
    </ul>
  );
}
