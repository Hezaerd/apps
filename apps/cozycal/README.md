# Cozycal

A cozy, local-first study agenda. Installable web app for iPad and iPhone, served from Cloudflare
Workers.

## Commands

| Command       | What it does                                                 |
| ------------- | ------------------------------------------------------------ |
| `pnpm dev`    | Local dev server (app and Worker) at `http://localhost:5173` |
| `pnpm build`  | Production build into `.cloudflare/output`                   |
| `pnpm deploy` | Deploy to Cloudflare                                         |
| `pnpm check`  | Lint, format check and typecheck                             |

## Layout

- `src/app` — the React app. Routes are files in `src/app/routes` (TanStack Router); data lives in
  TanStack DB collections in `src/app/data`, stored on the device in IndexedDB.
- `src/worker` — the Worker. It serves `/api/*`; everything else is the static app. `Notebook` is the
  Durable Object that devices will sync against.
- `cloudflare.config.ts` — Worker name, static assets and Durable Object declaration, read by `cf`.

## Notes

- UI copy is French. Reading text uses Lexend; Caveat is for titles only.
- `oxc-transform-react` (the native React Compiler) is pinned below 0.157 because
  `@vitejs/plugin-react` 6.3 requires that range.
