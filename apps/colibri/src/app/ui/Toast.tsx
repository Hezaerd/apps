import { useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';

interface ToastState {
  title: string;
  body: string;
  visible: boolean;
}

const SHOWN_MS = 2600;

let toast: ToastState = { title: '', body: '', visible: false };
let timer: ReturnType<typeof setTimeout> | undefined;
const listeners = new Set<() => void>();

function set(next: ToastState): void {
  toast = next;
  for (const listener of listeners) listener();
}

export function showToast(title: string, body: string): void {
  clearTimeout(timer);
  set({ title, body, visible: true });
  // The text stays while the toast slides away.
  timer = setTimeout(() => set({ ...toast, visible: false }), SHOWN_MS);
}

/** Lives on `body`, above the sheet, so it stays visible and announced while a sheet is open. */
export function Toaster() {
  const { title, body, visible } = useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => toast,
  );
  return createPortal(
    <output className={visible ? 'toast on' : 'toast'}>
      <span className="toast-icon hand" aria-hidden="true">
        C
      </span>
      <span>
        <b>{title}</b>
        {body}
      </span>
    </output>,
    document.body,
  );
}
