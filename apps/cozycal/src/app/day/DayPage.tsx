import { eq, useLiveQuery } from '@tanstack/react-db';
import { Link } from '@tanstack/react-router';
import { useState } from 'react';

import { blocks, dayNotes, sessions, subjects, tasks } from '../data/db.ts';
import type { Block } from '../data/db.ts';
import { usePrefs } from '../data/prefs.ts';
import { useActiveSession } from '../data/useActiveSession.ts';
import { studiedMs, toMinutes } from '../lib/session.ts';
import { addDays, formatLongDay, isoWeek, today } from '../lib/dates.ts';
import type { IsoDate } from '../lib/dates.ts';
import { clamp, minutesNow } from '../lib/time.ts';
import { PageHead } from '../ui/PageHead.tsx';
import { Paper } from '../ui/Paper.tsx';
import { BlockEditor } from './BlockEditor.tsx';
import type { EditorTarget } from './BlockEditor.tsx';
import { Journal, MoodPicker } from './Journal.tsx';
import { NowCard } from './NowCard.tsx';
import { PlanList } from './PlanList.tsx';
import { Schedule } from './Schedule.tsx';
import { Priorities, TodoList } from './Tasks.tsx';

export function DayPage({ date }: { date: IsoDate }) {
  const [editing, setEditing] = useState<EditorTarget | null>(null);
  const isToday = date === today();

  const { data: dayBlocks } = useLiveQuery({
    query: (q) =>
      q
        .from({ block: blocks })
        .where(({ block }) => eq(block.date, date))
        .orderBy(({ block }) => block.start),
  });
  const { data: dayTasks } = useLiveQuery({
    query: (q) =>
      q
        .from({ task: tasks })
        .where(({ task }) => eq(task.date, date))
        .orderBy(({ task }) => task.createdAt),
  });
  const { data: notes } = useLiveQuery({
    query: (q) => q.from({ note: dayNotes }).where(({ note }) => eq(note.date, date)),
  });
  const { data: allSubjects } = useLiveQuery({
    query: (q) => q.from({ subject: subjects }),
  });

  const { data: daySessions } = useLiveQuery({
    query: (q) => q.from({ session: sessions }).where(({ session }) => eq(session.date, date)),
  });
  const active = useActiveSession();
  const prefs = usePrefs();
  const hours = { start: prefs.dayStart, end: prefs.dayEnd };

  const note = notes[0];
  const subjectsById = new Map(allSubjects.map((subject) => [subject.id, subject]));

  const studiedByBlock = new Map<string, number>();
  for (const session of daySessions) {
    if (!session.done || !session.blockId) continue;
    // A finished session always counts for at least a minute, so its block reads as done.
    const minutes = Math.max(1, toMinutes(studiedMs(session, session.endedAt ?? 0)));
    studiedByBlock.set(session.blockId, (studiedByBlock.get(session.blockId) ?? 0) + minutes);
  }

  const nowCard = (isToday || active) && (
    <NowCard
      date={date}
      blocks={dayBlocks.filter((block) => !studiedByBlock.has(block.id))}
      subjects={subjectsById}
      active={active}
    />
  );

  const openBlock = (block: Block) => setEditing({ kind: 'edit', block });
  const createBlock = (start: number, end: number) => setEditing({ kind: 'new', date, start, end });

  function createNextBlock() {
    const from = isToday ? Math.ceil(minutesNow() / 30) * 30 : 9 * 60;
    const start = clamp(from, hours.start, hours.end - 60);
    createBlock(start, start + 60);
  }

  return (
    <>
      <Paper pageId={`day:${date}`}>
        {(compact) => (
          <main className={compact ? 'page page-compact' : 'page'}>
            <PageHead
              view="day"
              anchor={date}
              kicker={
                <>
                  Semaine {isoWeek(date)}
                  {!isToday && (
                    <>
                      {' · '}
                      <Link to="/day/$date" params={{ date: today() }}>
                        Revenir à aujourd'hui
                      </Link>
                    </>
                  )}
                </>
              }
              title={formatLongDay(date)}
              prev={
                <Link
                  className="nav-arrow"
                  to="/day/$date"
                  params={{ date: addDays(date, -1) }}
                  aria-label="Jour précédent"
                >
                  <span aria-hidden="true">‹</span>
                </Link>
              }
              next={
                <Link
                  className="nav-arrow"
                  to="/day/$date"
                  params={{ date: addDays(date, 1) }}
                  aria-label="Jour suivant"
                >
                  <span aria-hidden="true">›</span>
                </Link>
              }
            />

            {compact && nowCard}

            <div className="day-body">
              <section className="day-plan" aria-labelledby="plan-title">
                <div className="section-head">
                  <h2 id="plan-title" className="card-title">
                    Mon horaire
                  </h2>
                  <button type="button" className="link-button" onClick={createNextBlock}>
                    + Ajouter un créneau
                  </button>
                </div>
                {compact ? (
                  <PlanList
                    blocks={dayBlocks}
                    subjects={subjectsById}
                    studied={studiedByBlock}
                    onOpen={openBlock}
                  />
                ) : (
                  <Schedule
                    blocks={dayBlocks}
                    subjects={subjectsById}
                    studied={studiedByBlock}
                    isToday={isToday}
                    hours={hours}
                    onCreate={createBlock}
                    onOpen={openBlock}
                  />
                )}
              </section>

              <div className="day-side">
                {!compact && nowCard}
                <Priorities date={date} tasks={dayTasks} />
                <TodoList date={date} tasks={dayTasks} />
                <MoodPicker date={date} note={note} />
                <Journal date={date} note={note} />
              </div>
            </div>
          </main>
        )}
      </Paper>

      <BlockEditor target={editing} hours={hours} onClose={() => setEditing(null)} />
    </>
  );
}
