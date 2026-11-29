import { Outlet, createRootRoute } from '@tanstack/react-router';

import { useShowLook } from '../decor/theme.ts';
import { UpdateButton } from '../ui/UpdateButton.tsx';

export const Route = createRootRoute({
  component: Shell,
});

function Shell() {
  useShowLook();
  return (
    <div className="shell">
      <Outlet />
      <UpdateButton />
    </div>
  );
}
