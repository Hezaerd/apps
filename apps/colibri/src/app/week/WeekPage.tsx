import { useRef, useState } from 'react';

import { occurrenceState } from '../../shared/plan.ts';
import type { Occurrence } from '../../shared/plan.ts';
import type { IsoDate, MemberId, OccurrenceKey } from '../../shared/records.ts';
import { dayTimeline, memberMarks, weekPlan } from '../../shared/roster.ts';
import type { WeekPlan } from '../../shared/roster.ts';
import { addDays, isoWeek, weekdayOf, weekOf } from '../../shared/rotation.ts';
import { WithAccount } from '../account/WithAccount.tsx';
import type { HomeData } from '../data/db.ts';
import { useHousehold } from '../data/household.ts';
import type { HouseholdView } from '../data/household.ts';
import { useToday } from '../data/today.ts';
import { OccurrenceSheet } from '../occurrence/OccurrenceSheet.tsx';
import { displayName, toneOf } from '../ui/bits.tsx';
import { DAY_NAMES, DAY_SHORT, dayOfMonth, dayTitle, slotLabel, weekRange } from '../ui/format.ts';
import { RosterLines, TimelineRow } from '../ui/Roster.tsx';
import { useWidth } from '../ui/useWidth.ts';

const BOARD_FROM = 760;

export function WeekPage() {
  return <WithAccount>{({ userId, data }) => <Week userId={userId} data={data} />}</WithAccount>;
}

