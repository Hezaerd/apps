import { createFileRoute } from '@tanstack/react-router';

import { ConnectPage } from '../account/ConnectPage.tsx';

export const Route = createFileRoute('/connect')({
  component: ConnectPage,
});
