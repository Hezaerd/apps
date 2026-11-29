import { useState } from 'react';

import {
  assets,
  blocks,
  dayNotes,
  decorations,
  settings,
  strokes,
  subjects,
  tasks,
} from '../data/db.ts';
import { savePrefs, usePrefs } from '../data/prefs.ts';
import { plainRow } from '@hezaerd/sync/rows';
import { TimeSelect } from '../ui/TimeSelect.tsx';
import { SettingsGroup, SettingsRow } from './SettingsRow.tsx';

const STARTS = [5, 6, 7, 8, 9, 10].map((hour) => hour * 60);
const ENDS = [18, 19, 20, 21, 22, 23, 24].map((hour) => hour * 60);

export function DisplayGroup() {
  const prefs = usePrefs();

  return (
    <SettingsGroup title="Affichage">
      <SettingsRow label="Police" className="settings-font">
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
      </SettingsRow>
      <SettingsRow as="label" label="Titres manuscrits" hint="Sinon, la police de lecture.">
        <input
          type="checkbox"
          checked={prefs.handTitles}
          onChange={(event) => savePrefs({ handTitles: event.target.checked })}
        />
      </SettingsRow>
      <SettingsRow label="Ma journée">
        <div className="settings-hours">
          <TimeSelect
            label="Ma journée commence à"
            value={prefs.dayStart}
            options={STARTS}
            onChange={(minute) => savePrefs({ dayStart: minute })}
          />
          <span>à</span>
          <TimeSelect
            label="Et finit à"
            value={prefs.dayEnd}
            options={ENDS}
            onChange={(minute) => savePrefs({ dayEnd: minute })}
          />
        </div>
      </SettingsRow>
    </SettingsGroup>
  );
}

const EXPORTED = {
  subjects,
  blocks,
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

export function DataRow() {
  const [busy, setBusy] = useState(false);

  return (
    <SettingsRow label="Copie de mon agenda" hint="Un fichier, sans les images.">
      <button
        type="button"
        className="button button-soft"
        disabled={busy}
        onClick={() => {
          setBusy(true);
          void exportData().finally(() => setBusy(false));
        }}
      >
        Télécharger
      </button>
    </SettingsRow>
  );
}
