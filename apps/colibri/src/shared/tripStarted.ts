import type { Notifier } from './notificationChange.ts';
import { isQuietHour } from './nudges.ts';

export const tripStartedPushes: Notifier = ({ home, trip, now, timeZone }) => {
  if (!trip || trip.hadClaims || trip.holders.size === 0 || isQuietHour(now, timeZone)) return [];

  const names = new Map(home.members.map(({ id, name }) => [id, name]));
  const shoppers = [...trip.holders].map((id) => names.get(id) ?? "Quelqu'un");
  const subject = new Intl.ListFormat('fr').format(shoppers);
  const push = {
    title: `🛒 ${subject} ${shoppers.length === 1 ? 'fait' : 'font'} les courses`,
    body: 'Ajoute ce qui manque à la liste.',
    url: '/courses',
  };
  return home.members.filter(({ id }) => !trip.holders.has(id)).map(({ id }) => ({ to: id, push }));
};
