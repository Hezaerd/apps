---
title: Introduction
description: Everything Hezaerd builds, in one place.
---

The [apps repository](https://github.com/Hezaerd/apps) holds small, fast Windows tools written in
Rust with [Rune](https://github.com/anomalyco/rune), and installable web apps on Cloudflare Workers.

## The apps

| App                                 | What it does                                                                      | Get it                                                                                                                                            |
| ----------------------------------- | --------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| [Aperture](/aperture/introduction/) | Screenshots, annotations, GIF and MP4 recording, and text copying from the screen | [Microsoft Store](https://apps.microsoft.com/detail/9PGSC4JFQMQS) · [Releases](https://github.com/Hezaerd/apps/releases?q=aperture&expanded=true) |
| [Tide](/tide/introduction/)         | A tray volume mixer with one slider per app                                       | [Releases](https://github.com/Hezaerd/apps/releases?q=tide&expanded=true)                                                                         |
| [Cozycal](/cozycal/introduction/)   | A cozy, local-first study agenda                                                  | Web app                                                                                                                                           |
| [Colibri](/colibri/introduction/)   | A shared chore planner for the family                                             | [colibri.hezaerd.com](https://colibri.hezaerd.com)                                                                                                |

## Shared code

- [`winshell`](https://github.com/Hezaerd/apps/tree/master/crates/winshell) (Rust): start with
  Windows, and taskbar theme and DPI, for tray apps.
- `packages/` (TypeScript): code shared between the web apps.

## About these docs

This site lives in `apps/docs` and is built with [Astro](https://astro.build) and
[Starlight](https://starlight.astro.build). Each page has an edit link at the bottom.
