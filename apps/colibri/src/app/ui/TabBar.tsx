import { Link } from '@tanstack/react-router';

const TABS = [
  { to: '/', emoji: '☀️', label: "Aujourd'hui" },
  { to: '/semaine', emoji: '🗓️', label: 'Semaine' },
  { to: '/corvees', emoji: '📋', label: 'Corvées' },
  { to: '/reglages', emoji: '⚙️', label: 'Réglages' },
] as const;

export function TabBar() {
  return (
    <nav className="tabbar" aria-label="Navigation principale">
      {TABS.map((tab) => (
        <Link
          key={tab.to}
          to={tab.to}
          className="tab"
          activeOptions={{ exact: true }}
          activeProps={{ className: 'on', 'aria-current': 'page' }}
        >
          <span aria-hidden="true">{tab.emoji}</span>
          {tab.label}
        </Link>
      ))}
    </nav>
  );
}
