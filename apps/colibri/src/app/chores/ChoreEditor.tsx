import { Switch } from '@base-ui/react/switch';
import { useId, useState } from 'react';
import type { FormEvent } from 'react';

import { DEFAULT_EMOJI, pickEmoji } from '../../shared/emoji.ts';
import { choreSchema } from '../../shared/records.ts';
import type { Chore, IsoDate, MemberId, Weekday } from '../../shared/records.ts';
import { scheduleStart, shiftWeekOwner, weekOwnerOf } from '../../shared/rotation.ts';
import type { HomeData } from '../data/db.ts';
import { deleteChore, saveChore } from '../data/household.ts';
import type { HouseholdView } from '../data/household.ts';
import { displayName, toneOf } from '../ui/bits.tsx';
import { DAY_NAMES, slotLabel, WEEK_ORDER } from '../ui/format.ts';
import { Sheet, SheetClose, SheetTitle } from '../ui/Sheet.tsx';
import { showToast } from '../ui/Toast.tsx';

export type EditorTarget = { kind: 'new'; id: string } | { kind: 'edit'; chore: Chore };

export const newChoreId = (): string => crypto.randomUUID();

export function deleteWithUndo(data: HomeData, chore: Chore): void {
  deleteChore(data, chore.id);
  showToast('Corvée supprimée', chore.title, {
    label: 'Annuler',
    run: () => saveChore(data, chore),
  });
}

const DAY_LETTERS: Record<Weekday, string> = {
  0: 'D',
  1: 'L',
  2: 'M',
  3: 'M',
  4: 'J',
  5: 'V',
  6: 'S',
};

export function ChoreEditor({
  home,
  data,
  today,
  target,
  onClose,
}: {
  home: HouseholdView;
  data: HomeData;
  today: IsoDate;
  target: EditorTarget | null;
  onClose: () => void;
}) {
  // The last target stays so the form keeps its content while the sheet slides away.
  const [last, setLast] = useState(target);
  if (target !== null && target !== last) setLast(target);
  const shown = target ?? last;
  return (
    <Sheet open={target !== null} onClose={onClose}>
      {shown && (
        <ChoreForm
          key={shown.kind === 'edit' ? shown.chore.id : shown.id}
          home={home}
          data={data}
          today={today}
          target={shown}
          onClose={onClose}
        />
      )}
    </Sheet>
  );
}

