---
title: Develop
description: Run, check and design Colibri.
---

Install once at the root of the repository, then work in `apps/colibri`:

```sh
bun install
cd apps/colibri
bun dev          # local app and Worker
bun check        # lint, format check, typecheck and tests, as CI runs them
bun run build    # production build
```

## Design

`design/roster.html` is the mockup the app follows, in light and dark. Open it in a browser.
`design/icon.svg` is the source of the app icons in `public/`.

## Deploys

`.github/workflows/colibri.yml` checks and builds every pull request that touches Colibri or a
shared package. On a push to `master`, it deploys when the repository variable `COLIBRI_DEPLOY` is
`true`.
