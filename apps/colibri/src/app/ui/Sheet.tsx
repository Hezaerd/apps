import { Drawer } from '@base-ui/react/drawer';
import { useSyncExternalStore } from 'react';
import type { ReactNode } from 'react';

const phoneLayout = window.matchMedia('(width < 640px)');

function subscribePhoneLayout(onChange: () => void) {
  phoneLayout.addEventListener('change', onChange);
  return () => phoneLayout.removeEventListener('change', onChange);
}

export function Sheet({
  open,
  onClose,
  children,
}: {
  open: boolean;
  onClose: () => void;
  children: ReactNode;
}) {
  const isSheet = useSyncExternalStore(subscribePhoneLayout, () => phoneLayout.matches);
  return (
    <Drawer.Root
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      <Drawer.Portal>
        <Drawer.Backdrop className="sheet-backdrop" data-sheet={isSheet || undefined} />
        <Drawer.Viewport data-base-ui-swipe-ignore={isSheet ? undefined : ''}>
          <Drawer.Popup className="sheet" data-sheet={isSheet || undefined}>
            <div className="sheet-grabber" aria-hidden="true">
              <span />
            </div>
            {children}
          </Drawer.Popup>
        </Drawer.Viewport>
      </Drawer.Portal>
    </Drawer.Root>
  );
}

export const SheetTitle = Drawer.Title;
export const SheetClose = Drawer.Close;
