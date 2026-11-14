import { eq, useLiveQuery } from '@tanstack/react-db';
import { Link, linkOptions } from '@tanstack/react-router';
import { useState } from 'react';

import { blocks, dayNotes, subjects, tasks } from '../data/db.ts';
import type { Block } from '../data/db.ts';
import { usePrefs } from '../data/prefs.ts';
import { addDays, formatLongDay, isoWeek, today } from '../lib/dates.ts';
import type { IsoDate } from '../lib/dates.ts';
import { clamp, minutesNow } from '../lib/time.ts';
import { PageHead } from '../ui/PageHead.tsx';
import { Paper } from '../ui/Paper.tsx';
import { BlockEditor } from './BlockEditor.tsx';
import type { EditorTarget } from './BlockEditor.tsx';
import { Journal, MoodPicker } from './Journal.tsx';
import { PlanList } from './PlanList.tsx';
import { Schedule } from './Schedule.tsx';
import { Priorities, TodoList } from './Tasks.tsx';

export function DayPage({ date }: { date: IsoDate }) {
  const [editing, setEditing] = useState<EditorTarget | null>(null);
  const isToday = date === today();
  const prev = linkOptions({ to: '/day/$date', params: { date: addDays(date, -1) } });
  const next = linkOptions({ to: '/day/$date', params: { date: addDays(date, 1) } });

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

  const prefs = usePrefs();
  const hours = { start: prefs.dayStart, end: prefs.dayEnd };

  const note = notes[0];
  const subjectsById = new Map(allSubjects.map((subject) => [subject.id, subject]));

  const openBlock = (block: Block) => setEditing({ kind: 'edit', block });
  const createBlock = (start: number, end: number) => setEditing({ kind: 'new', date, start, end });

  function createNextBlock() {
    const from = isToday ? Math.ceil(minutesNow() / 30) * 30 : 9 * 60;
    const start = clamp(from, hours.start, hours.end - 60);
    createBlock(start, start + 60);
  }

  return (
    <>
      <Paper pageId={`day:${date}`} prev={prev} next={next}>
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
                <Link className="nav-arrow" {...prev} aria-label="Jour précédent">
                  <span aria-hidden="true">‹</span>
                </Link>
              }
              next={
                <Link className="nav-arrow" {...next} aria-label="Jour suivant">
                  <span aria-hidden="true">›</span>
                </Link>
              }
            />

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
                  <PlanList blocks={dayBlocks} subjects={subjectsById} onOpen={openBlock} />
                ) : (
                  <Schedule
                    blocks={dayBlocks}
                    subjects={subjectsById}
                    isToday={isToday}
                    hours={hours}
                    onCreate={createBlock}
                    onOpen={openBlock}
                  />
                )}
              </section>

              <div className="day-side">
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
