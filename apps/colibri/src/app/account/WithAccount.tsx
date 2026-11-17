import { Link } from '@tanstack/react-router';
import { Fragment } from 'react';
import type { ReactNode } from 'react';

import type { HomeData } from '../data/db.ts';
import { useAccount } from './session.ts';

/**
 * Renders a screen for the signed-in member, keyed by account so nothing from one member's
 * collections carries over to the next. Signed out, it points to Réglages instead.
 */
export function WithAccount({
  children,
}: {
  children: (account: { userId: string; data: HomeData }) => ReactNode;
}) {
  const account = useAccount();
  if (account.status === 'signed-in') {
    return <Fragment key={account.userId}>{children(account)}</Fragment>;
  }
  if (account.status === 'unknown') return null;
  return (
    <main className="page">
      <header className="title">
        <h1>Bienvenue</h1>
      </header>
      <div className="prose">
        <p>Colibri partage les corvées de la maison, à tour de rôle.</p>
        <p className="soft">
          Crée la maison de ta famille, rejoins-la avec un code d'invitation, ou connecte-toi pour
          voir tes corvées.
        </p>
      </div>
      <Link to="/reglages" className="primary">
        Créer mon compte ou me connecter
      </Link>
    </main>
  );
}
