import { createFileRoute, notFound } from '@tanstack/react-router';

import { DayPage } from '../day/DayPage.tsx';
import { isIsoDate } from '../lib/dates.ts';

export const Route = createFileRoute('/day/$date')({
  beforeLoad: ({ params }) => {
    if (!isIsoDate(params.date)) throw notFound();
  },
  component: DayRoute,
});

function DayRoute() {
  const { date } = Route.useParams();
  return <DayPage date={date} />;
}
