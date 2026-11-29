import { createFileRoute } from '@tanstack/react-router';

import { GroceriesPage } from '../groceries/GroceriesPage.tsx';

export const Route = createFileRoute('/courses')({ component: GroceriesPage });
