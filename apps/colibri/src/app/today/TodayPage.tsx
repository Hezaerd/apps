import { useNavigate, useSearch } from '@tanstack/react-router';

import { nextOccurrence, occurrencesOn } from '../../shared/plan.ts';
import type { Occurrence } from '../../shared/plan.ts';
import { parseOccurrenceKey } from '../../shared/records.ts';
import type { OccurrenceKey } from '../../shared/records.ts';
import { addDays, weekdayOf, weekOf, weekOwnerOf } from '../../shared/rotation.ts';
import { WithAccount } from '../account/WithAccount.tsx';
import type { HomeData } from '../data/db.ts';
import { toggleDone, useHousehold } from '../data/household.ts';
import type { HouseholdView } from '../data/household.ts';
import { useToday } from '../data/today.ts';
import { NudgeButton } from '../occurrence/Nudge.tsx';
import { nameFor, OccurrenceSheet } from '../occurrence/OccurrenceSheet.tsx';
import { Avatar, Check, Tally } from '../ui/bits.tsx';
import { DAY_NAMES, clockTime, dayTitle } from '../ui/format.ts';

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

const RING_RADIUS = 27;
const RING_LENGTH = 2 * Math.PI * RING_RADIUS;

function Today({ userId, data }: { userId: string; data: HomeData }) {
  const home = useHousehold(data, userId);
  const today = useToday();
  // The open sheet lives in the address, so a notification's `/?open=<key>` opens it.
  const openKey = keyOrNull(useSearch({ from: '/' }).open);
  const navigate = useNavigate({ from: '/' });
  const setOpenKey = (key: OccurrenceKey | null) =>
    void navigate({ search: key ? { open: key } : {}, replace: true });

  const me = home.memberOf.get(home.me);
  const plan = occurrencesOn(home, today);
  const mine = plan.filter((occurrence) => occurrence.assignee === home.me);
  const others = plan.filter((occurrence) => occurrence.assignee !== home.me);
  const tomorrow = addDays(today, 1);
  const mineTomorrow = occurrencesOn(home, tomorrow).filter(
    (occurrence) => occurrence.assignee === home.me,
  );
  const done = mine.filter((occurrence) => occurrence.completion).length;
  const left = mine.length - done;

  let greeting = 'Tout est fait pour toi. Bravo.';
  if (left > 0) greeting = `Encore ${left} corvée${left > 1 ? 's' : ''} pour toi.`;
  if (!home.ready) greeting = '';

  return (
    <main className={`page tone-${me?.color ?? 'none'}`}>
      <header className="hero">
        <div>
          <h1 className="hand title">{dayTitle(today)}</h1>
          <p className="sub">
            Salut{me ? ` ${me.name}` : ''}. {greeting}
          </p>
        </div>
        <div className="ring">
          <svg viewBox="0 0 64 64" aria-hidden="true">
            <circle className="ring-track" cx="32" cy="32" r={RING_RADIUS} />
            <circle
              className="ring-fill"
              cx="32"
              cy="32"
              r={RING_RADIUS}
              strokeDasharray={RING_LENGTH}
              strokeDashoffset={RING_LENGTH * (mine.length ? 1 - done / mine.length : 0)}
            />
          </svg>
          <b>
            {done}/{mine.length}
          </b>
        </div>
      </header>

      <h2 className="section">À toi</h2>
      {mine.map((occurrence) => (
        <MyCard
          key={occurrence.key}
          home={home}
          data={data}
          occurrence={occurrence}
          onOpen={setOpenKey}
        />
      ))}
      {home.ready && mine.length === 0 && <p className="empty">Rien pour toi aujourd'hui.</p>}

      {others.length > 0 && (
        <>
          <h2 className="section">Les autres</h2>
          <ul className="list">
            {others.map((occurrence) => (
              <li key={occurrence.key} className="row-split">
                <button
                  type="button"
                  className={occurrence.completion ? 'row done' : 'row'}
                  onClick={() => setOpenKey(occurrence.key)}
                >
                  <Avatar member={home.memberOf.get(occurrence.assignee)} />
                  <span className="grow">
                    <span className="t">
                      {occurrence.chore.emoji} {occurrence.chore.title}
                    </span>
                    <span className="m">{otherMeta(home, occurrence)}</span>
                  </span>
                </button>
                {!occurrence.completion && (
                  <NudgeButton home={home} occurrence={occurrence} size="small" />
                )}
              </li>
            ))}
          </ul>
        </>
      )}

      <h2 className="section">Demain pour toi</h2>
      <ul className="list">
        {mineTomorrow.map((occurrence) => (
          <li key={occurrence.key}>
            <button type="button" className="row" onClick={() => setOpenKey(occurrence.key)}>
              <Avatar member={me} />
              <span className="grow">
                <span className="t">
                  {occurrence.chore.emoji} {occurrence.chore.title}
                </span>
                <span className="m">
                  {DAY_NAMES[weekdayOf(tomorrow)]}
                  {occurrence.chore.time && ` · vers ${occurrence.chore.time}`}
                </span>
              </span>
            </button>
          </li>
        ))}
        {home.ready && mineTomorrow.length === 0 && <li className="row-note">Rien de prévu.</li>}
      </ul>

      <h2 className="section">Cette semaine</h2>
      <div className="panel">
        <Tally home={home} days={weekOf(today)} />
      </div>

      <OccurrenceSheet home={home} data={data} openKey={openKey} onClose={() => setOpenKey(null)} />
    </main>
  );
}

function MyCard({
  home,
  data,
  occurrence,
  onOpen,
}: {
  home: HouseholdView;
  data: HomeData;
  occurrence: Occurrence;
  onOpen: (key: OccurrenceKey) => void;
}) {
  const { chore, completion } = occurrence;
  return (
    <div className={completion ? 'card done' : 'card'}>
      <button type="button" className="card-open" onClick={() => onOpen(occurrence.key)}>
        <span className="tile" aria-hidden="true">
          {chore.emoji}
        </span>
        <span className="grow">
          <span className="t">{chore.title}</span>
          <span className="m">{myMeta(home, occurrence)}</span>
        </span>
      </button>
      <Check
        checked={completion !== undefined}
        label={chore.title}
        onToggle={() => toggleDone(data, occurrence, home.me)}
      />
    </div>
  );
}

function myMeta(home: HouseholdView, occurrence: Occurrence): string {
  const { chore, completion } = occurrence;
  if (completion) return `Fait par ${nameFor(home, completion.by)} · ${clockTime(completion.at)}`;
  const time = chore.time ? `vers ${chore.time}` : '';
  if (occurrence.override) return ['Échangé', time].filter(Boolean).join(' · ');
  const next = nextOccurrence(home, chore, occurrence.date);
  const nextOwner = weekOwnerOf(chore, addDays(occurrence.date, 7));
  const later =
    chore.turns === 'week' && nextOwner
      ? `la semaine prochaine : ${nameFor(home, nextOwner)}`
      : next
        ? `la prochaine fois : ${nameFor(home, next.assignee)}`
        : '';
  const text = [time, later].filter(Boolean).join(' · ');
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function otherMeta(home: HouseholdView, occurrence: Occurrence): string {
  const { chore, completion } = occurrence;
  if (completion) return `Fait par ${nameFor(home, completion.by)} · ${clockTime(completion.at)}`;
  const name = home.memberOf.get(occurrence.assignee)?.name ?? '?';
  return chore.time ? `${name} · vers ${chore.time}` : name;
}
