import { Drawer } from '@base-ui/react/drawer';
import { useLiveQuery } from '@tanstack/react-db';
import { useRef, useState, useSyncExternalStore } from 'react';
import type { FormEvent } from 'react';

import { SUBJECT_COLORS, blocks, subjects } from '../data/db.ts';
import type { Block, SubjectColor } from '../data/db.ts';
import type { IsoDate } from '../lib/dates.ts';
import { MIN_BLOCK, formatTime, timeOptions } from '../lib/time.ts';
import type { Hours } from '../lib/time.ts';

export type EditorTarget =
  | { kind: 'new'; date: IsoDate; start: number; end: number }
  | { kind: 'edit'; block: Block };

const COLOR_NAMES: Record<SubjectColor, string> = {
  pink: 'Rose',
  lilac: 'Lilas',
  mint: 'Menthe',
  butter: 'Jaune',
  sky: 'Bleu',
  peach: 'Pêche',
};

interface BlockEditorProps {
  target: EditorTarget | null;
  /** The hours shown on the schedule, which bound the times on offer. */
  hours: Hours;
  onClose: () => void;
}

const phoneLayout = window.matchMedia('(width < 640px)');

function subscribePhoneLayout(onChange: () => void) {
  phoneLayout.addEventListener('change', onChange);
  return () => phoneLayout.removeEventListener('change', onChange);
}

export function BlockEditor({ target, hours, onClose }: BlockEditorProps) {
  const isSheet = useSyncExternalStore(subscribePhoneLayout, () => phoneLayout.matches);
  const popup = useRef<HTMLDivElement>(null);
  const [lastTarget, setLastTarget] = useState(target);
  if (target !== null && target !== lastTarget) setLastTarget(target);
  const formTarget = target ?? lastTarget;
  return (
    <Drawer.Root
      open={target !== null}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <Drawer.Portal>
        <Drawer.Backdrop className="dialog-backdrop" data-sheet={isSheet || undefined} />
        <Drawer.Viewport data-base-ui-swipe-ignore={isSheet ? undefined : ''}>
          <Drawer.Popup
            ref={popup}
            className="dialog"
            data-sheet={isSheet || undefined}
            initialFocus={() =>
              target?.kind === 'edit' ? popup.current : popup.current?.querySelector('input')
            }
          >
            <div className="dialog-grabber" aria-hidden="true">
              <span />
            </div>
            {formTarget && (
              <BlockForm
                key={formTarget.kind === 'edit' ? formTarget.block.id : `new-${formTarget.start}`}
                target={formTarget}
                hours={hours}
                onClose={onClose}
              />
            )}
          </Drawer.Popup>
        </Drawer.Viewport>
      </Drawer.Portal>
    </Drawer.Root>
  );
}

