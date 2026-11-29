import { Link } from '@tanstack/react-router';
import type { ReactNode } from 'react';

import { monthId, weekId } from '../lib/dates.ts';
import type { IsoDate } from '../lib/dates.ts';

export type View = 'day' | 'week' | 'month';

interface PageHeadProps {
  view: View;
  /** The day the other views open on when the user switches. */
  anchor: IsoDate;
  kicker: ReactNode;
  title: string;
  /** Links to the previous and next page of the same kind. */
  prev: ReactNode;
  next: ReactNode;
}

export function PageHead({ view, anchor, kicker, title, prev, next }: PageHeadProps) {
  return (
    <header className="page-head">
      <div className="page-head-row">
        {prev}
        <div className="page-head-text">
          <p className="page-kicker">{kicker}</p>
          <h1 className="page-title">{title}</h1>
        </div>
        {next}
      </div>
      <nav className="view-switch" aria-label="Vue">
        <Link
          className="view-tab"
          to="/day/$date"
          params={{ date: anchor }}
          aria-current={view === 'day' ? 'page' : undefined}
        >
          Jour
        </Link>
        <Link
          className="view-tab"
          to="/week/$week"
          params={{ week: weekId(anchor) }}
          aria-current={view === 'week' ? 'page' : undefined}
        >
          Semaine
        </Link>
        <Link
          className="view-tab"
          to="/month/$month"
          params={{ month: monthId(anchor) }}
          aria-current={view === 'month' ? 'page' : undefined}
        >
          Mois
        </Link>
        <Link className="view-tab view-tab-quiet" to="/account">
          Réglages
        </Link>
      </nav>
    </header>
  );
}
