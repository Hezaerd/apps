import { createFileRoute } from '@tanstack/react-router';

import { SettingsPage } from '../account/SettingsPage.tsx';

export const Route = createFileRoute('/reglages')({ component: SettingsPage });
