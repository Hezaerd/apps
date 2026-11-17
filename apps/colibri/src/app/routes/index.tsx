import { createFileRoute } from '@tanstack/react-router';

export const Route = createFileRoute('/')({ component: Home });

function Home() {
  return (
    <>
      <main className="home">
        <h1>Colibri</h1>
        <p>Qui fait quoi à la maison.</p>
      </main>
      <nav className="tabbar" aria-label="Navigation principale">
        <span className="tab on" aria-current="page">
          <span aria-hidden="true">☀️</span>Aujourd'hui
        </span>
        <span className="tab">
          <span aria-hidden="true">🗓️</span>Semaine
        </span>
        <span className="tab">
          <span aria-hidden="true">📋</span>Corvées
        </span>
        <span className="tab">
          <span aria-hidden="true">⚙️</span>Réglages
        </span>
      </nav>
    </>
  );
}
