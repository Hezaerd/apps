import { Link } from '@tanstack/react-router';

export function TabBar() {
  return (
    <nav className="tabbar" aria-label="Navigation principale">
      <Link
        to="/"
        className="tab"
        activeOptions={{ exact: true }}
        activeProps={{ className: 'on' }}
      >
        <span aria-hidden="true">☀️</span>Aujourd'hui
      </Link>
      <span className="tab">
        <span aria-hidden="true">🗓️</span>Semaine
      </span>
      <span className="tab">
        <span aria-hidden="true">📋</span>Corvées
      </span>
      <Link to="/reglages" className="tab" activeProps={{ className: 'on' }}>
        <span aria-hidden="true">⚙️</span>Réglages
      </Link>
    </nav>
  );
}
