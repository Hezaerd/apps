import { useState } from 'react';

import { AccountError } from './session.ts';

const ERRORS: Record<string, string> = {
  wrong_code: "Ce code n'est pas le bon, ou il a expiré.",
  household_full: 'Cette maison est déjà complète.',
  unknown_passkey: "Cette clé d'accès n'est pas reconnue.",
  owner_only: 'Seule la personne qui a créé la maison peut faire ça.',
  slow_down: 'Trop d’essais. Réessaie dans une minute.',
  invalid_client_or_redirect: "Cet assistant ou son adresse de retour n'est pas reconnu.",
  invalid_request: "La demande d'accès est incomplète ou invalide.",
  invalid_target: "Cette demande d'accès ne concerne pas Colibri.",
};

export function explain(error: unknown): string {
  if (error instanceof AccountError && Object.hasOwn(ERRORS, error.code)) {
    return ERRORS[error.code]!;
  }
  if (error instanceof Error && error.name === 'NotAllowedError') return '';
  return "Ça n'a pas marché. Réessaie dans un instant.";
}

export function useAttempt() {
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  async function attempt(action: () => Promise<void>) {
    setBusy(true);
    setError('');
    try {
      await action();
    } catch (failure) {
      setError(explain(failure));
    } finally {
      setBusy(false);
    }
  }
  return { error, busy, attempt };
}

export function ErrorLine({ error }: { error: string }) {
  if (!error) return null;
  return (
    <p className="error" role="alert">
      {error}
    </p>
  );
}
