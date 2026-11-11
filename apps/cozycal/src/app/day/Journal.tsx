import { patchDayNote } from '../data/db.ts';
import type { DayNote } from '../data/db.ts';
import { MOODS } from '../data/moods.ts';
import type { IsoDate } from '../lib/dates.ts';

export function MoodPicker({ date, note }: { date: IsoDate; note: DayNote | undefined }) {
  return (
    <section className="card card-tint" aria-labelledby="mood-title">
      <h2 id="mood-title" className="card-title">
        Mon humeur
      </h2>
      <fieldset className="moods" aria-labelledby="mood-title">
        {MOODS.map((mood) => {
          const selected = note?.mood === mood.value;
          return (
            <button
              key={mood.value}
              type="button"
              className="mood"
              aria-pressed={selected}
              aria-label={mood.label}
              title={mood.label}
              onClick={() => patchDayNote(date, { mood: selected ? null : mood.value })}
            >
              <span aria-hidden="true">{mood.face}</span>
            </button>
          );
        })}
      </fieldset>
    </section>
  );
}

type NoteField = 'proud' | 'grateful' | 'brainDump';

const FIELDS: readonly { field: NoteField; label: string }[] = [
  { field: 'proud', label: "Ma fierté du jour…" },
  { field: 'grateful', label: 'Merci pour…' },
  { field: 'brainDump', label: 'Ce qui me trotte dans la tête' },
];

export function Journal({ date, note }: { date: IsoDate; note: DayNote | undefined }) {
  return (
    <>
      {FIELDS.map(({ field, label }) => (
        <label key={field} className="card card-note">
          <span className="card-title">{label}</span>
          {/* Saved when they leaves the field, so typing never waits on storage. */}
          <textarea
            key={`${date}-${field}`}
            className="note-input"
            autoCapitalize="sentences"
            enterKeyHint="enter"
            defaultValue={note?.[field] ?? ''}
            onBlur={(event) => {
              const value = event.target.value;
              if (value !== (note?.[field] ?? '')) patchDayNote(date, { [field]: value });
            }}
          />
        </label>
      ))}
    </>
  );
}
