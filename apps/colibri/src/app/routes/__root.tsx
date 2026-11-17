import { Outlet, createRootRoute } from '@tanstack/react-router';

import { UpdateButton } from '../ui/UpdateButton.tsx';

export const Route = createRootRoute({
  component: Shell,
});

function Shell() {
  return (
    <div className="shell">
      <Outlet />
      <UpdateButton />
    </div>
  );
}
