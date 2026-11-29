---
title: Releases and deploys
description: Tags per app, and deploys from master.
---

## Windows apps

Each app is versioned on its own and released by pushing a tag named after it, such as
`aperture-v1.0.2` or `tide-v0.3.0`. The tag must match the version in that app's `Cargo.toml`.

## Web apps

The web apps deploy from `master`. Each deploys only when its repository variable is `true`
(`COZYCAL_DEPLOY`, `COLIBRI_DEPLOY`), using the `CLOUDFLARE_ACCOUNT_ID` and `CLOUDFLARE_API_TOKEN`
secrets.
