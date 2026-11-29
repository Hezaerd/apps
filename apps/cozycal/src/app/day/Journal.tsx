import { useEffect, useRef } from 'react';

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
  { field: 'proud', label: 'Ma fierté du jour…' },
  { field: 'grateful', label: 'Merci pour…' },
  { field: 'brainDump', label: 'Ce qui me trotte dans la tête' },
];

export function Journal({ date, note }: { date: IsoDate; note: DayNote | undefined }) {
  return (
    <>
      {FIELDS.map(({ field, label }) => (
        <label key={field} className="card card-note">
          <span className="card-title">{label}</span>
          <NoteInput
            key={`${date}-${field}`}
            stored={note?.[field] ?? ''}
            onSave={(value) => patchDayNote(date, { [field]: value })}
          />
        </label>
      ))}
    </>
  );
}

/**
 * Saved when the user leaves the field, so typing never waits on storage. The text can also change
 * from elsewhere (another device, an assistant): it is shown as soon as the user is not typing here,
 * and leaving the field untouched never writes the older text back.
 */
function NoteInput({ stored, onSave }: { stored: string; onSave: (value: string) => void }) {
  const input = useRef<HTMLTextAreaElement>(null);
  const shown = useRef(stored);

  useEffect(() => {
    const element = input.current;
    if (!element || document.activeElement === element) return;
    element.value = stored;
    shown.current = stored;
  }, [stored]);

  return (
    <textarea
      ref={input}
      className="note-input"
      autoCapitalize="sentences"
      enterKeyHint="enter"
      defaultValue={stored}
      onBlur={(event) => {
        const value = event.target.value;
        if (value !== shown.current) {
          shown.current = value;
          onSave(value);
        } else if (value !== stored) {
          event.target.value = stored;
          shown.current = stored;
        }
      }}
    />
  );
}
