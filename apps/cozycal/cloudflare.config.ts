import { bindings, defineConfig, exports } from 'cf/config';
import * as entrypoint from './src/worker/index.ts' with { type: 'cf-worker' };

export default defineConfig({
  worker: {
    name: 'cozycal',
    domains: ['cozycal.hezaerd.com'],
    compatibilityDate: '2026-11-04',
    compatibilityFlags: ['nodejs_compat'],
    entrypoint,
    observability: { enabled: true },
    assets: {
      notFoundHandling: 'single-page-application',
      runWorkerFirst: ['/api/*', '/mcp', '/oauth/*', '/.well-known/oauth-*', '/connect'],
    },
    env: {
      ASSETS: bindings.assets(),
      DB: bindings.d1({ id: 'c6a69df7-2e34-489a-a349-1f33a0c38332', name: 'cozycal' }),
      IMAGES: bindings.r2({ name: 'cozycal' }),
      SETUP_CODE: bindings.secret(),
      VAPID_PUBLIC_KEY: bindings.secret(),
      VAPID_PRIVATE_KEY: bindings.secret(),
      ANTHROPIC_API_KEY: bindings.secret(),
      // Registration and token requests per IP and minute.
      OAUTH_LIMIT: bindings.rateLimit({ namespace: '1001', simple: { limit: 20, period: 60 } }),
    },
    exports: {
      Notebook: exports.durableObject({ storage: 'sqlite' }),
    },
  },
});