function ChoreForm({
  home,
  data,
  today,
  target,
  onClose,
}: {
  home: HouseholdView;
  data: HomeData;
  today: IsoDate;
  target: EditorTarget;
  onClose: () => void;
}) {
  const editing = target.kind === 'edit' ? target.chore : undefined;
  const titleId = useId();
  const [title, setTitle] = useState(editing?.title ?? '');
  const [emoji, setEmoji] = useState(editing?.emoji ?? DEFAULT_EMOJI);
  const [kind, setKind] = useState<Chore['schedule']['kind']>(editing?.schedule.kind ?? 'days');
  const [every, setEvery] = useState(editing?.schedule.every ?? 1);
  const [days, setDays] = useState<Weekday[]>(
    editing?.schedule.kind === 'days' ? editing.schedule.days : [...WEEK_ORDER],
  );
  const [rotation, setRotation] = useState<MemberId[]>(
    editing?.rotation ?? home.members.map((member) => member.id),
  );
  const [turns, setTurns] = useState<Chore['turns']>(editing?.turns ?? 'each');
  const [slots, setSlots] = useState(() =>
    (editing?.times ?? [null]).map((time) => ({ id: crypto.randomUUID(), time })),
  );
  const fixed = kind === 'days';
  const visibleSlots = fixed ? slots : slots.slice(0, 1);
  const times = visibleSlots.map((slot) => slot.time);
  const [remind, setRemind] = useState(editing?.remind ?? false);
  const schedule: Chore['schedule'] = fixed ? { kind, days, every } : { kind, every };
  const cycle = { start: scheduleStart(editing, schedule, today), rotation, schedule };
  const rotates = rotation.length > 1;
  const assigneeHint =
    rotation.length === 0
      ? "Personne en particulier : qui veut s'en occupe."
      : rotates
        ? "Touche dans l'ordre des tours. Touche encore pour retirer."
        : rotation[0] === home.me
          ? 'Toujours toi.'
          : `Toujours ${displayName(home, rotation[0]!)}.`;

  const candidate = choreSchema.safeParse({
    id: target.kind === 'edit' ? target.chore.id : target.id,
    title: title.trim(),
    emoji,
    ...cycle,
    turns: fixed && rotates ? turns : 'each',
    times,
    remind,
    archived: editing?.archived ?? false,
  });

  function submit(event: FormEvent) {
    event.preventDefault();
    if (!candidate.success) return;
    saveChore(data, candidate.data);
    onClose();
  }

  function toggleDay(day: Weekday) {
    setDays(days.includes(day) ? days.filter((other) => other !== day) : [...days, day]);
  }

  function toggleTurn(member: MemberId) {
    setRotation(
      rotation.includes(member)
        ? rotation.filter((other) => other !== member)
        : [...rotation, member],
    );
  }

  return (
    <form className="form" onSubmit={submit}>
      <SheetTitle className="sheet-title">
        <span aria-hidden="true">{emoji}</span>
        {editing ? 'Modifier' : 'Nouvelle corvée'}
      </SheetTitle>

      <div className="field">
        <label className="lbl" htmlFor={titleId}>
          Nom
        </label>
        <div className="name-row">
          <input
            className="input emoji-input"
            value={emoji}
            onChange={(event) => setEmoji(pickEmoji(event.target.value, emoji))}
            onFocus={(event) => event.currentTarget.select()}
            aria-label="Symbole"
            autoComplete="off"
            enterKeyHint="done"
          />
          <input
            className="input"
            id={titleId}
            value={title}
            onChange={(event) => setTitle(event.target.value)}
            placeholder="Mettre la table"
            maxLength={60}
            autoComplete="off"
            enterKeyHint="done"
          />
        </div>
      </div>

      <fieldset className="field">
        <legend className="lbl">Rythme</legend>
        <div className="seg">
          {(
            [
              ['days', 'Jours fixes'],
              ['free', 'Pas de jour fixe'],
            ] as const
          ).map(([value, label]) => (
            <button
              key={value}
              type="button"
              aria-pressed={kind === value}
              onClick={() => setKind(value)}
            >
              {label}
            </button>
          ))}
        </div>
      </fieldset>

      <fieldset className="field">
        <legend className="lbl">Toutes les</legend>
        <div className="seg">
          {[1, 2, 3, 4].map((weeks) => (
            <button
              key={weeks}
              type="button"
              aria-pressed={every === weeks}
              onClick={() => setEvery(weeks)}
            >
              {weeks === 1 ? 'Chaque semaine' : `${weeks} sem.`}
            </button>
          ))}
          {every > 4 && (
            <button type="button" aria-pressed="true" disabled>
              {every} sem.
            </button>
          )}
        </div>
      </fieldset>

      {fixed && (
        <fieldset className="field">
          <legend className="lbl">Jours</legend>
          <div className="seg">
            {WEEK_ORDER.map((day) => (
              <button
                key={day}
                type="button"
                aria-pressed={days.includes(day)}
                aria-label={DAY_NAMES[day]}
                onClick={() => toggleDay(day)}
              >
                {DAY_LETTERS[day]}
              </button>
            ))}
          </div>
        </fieldset>
      )}

      <fieldset className="field">
        <legend className="lbl">{fixed ? 'Heures' : 'Heure'}</legend>
        {visibleSlots.map(({ id, time }, index) => (
          <div className="slot-row" key={id}>
            <label className="slot-time">
              {times.length > 1 && <span className="hint">{slotLabel(index)}</span>}
              <input
                className="input"
                type="time"
                aria-label={times.length > 1 ? undefined : 'Heure'}
                step="900"
                value={time ?? ''}
                onChange={(event) =>
                  setSlots(
                    slots.map((slot) =>
                      slot.id === id ? { ...slot, time: event.target.value || null } : slot,
                    ),
                  )
                }
              />
            </label>
            {times.length > 1 && (
              <button
                type="button"
                className="text-button quiet"
                aria-label={`Retirer la ${slotLabel(index)}`}
                onClick={() => setSlots(slots.filter((slot) => slot.id !== id))}
              >
                Retirer
              </button>
            )}
          </div>
        ))}
        <p className="hint">Laisse vide si l'heure n'a pas d'importance.</p>
        {fixed && times.length < 4 && (
          <button
            type="button"
            className="text-button"
            onClick={() => setSlots([...slots, { id: crypto.randomUUID(), time: null }])}
          >
            Une autre fois
          </button>
        )}
        {times.filter((time) => time !== null).length !==
          new Set(times.filter((time) => time !== null)).size && (
          <p className="hint">Choisis des heures différentes.</p>
        )}
      </fieldset>

      <fieldset className="field">
        <legend className="lbl">Qui s'en occupe</legend>
        <div className="seg">
          {home.members.map((member) => {
            const place = rotation.indexOf(member.id);
            return (
              <button
                key={member.id}
                type="button"
                className={toneOf(member)}
                aria-pressed={place >= 0}
                onClick={() => toggleTurn(member.id)}
              >
                {place >= 0 && <span className="place">{place + 1}</span>}
                {displayName(home, member.id)}
              </button>
            );
          })}
        </div>
        <p className="hint">{assigneeHint}</p>
      </fieldset>

      {fixed && rotates && (
        <fieldset className="field">
          <legend className="lbl">Tours</legend>
          <div className="seg">
            {(
              [
                ['each', 'Chacun son tour'],
                ['week', 'Une semaine chacun'],
              ] as const
            ).map(([value, label]) => (
              <button
                key={value}
                type="button"
                aria-pressed={turns === value}
                onClick={() => setTurns(value)}
              >
                {label}
              </button>
            ))}
          </div>
        </fieldset>
      )}

      {fixed && rotates && turns === 'week' && (
        <fieldset className="field">
          <legend className="lbl">{every === 1 ? 'Cette semaine' : 'Tour actuel'}</legend>
          <div className="seg">
            {rotation.map((id) => (
              <button
                key={id}
                type="button"
                className={toneOf(home.memberOf.get(id))}
                aria-pressed={weekOwnerOf(cycle, today) === id}
                onClick={() => setRotation(shiftWeekOwner(cycle, today, id).rotation)}
              >
                {displayName(home, id)}
              </button>
            ))}
          </div>
        </fieldset>
      )}

      {rotation.length > 0 && times.some((time) => time !== null) && (
        <div className="field field-line">
          <span className="lbl" id="remind-label">
            Rappel à l'heure
          </span>
          <Switch.Root
            className="switch"
            nativeButton
            render={<button type="button" aria-labelledby="remind-label" />}
            checked={remind}
            onCheckedChange={setRemind}
          >
            <Switch.Thumb className="switch-thumb" />
          </Switch.Root>
        </div>
      )}

      <div className="form-actions">
        <button type="submit" className="primary" disabled={!candidate.success}>
          {editing ? 'Enregistrer' : 'Ajouter'}
        </button>
        <div className="split">
          <SheetClose className="text-button quiet">Annuler</SheetClose>
          {editing && (
            <button
              type="button"
              className="text-button quiet"
              onClick={() => {
                saveChore(data, { ...editing, archived: !editing.archived });
                onClose();
              }}
            >
              {editing.archived ? 'Désarchiver' : 'Archiver'}
            </button>
          )}
          {editing && (
            <button
              type="button"
              className="text-button danger"
              onClick={() => {
                onClose();
                deleteWithUndo(data, editing);
              }}
            >
              Supprimer
            </button>
          )}
        </div>
      </div>
    </form>
  );
}
