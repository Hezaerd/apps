import { createFileRoute } from '@tanstack/react-router';

import { SettingsPage } from '../account/SettingsPage.tsx';

/** Where an invitation's link and QR code lead: the join form, its code filled in. */
export const Route = createFileRoute('/rejoindre/$code')({ component: Join });

function Join() {
  const { code } = Route.useParams();
  return <SettingsPage invitation={code} />;
}
