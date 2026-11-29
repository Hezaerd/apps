import { IsoDate as IsoDateSchema } from '../../shared/records.ts';

/** Calendar days travel as `YYYY-MM-DD` strings in the user's local time zone. */
export type IsoDate = string;

export function isIsoDate(value: string): value is IsoDate {
  return IsoDateSchema.safeParse(value).success;
}

export function toIsoDate(date: Date): IsoDate {
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${date.getFullYear()}-${month}-${day}`;
}

export function toLocalDate(iso: IsoDate): Date {
  const [year = Number.NaN, month = Number.NaN, day = Number.NaN] = iso.split('-').map(Number);
  return new Date(year, month - 1, day);
}

export function today(): IsoDate {
  return toIsoDate(new Date());
}

export function addDays(iso: IsoDate, amount: number): IsoDate {
  const date = toLocalDate(iso);
  date.setDate(date.getDate() + amount);
  return toIsoDate(date);
}

function thursdayOf(iso: IsoDate): Date {
  const date = toLocalDate(iso);
  date.setDate(date.getDate() + 3 - ((date.getDay() + 6) % 7));
  return date;
}

/** ISO 8601 week number: weeks start on Monday, week 1 holds the year's first Thursday. */
export function isoWeek(iso: IsoDate): number {
  const thursday = thursdayOf(iso);
  const firstThursday = thursdayOf(`${thursday.getFullYear()}-01-04`);
  return 1 + Math.round((thursday.getTime() - firstThursday.getTime()) / (7 * 86_400_000));
}

/** The Monday of the week holding `iso`. */
export function weekStart(iso: IsoDate): IsoDate {
  const date = toLocalDate(iso);
  return addDays(iso, -((date.getDay() + 6) % 7));
}

/** A week travels as `2026-W46`. The year is the ISO week-year, which can differ around January 1. */
export type WeekId = string;

export function weekId(iso: IsoDate): WeekId {
  return `${thursdayOf(iso).getFullYear()}-W${String(isoWeek(iso)).padStart(2, '0')}`;
}

/** The Monday of a week id, or null when the id names no real week. */
export function weekMonday(id: WeekId): IsoDate | null {
  const match = /^(\d{4})-W(\d{2})$/.exec(id);
  if (!match) return null;
  const monday = addDays(weekStart(`${match[1]}-01-04`), (Number(match[2]) - 1) * 7);
  return weekId(monday) === id ? monday : null;
}

export function weekDays(monday: IsoDate): IsoDate[] {
  return Array.from({ length: 7 }, (_, index) => addDays(monday, index));
}

/** A month travels as `2026-11`. */
export type MonthId = string;

export function monthId(iso: IsoDate): MonthId {
  return iso.slice(0, 7);
}

export function isMonthId(value: string): value is MonthId {
  return /^\d{4}-(0[1-9]|1[0-2])$/.test(value);
}

export function addMonths(id: MonthId, amount: number): MonthId {
  const [year = 0, month = 1] = id.split('-').map(Number);
  return monthId(toIsoDate(new Date(year, month - 1 + amount, 1)));
}

/** Every day shown on a month page: whole weeks from Monday, covering the month. */
export function monthGrid(id: MonthId): IsoDate[] {
  const first = weekStart(`${id}-01`);
  const last = addDays(`${addMonths(id, 1)}-01`, -1);
  const days: IsoDate[] = [];
  for (let day = first; day <= last || days.length % 7 !== 0; day = addDays(day, 1)) days.push(day);
  return days;
}

const longDay = new Intl.DateTimeFormat('fr-FR', {
  weekday: 'long',
  day: 'numeric',
  month: 'long',
});

export function formatLongDay(iso: IsoDate): string {
  return longDay.format(toLocalDate(iso));
}

const monthName = new Intl.DateTimeFormat('fr-FR', { month: 'long', year: 'numeric' });
const dayAndMonth = new Intl.DateTimeFormat('fr-FR', { day: 'numeric', month: 'long' });
const weekdayShort = new Intl.DateTimeFormat('fr-FR', { weekday: 'short' });

/** `novembre 2026` */
export function formatMonth(id: MonthId): string {
  return monthName.format(toLocalDate(`${id}-01`));
}

/** `du 9 au 15 novembre`, `du 30 novembre au 6 décembre` */
export function formatWeekRange(monday: IsoDate): string {
  const sunday = addDays(monday, 6);
  const from =
    monthId(monday) === monthId(sunday)
      ? String(toLocalDate(monday).getDate())
      : dayAndMonth.format(toLocalDate(monday));
  return `du ${from} au ${dayAndMonth.format(toLocalDate(sunday))}`;
}

/** `lun.` */
export function formatWeekday(iso: IsoDate): string {
  return weekdayShort.format(toLocalDate(iso));
}

export function dayOfMonth(iso: IsoDate): number {
  return toLocalDate(iso).getDate();
}
