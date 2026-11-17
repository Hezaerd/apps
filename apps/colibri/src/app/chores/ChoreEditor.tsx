import { Select } from '@base-ui/react/select';
import { Switch } from '@base-ui/react/switch';
import { useState } from 'react';
import type { FormEvent } from 'react';

import { choreSchema } from '../../shared/records.ts';
import type { Chore, IsoDate, MemberId, Weekday } from '../../shared/records.ts';
import { shiftWeekOwner, weekOwnerOf } from '../../shared/rotation.ts';
import { EMOJIS } from '../../shared/suggestions.ts';
import type { HomeData } from '../data/db.ts';
import { saveChore } from '../data/household.ts';
import type { HouseholdView } from '../data/household.ts';
import { DAY_NAMES, WEEK_ORDER } from '../ui/format.ts';
import { Sheet, SheetClose, SheetTitle } from '../ui/Sheet.tsx';

export type EditorTarget = { kind: 'new'; id: string } | { kind: 'edit'; chore: Chore };

export const newChoreId = (): string => crypto.randomUUID();

const DAY_LETTERS: Record<Weekday, string> = {
  0: 'D',
  1: 'L',
  2: 'M',
  3: 'M',
  4: 'J',
  5: 'V',
  6: 'S',
};

const pad = (value: number) => String(value).padStart(2, '0');
const QUARTERS = Array.from(
  { length: 96 },
  (_, index) => `${pad(Math.floor(index / 4))}:${pad((index % 4) * 15)}`,
);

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
  const [title, setTitle] = useState(editing?.title ?? '');
  const [emoji, setEmoji] = useState(editing?.emoji ?? EMOJIS[0]);
  const [days, setDays] = useState<Weekday[]>(editing?.days ?? [...WEEK_ORDER]);
  const [rotation, setRotation] = useState<MemberId[]>(
    editing?.rotation ?? home.members.map((member) => member.id),
  );
  const [turns, setTurns] = useState<Chore['turns']>(editing?.turns ?? 'each');
  const [time, setTime] = useState<string | null>(editing?.time ?? null);
  const [remind, setRemind] = useState(editing?.remind ?? false);

  const candidate = choreSchema.safeParse({
    id: target.kind === 'edit' ? target.chore.id : target.id,
    title: title.trim(),
    emoji,
    days,
    start: editing?.start ?? today,
    rotation,
    turns,
    ...(time === null ? {} : { time }),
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

  const [first, ...rest] = rotation;
  const weekRotation: Pick<Chore, 'start' | 'rotation'> | undefined = first
    ? { start: editing?.start ?? today, rotation: [first, ...rest] }
    : undefined;

  const times =
    time === null || QUARTERS.includes(time) ? QUARTERS : [...QUARTERS, time].toSorted();
  const items = [
    { value: null, label: 'Sans heure' },
    ...times.map((slot) => ({ value: slot, label: slot })),
  ];

  return (
    <form className="editor" onSubmit={submit}>
      <SheetTitle className="sheet-title">
        <span aria-hidden="true">{emoji}</span>
        {editing ? 'Modifier' : 'Nouvelle corvée'}
      </SheetTitle>

      <label className="field">
        <span className="section">Nom</span>
        <input
          className="input"
          value={title}
          onChange={(event) => setTitle(event.target.value)}
          placeholder="Mettre la table"
          maxLength={60}
          autoComplete="off"
          enterKeyHint="done"
        />
      </label>

      <fieldset className="field">
        <legend className="section">Symbole</legend>
        <div className="emoji-grid">
          {EMOJIS.map((option) => (
            <button
              key={option}
              type="button"
              className="emoji"
              aria-pressed={option === emoji}
              onClick={() => setEmoji(option)}
            >
              {option}
            </button>
          ))}
        </div>
      </fieldset>

      <fieldset className="field">
        <legend className="section">Jours</legend>
        <div className="days">
          {WEEK_ORDER.map((day) => (
            <button
              key={day}
              type="button"
              className="day-chip"
              aria-pressed={days.includes(day)}
              aria-label={DAY_NAMES[day]}
              onClick={() => toggleDay(day)}
            >
              {DAY_LETTERS[day]}
            </button>
          ))}
        </div>
      </fieldset>

      <fieldset className="field">
        <legend className="section">À tour de rôle</legend>
        <div className="turns">
          {home.members.map((member) => {
            const place = rotation.indexOf(member.id);
            return (
              <button
                key={member.id}
                type="button"
                className={`turn-chip tone-${member.color}`}
                aria-pressed={place >= 0}
                onClick={() => toggleTurn(member.id)}
              >
                <span className="turn-place" aria-hidden="true">
                  {place >= 0 ? place + 1 : ''}
                </span>
                {member.name}
              </button>
            );
          })}
        </div>
        <p className="hint">Touche dans l'ordre des tours. Touche encore pour retirer.</p>
      </fieldset>

      <fieldset className="field">
        <legend className="section">Tours</legend>
        <div className="turns">
          {(
            [
              ['each', 'Chacun son tour'],
              ['week', 'Une semaine chacun'],
            ] as const
          ).map(([value, label]) => (
            <button
              key={value}
              type="button"
              className="turn-chip"
              aria-pressed={turns === value}
              onClick={() => setTurns(value)}
            >
              {label}
            </button>
          ))}
        </div>
      </fieldset>

      {turns === 'week' && weekRotation && (
        <fieldset className="field">
          <legend className="section">Cette semaine :</legend>
          <div className="turns">
            {rotation.map((id) => {
              const member = home.memberOf.get(id);
              return (
                <button
                  key={id}
                  type="button"
                  className={`turn-chip tone-${member?.color}`}
                  aria-pressed={weekOwnerOf(weekRotation, today) === id}
                  onClick={() => setRotation(shiftWeekOwner(weekRotation, today, id).rotation)}
                >
                  {member?.name ?? '?'}
                </button>
              );
            })}
          </div>
        </fieldset>
      )}

      <div className="field-row">
        <Select.Root items={items} value={time} onValueChange={setTime}>
          <div className="field">
            <Select.Label className="section">Heure</Select.Label>
            <Select.Trigger className="input select-trigger">
              <Select.Value />
              <Select.Icon className="select-icon">
                <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                  <path
                    d="m4 6 4 4 4-4"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                  />
                </svg>
              </Select.Icon>
            </Select.Trigger>
          </div>
          <Select.Portal>
            <Select.Positioner
              className="select-positioner"
              align="start"
              sideOffset={6}
              alignItemWithTrigger={false}
            >
              <Select.Popup className="select-popup">
                <Select.List>
                  {items.map((item) => (
                    <Select.Item key={item.label} value={item.value} className="select-item">
                      <Select.ItemText>{item.label}</Select.ItemText>
                      <Select.ItemIndicator aria-hidden="true">✓</Select.ItemIndicator>
                    </Select.Item>
                  ))}
                </Select.List>
              </Select.Popup>
            </Select.Positioner>
          </Select.Portal>
        </Select.Root>

        <div className="field toggle">
          <span className="section" id="remind-label">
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
      </div>

      <button type="submit" className="big" disabled={!candidate.success}>
        {editing ? 'Enregistrer' : 'Ajouter'}
      </button>
      <div className="editor-actions">
        <SheetClose className="link">Annuler</SheetClose>
        {editing && (
          <button
            type="button"
            className="link"
            onClick={() => {
              saveChore(data, { ...editing, archived: !editing.archived });
              onClose();
            }}
          >
            {editing.archived ? 'Désarchiver' : 'Archiver'}
          </button>
        )}
      </div>
    </form>
  );
}
