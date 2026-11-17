import { createFileRoute } from '@tanstack/react-router';

import { WeekPage } from '../week/WeekPage.tsx';

export const Route = createFileRoute('/semaine')({ component: WeekPage });
