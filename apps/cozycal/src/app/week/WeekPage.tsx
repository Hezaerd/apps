import { and, gte, lte, useLiveQuery } from '@tanstack/react-db';
import { Link } from '@tanstack/react-router';
import type { CSSProperties } from 'react';

import { blockLabel } from '../day/blockLabel.ts';
import { usePrefs } from '../data/prefs.ts';
import { blocks, sessions, subjects } from '../data/db.ts';
import type { Block, Session, Subject } from '../data/db.ts';
import {
  addDays,
  dayOfMonth,
  formatLongDay,
  formatWeekRange,
  formatWeekday,
  isoWeek,
  today,
  weekDays,
  weekId,
} from '../lib/dates.ts';
import type { IsoDate } from '../lib/dates.ts';
import { studiedMs, toMinutes } from '../lib/session.ts';
import { formatDuration, formatTime } from '../lib/time.ts';
import { PageHead } from '../ui/PageHead.tsx';
import { Paper } from '../ui/Paper.tsx';

/** Height of a day column on the page. The visible hours are stretched to fill it. */
const GRID_HEIGHT = 540;

export function WeekPage({ monday }: { monday: IsoDate }) {
  const sunday = addDays(monday, 6);
  const days = weekDays(monday);
  const now = today();
  const anchor = days.includes(now) ? now : monday;
  const prefs = usePrefs();
  const dayLength = prefs.dayEnd - prefs.dayStart;
  /** Logical pixels per minute. */
  const scale = GRID_HEIGHT / dayLength;
  const hourMarks = Array.from(
    { length: Math.floor(dayLength / 120) + 1 },
    (_, index) => prefs.dayStart + index * 120,
  );

  const { data: weekBlocks } = useLiveQuery({
    query: (q) =>
      q
        .from({ block: blocks })
        .where(({ block }) => and(gte(block.date, monday), lte(block.date, sunday)))
        .orderBy(({ block }) => block.start),
  });
  const { data: weekSessions } = useLiveQuery({
    query: (q) =>
      q
        .from({ session: sessions })
        .where(({ session }) => and(gte(session.date, monday), lte(session.date, sunday))),
  });
  const { data: allSubjects } = useLiveQuery({
    query: (q) => q.from({ subject: subjects }),
  });

  const subjectsById = new Map(allSubjects.map((subject) => [subject.id, subject]));
  const blocksByDay = Map.groupBy(weekBlocks, (block) => block.date);

  return (
    <Paper pageId={`week:${weekId(monday)}`}>
      {(compact) => (
        <main className={compact ? 'page page-compact' : 'page'}>
          <PageHead
            view="week"
            anchor={anchor}
            kicker={`Semaine ${isoWeek(monday)}`}
            title={formatWeekRange(monday)}
            prev={
              <Link
                className="nav-arrow"
                to="/week/$week"
                params={{ week: weekId(addDays(monday, -7)) }}
                aria-label="Semaine précédente"
              >
                <span aria-hidden="true">‹</span>
              </Link>
            }
            next={
              <Link
                className="nav-arrow"
                to="/week/$week"
                params={{ week: weekId(addDays(monday, 7)) }}
                aria-label="Semaine suivante"
              >
                <span aria-hidden="true">›</span>
              </Link>
            }
          />

          {compact ? (
            <ul className="week-list">
              {days.map((day) => (
                <li key={day}>
                  <Link
                    className={day === now ? 'week-row is-today' : 'week-row'}
                    to="/day/$date"
                    params={{ date: day }}
                  >
                    <span className="week-row-day">
                      {formatWeekday(day)} {dayOfMonth(day)}
                    </span>
                    <span className="week-row-blocks">
                      {(blocksByDay.get(day) ?? []).map((block) => (
                        <BlockPill key={block.id} block={block} subjects={subjectsById} withTime />
                      ))}
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          ) : (
            <div className="week-grid">
              <div className="week-hours" aria-hidden="true">
                {hourMarks.map((hour) => (
                  <span key={hour} style={{ top: (hour - prefs.dayStart) * scale }}>
                    {formatTime(hour)}
                  </span>
                ))}
              </div>
              {days.map((day) => {
                const dayBlocks = blocksByDay.get(day) ?? [];
                return (
                  <Link
                    key={day}
                    className={day === now ? 'week-day is-today' : 'week-day'}
                    to="/day/$date"
                    params={{ date: day }}
                    aria-label={`${formatLongDay(day)}, ${dayBlocks.length} créneaux`}
                  >
                    <span className="week-day-head">
                      <span>{formatWeekday(day)}</span>
                      <span className="week-day-number">{dayOfMonth(day)}</span>
                    </span>
                    <span
                      className="week-day-body"
                      style={{ height: GRID_HEIGHT, '--hour': `${60 * scale}px` } as CSSProperties}
                    >
                      {dayBlocks.map((block) => {
                        const subject = block.subjectId
                          ? subjectsById.get(block.subjectId)
                          : undefined;
                        return (
                          <span
                            key={block.id}
                            className="week-block"
                            data-color={subject?.color ?? 'none'}
                            style={{
                              top: (block.start - prefs.dayStart) * scale,
                              height: (block.end - block.start) * scale,
                            }}
                          >
                            {blockLabel(block, subject)}
                          </span>
                        );
                      })}
                    </span>
                  </Link>
                );
              })}
            </div>
          )}

          <WeekSummary blocks={weekBlocks} sessions={weekSessions} subjects={subjectsById} />
        </main>
      )}
    </Paper>
  );
}

function BlockPill({
  block,
  subjects: subjectsById,
  withTime,
}: {
  block: Block;
  subjects: ReadonlyMap<string, Subject>;
  withTime?: boolean;
}) {
  const subject = block.subjectId ? subjectsById.get(block.subjectId) : undefined;
  return (
    <span className="pill" data-color={subject?.color ?? 'none'}>
      {withTime && `${formatTime(block.start)} · `}
      {blockLabel(block, subject)}
    </span>
  );
}

interface WeekSummaryProps {
  blocks: readonly Block[];
  sessions: readonly Session[];
  subjects: ReadonlyMap<string, Subject>;
}

/** Hours studied this week, by subject. Shown as plain facts: no targets, no streaks. */
function WeekSummary({
  blocks: weekBlocks,
  sessions: weekSessions,
  subjects: subjectsById,
}: WeekSummaryProps) {
  const planned = weekBlocks
    .filter((block) => block.subjectId)
    .reduce((total, block) => total + block.end - block.start, 0);

  const bySubject = new Map<string | null, number>();
  for (const session of weekSessions) {
    if (!session.done) continue;
    const minutes = Math.max(1, toMinutes(studiedMs(session, session.endedAt ?? 0)));
    bySubject.set(session.subjectId, (bySubject.get(session.subjectId) ?? 0) + minutes);
  }
  const rows = [...bySubject].toSorted((a, b) => b[1] - a[1]);
  const studied = rows.reduce((total, [, minutes]) => total + minutes, 0);
  const longest = Math.max(1, ...rows.map(([, minutes]) => minutes));

  return (
    <section className="card week-summary" aria-labelledby="summary-title">
      <h2 id="summary-title" className="card-title">
        Cette semaine
      </h2>
      <p className="summary-totals">
        Étudié : <strong>{formatDuration(studied)}</strong>
        {planned > 0 && <> · Prévu : {formatDuration(planned)}</>}
      </p>
      {rows.length === 0 ? (
        <p className="empty">Pas encore de session cette semaine.</p>
      ) : (
        <ul className="summary-rows">
          {rows.map(([subjectId, minutes]) => {
            const subject = subjectId ? subjectsById.get(subjectId) : undefined;
            return (
              <li key={subjectId ?? 'none'} className="summary-row">
                <span className="summary-name">{subject?.name ?? 'Sans matière'}</span>
                <span className="summary-bar">
                  <span
                    data-color={subject?.color ?? 'none'}
                    style={{ width: `${(minutes / longest) * 100}%` }}
                  />
                </span>
                <span className="summary-value">{formatDuration(minutes)}</span>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
