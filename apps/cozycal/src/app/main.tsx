import { RouterProvider, createRouter } from '@tanstack/react-router';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';

import { refreshAccount } from './account/session.ts';
import { followPageColor, showRememberedLook } from './decor/theme.ts';
import { routeTree } from './routeTree.gen.ts';
import './styles/global.css';

const router = createRouter({ routeTree, defaultPreload: 'intent' });

declare module '@tanstack/react-router' {
  interface Register {
    router: typeof router;
  }
}

// Ask the browser not to evict the user's data. Installed home screen apps already
// keep it, so a refusal here is not an error.
void navigator.storage?.persist?.();

// The consent page signs in on its own and must not start sync (see proveIdentity).
if (location.pathname !== '/connect') void refreshAccount();
showRememberedLook();
followPageColor();

const root = document.querySelector('#root');
if (!root) throw new Error('Missing #root element');

createRoot(root).render(
  <StrictMode>
    <RouterProvider router={router} />
  </StrictMode>,
);
