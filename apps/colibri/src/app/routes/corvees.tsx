import { createFileRoute } from '@tanstack/react-router';

import { ChoresPage } from '../chores/ChoresPage.tsx';

export const Route = createFileRoute('/corvees')({ component: ChoresPage });
