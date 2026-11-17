import { useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';

export interface ToastAction {
  label: string;
  run: () => void;
}

interface ToastState {
  title: string;
  body: string;
  action?: ToastAction;
  visible: boolean;
}

const SHOWN_MS = 2600;
const SHOWN_WITH_ACTION_MS = 5000;

let toast: ToastState = { title: '', body: '', visible: false };
let timer: ReturnType<typeof setTimeout> | undefined;
const listeners = new Set<() => void>();

function set(next: ToastState): void {
  toast = next;
  for (const listener of listeners) listener();
}

// The text stays while the toast slides away.
function hide(): void {
  clearTimeout(timer);
  set({ ...toast, visible: false });
}

export function showToast(title: string, body: string, action?: ToastAction): void {
  clearTimeout(timer);
  set({ title, body, action, visible: true });
  timer = setTimeout(hide, action ? SHOWN_WITH_ACTION_MS : SHOWN_MS);
}

/** Lives on `body`, above the sheet, so it stays visible and announced while a sheet is open. */
export function Toaster() {
  const { title, body, action, visible } = useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => toast,
  );
  return createPortal(
    <output className={visible ? 'toast on' : 'toast'}>
      <span className="toast-text">
        <b>{title}</b>
        {body}
      </span>
      {action && (
        <button
          type="button"
          className="text-button toast-action"
          inert={!visible}
          onClick={() => {
            hide();
            action.run();
          }}
        >
          {action.label}
        </button>
      )}
    </output>,
    document.body,
  );
}
