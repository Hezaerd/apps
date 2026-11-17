import type { Chore } from './records.ts';

export type Suggestion = Pick<Chore, 'title' | 'emoji' | 'days' | 'times'>;

const EVERY_DAY: Chore['days'] = [0, 1, 2, 3, 4, 5, 6];

export const SUGGESTIONS: readonly Suggestion[] = [
  { title: 'Vider le lave-vaisselle', emoji: '🍽️', days: EVERY_DAY, times: ['08:00'] },
  { title: 'Nourrir le chat', emoji: '🐈', days: EVERY_DAY, times: ['08:00', '18:30'] },
  { title: 'Mettre la table', emoji: '🍴', days: EVERY_DAY, times: ['19:30'] },
  { title: 'Sortir les poubelles', emoji: '🗑️', days: [1, 4], times: ['20:00'] },
  { title: 'Lancer une machine', emoji: '🧺', days: [3, 0], times: ['10:00'] },
  { title: 'Salle de bain', emoji: '🛁', days: [5], times: ['17:00'] },
  { title: "Passer l'aspirateur", emoji: '🧹', days: [6], times: ['11:00'] },
  { title: 'Faire les courses', emoji: '🛒', days: [6], times: ['10:00'] },
];

export const EMOJIS = [
  '🍽️',
  '🍴',
  '🧽',
  '🧼',
  '🗑️',
  '♻️',
  '🧺',
  '👕',
  '🧹',
  '🪣',
  '🛁',
  '🚽',
  '🛏️',
  '🪟',
  '🛒',
  '🍳',
  '🐈',
  '🐕',
  '🪴',
  '📦',
  '🚗',
  '📬',
  '🧸',
  '✨',
] as const;
