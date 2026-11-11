import { createFileRoute, notFound } from '@tanstack/react-router';

import { isMonthId } from '../lib/dates.ts';
import { MonthPage } from '../month/MonthPage.tsx';

export const Route = createFileRoute('/month/$month')({
  beforeLoad: ({ params }) => {
    if (!isMonthId(params.month)) throw notFound();
  },
  component: MonthRoute,
});

function MonthRoute() {
  const { month } = Route.useParams();
  return <MonthPage month={month} />;
}
