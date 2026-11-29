import { bindings, defineConfig, exports } from 'cf/config';
import * as entrypoint from './src/worker/index.ts' with { type: 'cf-worker' };

export default defineConfig({
  worker: {
    name: 'colibri',
    domains: ['colibri.hezaerd.com'],
    compatibilityDate: '2026-11-04',
    compatibilityFlags: ['nodejs_compat'],
    entrypoint,
    observability: { enabled: true },
    assets: {
      notFoundHandling: 'single-page-application',
      runWorkerFirst: ['/api/*', '/mcp', '/oauth/*', '/.well-known/*', '/autoriser', '/autoriser/'],
    },
    env: {
      ASSETS: bindings.assets(),
      DB: bindings.d1({ id: '5d0b47fe-aa84-47d3-8a84-3ec946565687', name: 'colibri' }),
      VAPID_PUBLIC_KEY: bindings.secret(),
      VAPID_PRIVATE_KEY: bindings.secret(),
      // Passkey requests and OAuth client registrations per IP and minute. Cozycal already uses
      // namespace 1001 on this account.
      AUTH_LIMIT: bindings.rateLimit({ namespace: '1002', simple: { limit: 20, period: 60 } }),
    },
    exports: {
      Home: exports.durableObject({ storage: 'sqlite' }),
    },
  },
});
