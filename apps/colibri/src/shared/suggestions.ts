import type { Chore, Weekday } from './records.ts';

export type Suggestion = Pick<Chore, 'title' | 'emoji' | 'schedule' | 'times'>;

const weekly = (days: Weekday[]): Chore['schedule'] => ({ kind: 'days', days, every: 1 });
const everyDay = weekly([0, 1, 2, 3, 4, 5, 6]);

export const SUGGESTIONS: readonly Suggestion[] = [
  { title: 'Vider le lave-vaisselle', emoji: '🍽️', schedule: everyDay, times: ['08:00'] },
  { title: 'Nourrir le chat', emoji: '🐈', schedule: everyDay, times: ['08:00', '18:30'] },
  { title: 'Mettre la table', emoji: '🍴', schedule: everyDay, times: ['19:30'] },
  { title: 'Sortir les poubelles', emoji: '🗑️', schedule: weekly([1, 4]), times: ['20:00'] },
  { title: 'Lancer une machine', emoji: '🧺', schedule: weekly([3, 0]), times: ['10:00'] },
  { title: 'Salle de bain', emoji: '🛁', schedule: weekly([5]), times: ['17:00'] },
  { title: "Passer l'aspirateur", emoji: '🧹', schedule: weekly([6]), times: ['11:00'] },
  { title: 'Faire les courses', emoji: '🛒', schedule: weekly([6]), times: ['10:00'] },
];
