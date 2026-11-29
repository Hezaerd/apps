import { useRegisterSW } from 'virtual:pwa-register/react';

export function UpdateButton() {
  const {
    needRefresh: [needRefresh],
    updateServiceWorker,
  } = useRegisterSW({
    onRegisteredSW(_url, registration) {
      if (!registration) return;
      // A home screen app on iOS resumes without reloading, so the browser never checks for a
      // new worker on its own. Coming back to the app is when the user would see one.
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState !== 'visible') return;
        // Offline is fine. The next resume checks again.
        registration.update().catch(() => {});
      });
    },
  });

  if (!needRefresh) return null;
  return (
    <button type="button" className="update" onClick={() => void updateServiceWorker(true)}>
      <span className="update-title">Nouvelle version</span>
      <span className="update-hint">Toucher pour mettre à jour</span>
    </button>
  );
}
