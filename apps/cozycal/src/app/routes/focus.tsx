import { createFileRoute } from '@tanstack/react-router';

import { FocusPage } from '../focus/FocusPage.tsx';

export const Route = createFileRoute('/focus')({
  component: FocusPage,
});
