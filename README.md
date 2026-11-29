# apps

Everything I build, in one place: small, fast Windows tools written in Rust with
[Rune](https://github.com/anomalyco/rune), and installable web apps on Cloudflare Workers.

| App | What it does | Get it |
| --- | --- | --- |
| [Aperture](apps/aperture) | Screenshots, annotations, GIF and MP4 recording, and text copying from the screen | [Microsoft Store](https://apps.microsoft.com/detail/9PGSC4JFQMQS) · [Releases](https://github.com/Hezaerd/apps/releases?q=aperture&expanded=true) |
| [Tide](apps/tide) | A tray volume mixer with one slider per app | [Releases](https://github.com/Hezaerd/apps/releases?q=tide&expanded=true) |
| [Cozycal](apps/cozycal) | A cozy, local-first study agenda | Web app |
| [Colibri](apps/colibri) | A shared chore planner for the family | [colibri.hezaerd.com](https://colibri.hezaerd.com) |

Shared code:

- [`winshell`](crates/winshell) (Rust): start with Windows, and taskbar theme and DPI, for tray apps.
- [`@hezaerd/sync`](packages/sync) (TypeScript): last-write-wins sync between on-device collections and a
  Durable Object, both halves, model-checked with TLA+. Used by Colibri and Cozycal; see its README to add it to an app.
- [`@hezaerd/workers-test`](packages/workers-test) (TypeScript): lets `bun test` import Worker modules.

The documentation site for every app is in [`apps/docs`](apps/docs), built with Astro and Starlight
and served at [apps.hezaerd.com](https://apps.hezaerd.com).

## Layout

```
Cargo.toml            Rust workspace: Rune's rev, its [patch.crates-io] block, shared dependencies
rust-toolchain.toml   one Rust toolchain for everything
package.json          JavaScript workspace (Bun), with one bun.lock for every web app and package
apps/<name>/          one folder per app, native or web, with its own README, assets and scripts
crates/<name>/        Rust shared between apps
packages/<name>/      TypeScript shared between web apps
```

A new Rust app goes in `apps/` and in the `members` list of the root `Cargo.toml`. A new web app
goes in `apps/` and in `workspaces` in the root `package.json`.

Rune is pinned once, in the root `Cargo.toml`. When you bump it, change the `rune` and `rune-kit`
entries and every line of `[patch.crates-io]` together, then check every app.

## Build

The Rust apps build on Windows with the MSVC toolchain. `rust-toolchain.toml` pins the version.

```powershell
cargo build --release -p tide
```

Binaries land in `target/release/` at the root. Some apps need a setup step first, such as
Aperture's text recognition models; see each app's README or CONTRIBUTING guide.

The web apps use Bun 1.4.5 to install, test, type check and format, and Node 24 underneath
Cloudflare's `cf` CLI, which builds and deploys and doesn't run on Bun. Install once at the root,
then work inside the app:

```sh
bun install
cd apps/colibri
bun dev          # local app and Worker
bun check        # lint, format check, typecheck and tests, as CI runs them
bun run build    # production build (not `bun build`, which is Bun's own bundler)
```

## Releases and deploys

Each app is versioned on its own and released by pushing a tag named after it, such as
`aperture-v1.0.2` or `tide-v0.3.0`. The tag must match the version in that app's `Cargo.toml`.

The web apps deploy from `master`. Each deploys only when its repository variable is `true`
(`COZYCAL_DEPLOY`, `COLIBRI_DEPLOY`, `DOCS_DEPLOY`), using the `CLOUDFLARE_ACCOUNT_ID` and `CLOUDFLARE_API_TOKEN`
secrets.

## License

[MIT](LICENSE)
