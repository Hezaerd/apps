import { createFileRoute, notFound } from '@tanstack/react-router';

import { weekMonday } from '../lib/dates.ts';
import { WeekPage } from '../week/WeekPage.tsx';

export const Route = createFileRoute('/week/$week')({
  beforeLoad: ({ params }) => {
    if (weekMonday(params.week) === null) throw notFound();
  },
  component: WeekRoute,
});

function WeekRoute() {
  const { week } = Route.useParams();
  const monday = weekMonday(week);
  return monday ? <WeekPage monday={monday} /> : null;
}
