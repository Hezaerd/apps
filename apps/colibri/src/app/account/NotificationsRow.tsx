import { useEffect, useState } from 'react';

import { disableNotifications, enableNotifications, notificationState } from './notifications.ts';
import type { NotificationState } from './notifications.ts';

const HINTS: Record<NotificationState | 'loading' | 'failed', string> = {
  unsupported: 'Pas possible sur cet appareil.',
  'needs-install':
    "Ajoute d'abord Colibri à ton écran d'accueil : bouton Partager, puis « Sur l'écran d'accueil ».",
  blocked: 'Bloquées. Autorise-les dans les Réglages de ton appareil.',
  off: "À l'heure de tes corvées, et quand quelqu'un te relance.",
  on: 'Activées sur cet appareil.',
  loading: 'Un instant…',
  failed: "Ça n'a pas marché. Réessaie dans un instant.",
};

export function NotificationsRow({ userId }: { userId: string }) {
  const [state, setState] = useState<NotificationState | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let current = true;
    void notificationState(userId).then((next) => {
      if (current) setState(next);
    });
    return () => {
      current = false;
    };
  }, [userId]);

  function run(action: (userId: string) => Promise<NotificationState>) {
    setBusy(true);
    setFailed(false);
    action(userId)
      .then(setState)
      .catch(() => setFailed(true))
      .finally(() => setBusy(false));
  }

  return (
    <div className="panel setting" data-state={state ?? 'loading'}>
      <span className="grow">
        <span className="t">Notifications sur cet appareil</span>
        <span className="m" role={failed ? 'alert' : undefined}>
          {HINTS[failed ? 'failed' : (state ?? 'loading')]}
        </span>
      </span>
      {state === 'off' && (
        <button
          type="button"
          className="setting-button"
          disabled={busy}
          onClick={() => run(enableNotifications)}
        >
          Activer
        </button>
      )}
      {state === 'on' && (
        <button
          type="button"
          className="setting-button soft"
          disabled={busy}
          onClick={() => run(disableNotifications)}
        >
          Désactiver
        </button>
      )}
    </div>
  );
}
