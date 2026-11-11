import { and, gte, lte, useLiveQuery } from '@tanstack/react-db';
import { Link } from '@tanstack/react-router';

import { blockLabel } from '../day/blockLabel.ts';
import { blocks, dayNotes, subjects } from '../data/db.ts';
import { moodFace } from '../data/moods.ts';
import {
  addMonths,
  dayOfMonth,
  formatLongDay,
  formatMonth,
  formatWeekday,
  monthGrid,
  monthId,
  today,
} from '../lib/dates.ts';
import type { MonthId } from '../lib/dates.ts';
import { PageHead } from '../ui/PageHead.tsx';
import { Paper } from '../ui/Paper.tsx';

const SHOWN_PER_DAY = 3;

export function MonthPage({ month }: { month: MonthId }) {
  const days = monthGrid(month);
  const first = days[0] ?? `${month}-01`;
  const last = days.at(-1) ?? first;
  const now = today();
  const anchor = monthId(now) === month ? now : `${month}-01`;

  const { data: monthBlocks } = useLiveQuery({
    query: (q) =>
      q
        .from({ block: blocks })
        .where(({ block }) => and(gte(block.date, first), lte(block.date, last)))
        .orderBy(({ block }) => block.start),
  });
  const { data: monthNotes } = useLiveQuery({
    query: (q) =>
      q
        .from({ note: dayNotes })
        .where(({ note }) => and(gte(note.date, first), lte(note.date, last))),
  });
  const { data: allSubjects } = useLiveQuery({
    query: (q) => q.from({ subject: subjects }),
  });

  const subjectsById = new Map(allSubjects.map((subject) => [subject.id, subject]));
  const blocksByDay = Map.groupBy(monthBlocks, (block) => block.date);
  const moodByDay = new Map(monthNotes.map((note) => [note.date, note.mood]));

  return (
    <Paper pageId={`month:${month}`}>
      {(compact) => (
        <main className={compact ? 'page page-compact' : 'page'}>
          <PageHead
            view="month"
            anchor={anchor}
            kicker={month.slice(0, 4)}
            title={formatMonth(month).replace(/ \d{4}$/, '')}
            prev={
              <Link
                className="nav-arrow"
                to="/month/$month"
                params={{ month: addMonths(month, -1) }}
                aria-label="Mois précédent"
              >
                <span aria-hidden="true">‹</span>
              </Link>
            }
            next={
              <Link
                className="nav-arrow"
                to="/month/$month"
                params={{ month: addMonths(month, 1) }}
                aria-label="Mois suivant"
              >
                <span aria-hidden="true">›</span>
              </Link>
            }
          />

          <div className="month">
            <div className="month-weekdays" aria-hidden="true">
              {days.slice(0, 7).map((day) => (
                <span key={day}>{formatWeekday(day)}</span>
              ))}
            </div>
            <div
              className="month-grid"
              style={{ gridTemplateRows: `repeat(${days.length / 7}, 1fr)` }}
            >
              {days.map((day) => {
                const dayBlocks = blocksByDay.get(day) ?? [];
                const face = moodFace(moodByDay.get(day));
                const classes = ['month-day'];
                if (monthId(day) !== month) classes.push('is-outside');
                if (day === now) classes.push('is-today');
                return (
                  <Link
                    key={day}
                    className={classes.join(' ')}
                    to="/day/$date"
                    params={{ date: day }}
                    aria-label={`${formatLongDay(day)}, ${dayBlocks.length} créneaux`}
                  >
                    <span className="month-day-head">
                      <span className="month-day-number">{dayOfMonth(day)}</span>
                      {face && <span aria-hidden="true">{face}</span>}
                    </span>
                    <span className="month-day-blocks">
                      {dayBlocks.slice(0, SHOWN_PER_DAY).map((block) => {
                        const subject = block.subjectId
                          ? subjectsById.get(block.subjectId)
                          : undefined;
                        return (
                          <span
                            key={block.id}
                            className="month-block"
                            data-color={subject?.color ?? 'none'}
                          >
                            <span>{blockLabel(block, subject)}</span>
                          </span>
                        );
                      })}
                      {dayBlocks.length > SHOWN_PER_DAY && (
                        <span className="month-more">+{dayBlocks.length - SHOWN_PER_DAY}</span>
                      )}
                    </span>
                  </Link>
                );
              })}
            </div>
          </div>
        </main>
      )}
    </Paper>
  );
}
