import type { Chore, IsoDate, Weekday } from '../../shared/records.ts';
import { weekdayOf } from '../../shared/rotation.ts';

export const DAY_NAMES = ['Dimanche', 'Lundi', 'Mardi', 'Mercredi', 'Jeudi', 'Vendredi', 'Samedi'];
export const DAY_SHORT = ['dim', 'lun', 'mar', 'mer', 'jeu', 'ven', 'sam'];
const MONTHS = [
  'janvier',
  'février',
  'mars',
  'avril',
  'mai',
  'juin',
  'juillet',
  'août',
  'septembre',
  'octobre',
  'novembre',
  'décembre',
];

const MONTHS_SHORT = [
  'janv.',
  'févr.',
  'mars',
  'avr.',
  'mai',
  'juin',
  'juil.',
  'août',
  'sept.',
  'oct.',
  'nov.',
  'déc.',
];

/** Monday first, as French calendars show the week. */
export const WEEK_ORDER: readonly Weekday[] = [1, 2, 3, 4, 5, 6, 0];

export const dayOfMonth = (date: IsoDate): number => Number(date.slice(8));

export function dayTitle(date: IsoDate): string {
  return `${DAY_NAMES[weekdayOf(date)]} ${dayAndMonth(date)}`;
}

export function dayAndMonth(date: IsoDate): string {
  return `${dayOfMonth(date)} ${MONTHS[Number(date.slice(5, 7)) - 1]}`;
}

export function shortDate(date: IsoDate): string {
  return `${dayOfMonth(date)} ${MONTHS_SHORT[Number(date.slice(5, 7)) - 1]}`;
}

export function weekRange(first: IsoDate, last: IsoDate): string {
  const from =
    first.slice(5, 7) === last.slice(5, 7) ? String(dayOfMonth(first)) : shortDate(first);
  return `${from} – ${shortDate(last)}`;
}

export function clockTime(at: number): string {
  return new Date(at).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
}

export function daysLabel(days: Chore['days']): string {
  if (days.length === 7) return 'Tous les jours';
  return WEEK_ORDER.filter((day) => days.includes(day))
    .map((day) => DAY_SHORT[day]!.replace(/^./, (first) => first.toUpperCase()))
    .join(', ');
}

export const slotLabel = (slot: number): string => (slot === 0 ? '1re fois' : `${slot + 1}e fois`);
