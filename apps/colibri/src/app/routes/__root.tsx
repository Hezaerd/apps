import { Outlet, createRootRoute } from '@tanstack/react-router';

import { Dock } from '../ui/Dock.tsx';
import { Toaster } from '../ui/Toast.tsx';
import { UpdateButton } from '../ui/UpdateButton.tsx';

export const Route = createRootRoute({
  component: Shell,
});

function Shell() {
  return (
    <div className="shell">
      <Outlet />
      <Dock />
      <UpdateButton />
      <Toaster />
    </div>
  );
}
