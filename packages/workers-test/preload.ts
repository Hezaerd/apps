import { plugin } from 'bun';

/**
 * Preload for `bun test` in a Worker app. Tests import Durable Object modules directly, which
 * pull in two things only Cloudflare's build knows: the `cloudflare:workers` runtime module, and
 * Drizzle's `.sql` migrations, which Wrangler bundles as text.
 */
plugin({
  name: 'workers-test',
  setup(build) {
    // Enough of DurableObject for tests that construct one with a fake `ctx` and `env`.
    build.module('cloudflare:workers', () => ({
      contents:
        'export class DurableObject { constructor(ctx, env) { this.ctx = ctx; this.env = env; } }',
      loader: 'js',
    }));
    build.onLoad({ filter: /\.sql$/ }, async ({ path }) => ({
      contents: `export default ${JSON.stringify(await Bun.file(path).text())};`,
      loader: 'js',
    }));
  },
});
