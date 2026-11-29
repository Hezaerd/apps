import { createFileRoute, redirect } from '@tanstack/react-router';

import { today } from '../lib/dates.ts';

export const Route = createFileRoute('/')({
  beforeLoad: () => {
    throw redirect({ to: '/day/$date', params: { date: today() }, replace: true });
  },
});