function Week({ userId, data }: { userId: string; data: HomeData }) {
  const home = useHousehold(data, userId);
  const today = useToday();
  const [monday, setMonday] = useState(() => weekOf(today)[0]!);
  const [openKey, setOpenKey] = useState<OccurrenceKey | null>(null);
  const frame = useRef<HTMLDivElement>(null);
  const width = useWidth(frame);

  const plan = weekPlan(home, monday, home.me);
  const thisWeek = plan.dates.includes(today);
  const board = width !== null && width >= BOARD_FROM;

  const header = (
    <header className="title week-head">
      <h1>Semaine {isoWeek(monday)}</h1>
      <p className="range">{weekRange(plan.dates[0]!, plan.dates[6]!)}</p>
      {!thisWeek && (
        <button
          type="button"
          className="text-button back"
          onClick={() => setMonday(weekOf(today)[0]!)}
        >
          Cette semaine
        </button>
      )}
      <nav className="week-nav" aria-label="Changer de semaine">
        <button
          type="button"
          aria-label="Semaine précédente"
          onClick={() => setMonday(addDays(monday, -7))}
        >
          ‹
        </button>
        <button
          type="button"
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
        {header}
        {width !== null &&
          (board ? (
            <Rota home={home} plan={plan} today={today} onOpen={setOpenKey} />
          ) : (
            <>
              {plan.roster.length > 0 && (
                <section>
                  <h2 className="lbl">Une semaine chacun</h2>
                  <RosterLines home={home} lines={plan.roster} today={today} />
                </section>
              )}
              {plan.dates.map((date) => (
                <DayList
                  key={date}
                  home={home}
                  data={data}
                  date={date}
                  today={today}
                  onOpen={setOpenKey}
                />
              ))}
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

function DayList({
  home,
  data,
  date,
  today,
  onOpen,
}: {
  home: HouseholdView;
  data: HomeData;
  date: IsoDate;
  today: IsoDate;
  onOpen: (key: OccurrenceKey) => void;
}) {
  const { timed, untimed } = dayTimeline(home, date);
  const all = [...timed, ...untimed];
  return (
    <section className="day-list">
      <h2 className="lbl">
        {date === today ? `Aujourd'hui, ${dayTitle(date).toLowerCase()}` : dayTitle(date)}
      </h2>
      <ul className="timeline">
        {all.map((occurrence) => (
          <TimelineRow
            key={occurrence.key}
            home={home}
            data={data}
            occurrence={occurrence}
            today={today}
            onOpen={onOpen}
          />
        ))}
        {home.ready && all.length === 0 && <li className="note">Rien de prévu.</li>}
      </ul>
    </section>
  );
}

function describe(home: HouseholdView, occurrence: Occurrence, today: IsoDate): string {
  const state = occurrenceState(occurrence, today);
  const who = displayName(home, occurrence.assignee);
  const slot = occurrence.time ?? slotLabel(occurrence.slot);
  const what = `${occurrence.chore.title}, ${dayTitle(occurrence.date)}, ${slot}, ${who}`;
  return state === 'done' ? `${what}, fait` : state === 'late' ? `${what}, oublié` : what;
}

function Rota({
  home,
  plan,
  today,
  onOpen,
}: {
  home: HouseholdView;
  plan: WeekPlan;
  today: IsoDate;
  onOpen: (key: OccurrenceKey) => void;
}) {
  const marks = memberMarks(
    home.members.map((member) => ({ ...member, name: displayName(home, member.id) })),
  );
  const tone = (id: MemberId) => toneOf(home.memberOf.get(id));
  const todayClass = (date: IsoDate) => (date === today ? 'today' : undefined);

  return (
    <>
      <table className="rota">
        <thead>
          <tr>
            <th aria-label="Corvée" />
            {plan.dates.map((date) => (
              <th key={date} className={todayClass(date)} aria-label={DAY_NAMES[weekdayOf(date)]}>
                {DAY_SHORT[weekdayOf(date)]}
                <b>{dayOfMonth(date)}</b>
              </th>
            ))}
          </tr>
        </thead>
        {plan.roster.length > 0 && (
          <tbody>
            <tr className="gap">
              <td colSpan={8}>Une semaine chacun</td>
            </tr>
            {plan.roster.map((line) => (
              <tr key={line.chore.id}>
                <td>
                  <span className="own">
                    <span>{line.chore.title}</span>
                    <b className={`name ${tone(line.owner)}`}>{displayName(home, line.owner)}</b>
                  </span>
                </td>
                <td colSpan={7} className={tone(line.owner)}>
                  <div className="span" />
                  <div className="span-days">
                    {line.days.map((slots, index) => (
                      <span key={plan.dates[index]}>
                        {slots.map((occurrence) => (
                          <button
                            key={occurrence.key}
                            type="button"
                            className={[
                              'mark',
                              tone(occurrence.assignee),
                              occurrence.completion ? 'f' : '',
                              occurrenceState(occurrence, today) === 'late' ? 'late' : '',
                            ].join(' ')}
                            aria-label={describe(home, occurrence, today)}
                            onClick={() => onOpen(occurrence.key)}
                          />
                        ))}
                      </span>
                    ))}
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        )}
        {plan.turns.length > 0 && (
          <tbody>
            <tr className="gap">
              <td colSpan={8}>Chacun son tour</td>
            </tr>
            {plan.turns.map((row) => (
              <tr key={row.chore.id}>
                <td>{row.chore.title}</td>
                {row.days.map((slots, index) => (
                  <td key={plan.dates[index]} className={todayClass(plan.dates[index]!)}>
                    {slots.map((occurrence) => (
                      <button
                        key={occurrence.key}
                        type="button"
                        className={[
                          'cell',
                          tone(occurrence.assignee),
                          { done: 'f', late: 'late', open: '' }[occurrenceState(occurrence, today)],
                        ].join(' ')}
                        aria-label={describe(home, occurrence, today)}
                        onClick={() => onOpen(occurrence.key)}
                      >
                        <span>{marks.get(occurrence.assignee) ?? '?'}</span>
                      </button>
                    ))}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        )}
      </table>
      <p className="legend">
        {home.members
          .toSorted((a, b) => Number(b.id === home.me) - Number(a.id === home.me))
          .map((member) => (
            <span key={member.id} className={toneOf(member)}>
              <b>{marks.get(member.id)}</b> {displayName(home, member.id)}
            </span>
          ))}
        <span>Plein : fait</span>
        <span>
          <span className="late">Rouge</span> : oublié
        </span>
      </p>
    </>
  );
}
