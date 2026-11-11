import { useState } from 'react';

import {
  assets,
  blocks,
  dayNotes,
  decorations,
  sessions,
  settings,
  strokes,
  subjects,
  tasks,
} from '../data/db.ts';
import { savePrefs, usePrefs } from '../data/prefs.ts';
import { formatTime } from '../lib/time.ts';
import { plainRow } from '../sync/rows.ts';

const STARTS = [5, 6, 7, 8, 9, 10].map((hour) => hour * 60);
const ENDS = [18, 19, 20, 21, 22, 23, 24].map((hour) => hour * 60);

export function DisplayCard() {
  const prefs = usePrefs();

  return (
    <section className="card extras-card" aria-labelledby="display-title">
      <h2 id="display-title" className="card-title">
        Affichage
      </h2>

      <fieldset className="field">
        <legend className="field-label">Police de lecture</legend>
        <div className="chips">
          <button
            type="button"
            className="chip"
            aria-pressed={prefs.font === 'lexend'}
            onClick={() => savePrefs({ font: 'lexend' })}
          >
            Lexend
          </button>
          <button
            type="button"
            className="chip chip-dyslexic"
            aria-pressed={prefs.font === 'opendyslexic'}
            onClick={() => savePrefs({ font: 'opendyslexic' })}
          >
            OpenDyslexic
          </button>
        </div>
      </fieldset>

      <label className="check-row">
        <input
          type="checkbox"
          checked={prefs.handTitles}
          onChange={(event) => savePrefs({ handTitles: event.target.checked })}
        />
        <span>
          Titres manuscrits
          <small>Décoche pour des titres dans la police de lecture.</small>
        </span>
      </label>

      <div className="field-row">
        <label className="field">
          <span className="field-label">Ma journée commence à</span>
          <select
            className="input"
            value={prefs.dayStart}
            onChange={(event) => savePrefs({ dayStart: Number(event.target.value) })}
          >
            {STARTS.map((minute) => (
              <option key={minute} value={minute}>
                {formatTime(minute)}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          <span className="field-label">Et finit à</span>
          <select
            className="input"
            value={prefs.dayEnd}
            onChange={(event) => savePrefs({ dayEnd: Number(event.target.value) })}
          >
            {ENDS.map((minute) => (
              <option key={minute} value={minute}>
                {formatTime(minute)}
              </option>
            ))}
          </select>
        </label>
      </div>
    </section>
  );
}

const EXPORTED = {
  subjects,
  blocks,
  sessions,
  tasks,
  dayNotes,
  decorations,
  strokes,
  assets,
  settings,
};

async function exportData(): Promise<void> {
  const data: Record<string, unknown[]> = {};
  await Promise.all(
    Object.entries(EXPORTED).map(async ([name, collection]) => {
      await collection.preload();
      data[name] = [...collection.values()].map(plainRow);
    }),
  );
  const file = new Blob(
    [JSON.stringify({ app: 'cozycal', exportedAt: new Date().toISOString(), data }, null, 2)],
    { type: 'application/json' },
  );
  const link = document.createElement('a');
  link.href = URL.createObjectURL(file);
  link.download = `cozycal-${new Date().toISOString().slice(0, 10)}.json`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 60_000);
}

export function DataCard() {
  const [busy, setBusy] = useState(false);

  return (
    <section className="card extras-card" aria-labelledby="data-title">
      <h2 id="data-title" className="card-title">
        Mes données
      </h2>
      <p className="account-text">
        Télécharge une copie de tout ton agenda dans un fichier. Les images n’y sont pas : elles
        restent sur tes appareils et sur ton compte.
      </p>
      <button
        type="button"
        className="button button-soft button-large"
        disabled={busy}
        onClick={() => {
          setBusy(true);
          void exportData().finally(() => setBusy(false));
        }}
      >
        Télécharger une copie
      </button>
    </section>
  );
}
