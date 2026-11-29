# Docs

The documentation site for every app in this repository, built with [Astro](https://astro.build)
and [Starlight](https://starlight.astro.build). Its look takes inspiration from the
[DocKit](https://github.com/themefisher/dockit-astro) theme: section tabs under the header, a
sidebar for the current section only, breadcrumbs, and a quiet table of contents.

```sh
bun install      # once, at the root of the repository
cd apps/docs
bun dev          # live preview at http://localhost:4321
bun check        # format check and astro check
bun run build    # static site in dist/, with the search index
```

## Where things are

- `src/content/docs/<section>/*.md`: the pages. `index.mdx` is the landing page.
- `src/sections.ts`: the sidebar. Each top-level group is a section and gets a tab in the header.
  `groupIcons` sets the icon beside each group.
- `src/components/`: overrides of Starlight's `Header`, `Sidebar`, `PageTitle` and `Hero`, and the
  landing page's `Section`, `Grid` and `AppCard`.
- `src/styles/theme.css`: colors for dark and light, and the restyled Starlight parts.

`astro check` doesn't run on TypeScript 7 yet, so this app pins TypeScript 6.
