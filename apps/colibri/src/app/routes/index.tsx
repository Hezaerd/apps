import { createFileRoute } from '@tanstack/react-router';

export const Route = createFileRoute('/')({ component: Home });

function Home() {
  return (
    <main className="home">
      <h1>Colibri</h1>
      <p>Qui fait quoi à la maison.</p>
    </main>
  );
}
