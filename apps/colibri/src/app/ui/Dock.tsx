import { Link } from '@tanstack/react-router';

const TABS = [
  { to: '/', label: "Aujourd'hui" },
  { to: '/semaine', label: 'Semaine' },
  { to: '/corvees', label: 'Corvées' },
] as const;

export function Dock() {
  return (
    <nav className="dock" aria-label="Navigation principale">
      {TABS.map((tab) => (
        <Link
          key={tab.to}
          to={tab.to}
          activeOptions={{ exact: true }}
          activeProps={{ className: 'on', 'aria-current': 'page' }}
        >
          {tab.label}
        </Link>
      ))}
    </nav>
  );
}