function BlockForm({
  target,
  hours,
  onClose,
}: {
  target: EditorTarget;
  hours: Hours;
  onClose: () => void;
}) {
  // A block planned outside the visible hours can still be edited without being moved.
  const first = Math.min(hours.start, target.kind === 'edit' ? target.block.start : hours.start);
  const last = Math.max(hours.end, target.kind === 'edit' ? target.block.end : hours.end);

  const initial = target.kind === 'edit' ? target.block : { title: '', subjectId: null, ...target };

  const [title, setTitle] = useState(initial.title);
  const [subjectId, setSubjectId] = useState<string | null>(initial.subjectId);
  const [start, setStart] = useState(initial.start);
  const [end, setEnd] = useState(initial.end);
  const [remind, setRemind] = useState(target.kind === 'edit' && target.block.remind === true);
  const [newSubject, setNewSubject] = useState<{ name: string; color: SubjectColor } | null>(null);

  const { data: allSubjects } = useLiveQuery({
    query: (q) => q.from({ subject: subjects }).orderBy(({ subject }) => subject.createdAt),
  });

  function changeStart(next: number) {
    setStart(next);
    if (end <= next) setEnd(Math.min(next + 60, last));
  }

  function addSubject() {
    const name = newSubject?.name.trim();
    if (!newSubject || !name) return;
    const id = crypto.randomUUID();
    subjects.insert({ id, name, color: newSubject.color, createdAt: Date.now() });
    setSubjectId(id);
    setNewSubject(null);
  }

  function save(event: FormEvent) {
    event.preventDefault();
    const values = { title: title.trim(), subjectId, start, end, remind };
    if (target.kind === 'edit') {
      blocks.update(target.block.id, (draft) => {
        Object.assign(draft, values);
      });
    } else {
      blocks.insert({ id: crypto.randomUUID(), date: target.date, ...values });
    }
    onClose();
  }

  function remove() {
    if (target.kind === 'edit') blocks.delete(target.block.id);
    onClose();
  }

  return (
    <form className="form" onSubmit={save}>
      <Drawer.Title className="dialog-title">
        {target.kind === 'edit' ? 'Modifier le créneau' : 'Nouveau créneau'}
      </Drawer.Title>

      <label className="field">
        <span className="field-label">Quoi ?</span>
        <input
          className="input"
          value={title}
          onChange={(event) => setTitle(event.target.value)}
          enterKeyHint="done"
          autoCapitalize="sentences"
          placeholder="Chapitre 4, fiches, pause…"
        />
      </label>

      <fieldset className="field">
        <legend className="field-label">Matière</legend>
        <div className="chips">
          <button
            type="button"
            className="chip"
            data-color="none"
            aria-pressed={subjectId === null}
            onClick={() => setSubjectId(null)}
          >
            Aucune
          </button>
          {allSubjects.map((subject) => (
            <button
              key={subject.id}
              type="button"
              className="chip"
              data-color={subject.color}
              aria-pressed={subjectId === subject.id}
              onClick={() => setSubjectId(subject.id)}
            >
              {subject.name}
            </button>
          ))}
          {!newSubject && (
            <button
              type="button"
              className="chip chip-add"
              onClick={() => setNewSubject({ name: '', color: nextColor(allSubjects.length) })}
            >
              + Nouvelle matière
            </button>
          )}
        </div>

        {newSubject && (
          <div className="subject-new">
            <input
              className="input"
              value={newSubject.name}
              enterKeyHint="done"
              autoCapitalize="sentences"
              onChange={(event) => setNewSubject({ ...newSubject, name: event.target.value })}
              onKeyDown={(event) => {
                if (event.key !== 'Enter') return;
                event.preventDefault();
                addSubject();
              }}
              placeholder="Nom de la matière"
              aria-label="Nom de la matière"
            />
            <fieldset className="swatches" aria-label="Couleur">
              {SUBJECT_COLORS.map((color) => (
                <button
                  key={color}
                  type="button"
                  className="swatch"
                  data-color={color}
                  aria-pressed={newSubject.color === color}
                  aria-label={COLOR_NAMES[color]}
                  onClick={() => setNewSubject({ ...newSubject, color })}
                />
              ))}
            </fieldset>
            <button type="button" className="button button-soft" onClick={addSubject}>
              Ajouter la matière
            </button>
          </div>
        )}
      </fieldset>

      <div className="field-row">
        <label className="field">
          <span className="field-label">Début</span>
          <select
            className="input"
            value={start}
            onChange={(event) => changeStart(Number(event.target.value))}
          >
            {timeOptions(first, last - MIN_BLOCK).map((minute) => (
              <option key={minute} value={minute}>
                {formatTime(minute)}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          <span className="field-label">Fin</span>
          <select
            className="input"
            value={end}
            onChange={(event) => setEnd(Number(event.target.value))}
          >
            {timeOptions(start + MIN_BLOCK, last).map((minute) => (
              <option key={minute} value={minute}>
                {formatTime(minute)}
              </option>
            ))}
          </select>
        </label>
      </div>

      <label className="check-row">
        <input
          type="checkbox"
          checked={remind}
          onChange={(event) => setRemind(event.target.checked)}
        />
        <span>
          Me prévenir 5 minutes avant
          <small>Les rappels s’activent dans « Réglages ».</small>
        </span>
      </label>

      <div className="form-actions">
        {target.kind === 'edit' && (
          <button type="button" className="button button-quiet" onClick={remove}>
            Supprimer
          </button>
        )}
        <span className="form-actions-gap" />
        <Drawer.Close className="button button-soft">Annuler</Drawer.Close>
        <button type="submit" className="button">
          {target.kind === 'edit' ? 'Enregistrer' : 'Créer'}
        </button>
      </div>
    </form>
  );
}

function nextColor(count: number): SubjectColor {
  return SUBJECT_COLORS[count % SUBJECT_COLORS.length] ?? 'pink';
}
