import { useEffect } from 'react';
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
        registration.update().catch(() => {});
      });
    },
  });

  // Leaving the app is when a reload goes unnoticed, the way native apps update.
  useEffect(() => {
    if (!needRefresh) return;
    const install = () => {
      if (document.visibilityState === 'hidden') void updateServiceWorker(true);
    };
    document.addEventListener('visibilitychange', install);
    return () => document.removeEventListener('visibilitychange', install);
  }, [needRefresh, updateServiceWorker]);

  if (!needRefresh) return null;
  return (
    <button type="button" className="update" onClick={() => void updateServiceWorker(true)}>
      <span className="update-title">Nouvelle version</span>
      <span className="update-hint">Toucher pour mettre à jour</span>
    </button>
  );
}
