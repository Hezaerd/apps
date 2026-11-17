import { Outlet, createRootRoute } from '@tanstack/react-router';

import { TabBar } from '../ui/TabBar.tsx';
import { UpdateButton } from '../ui/UpdateButton.tsx';

export const Route = createRootRoute({
  component: Shell,
});

function Shell() {
  return (
    <div className="shell">
      <Outlet />
      <TabBar />
      <UpdateButton />
    </div>
  );
}
