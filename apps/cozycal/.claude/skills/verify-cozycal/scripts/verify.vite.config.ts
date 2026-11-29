// Verification scaffolding: the project's own Vite config, with the Cloudflare plugin's local
// state (D1, Durable Objects, R2) moved to COZYCAL_VERIFY_STATE so a verification run never
// touches the developer's `.cloudflare/state`. Started by cozycal-verify.mjs; not for daily use.
import { cloudflare } from '@cloudflare/vite-plugin';
import type { PluginOption, UserConfig } from 'vite';

import base from '../../../../vite.config.ts';

const state = process.env.COZYCAL_VERIFY_STATE;
if (!state) throw new Error('COZYCAL_VERIFY_STATE is not set; start through cozycal-verify.mjs');

const isCloudflare = (plugin: PluginOption): boolean =>
  Array.isArray(plugin)
    ? plugin.some(isCloudflare)
    : !!plugin &&
      typeof plugin === 'object' &&
      'name' in plugin &&
      String(plugin.name).startsWith('vite-plugin-cloudflare');

const config = base as UserConfig;
const plugins = (config.plugins ?? []).filter((plugin) => !isCloudflare(plugin));
if (plugins.length === (config.plugins ?? []).length) {
  throw new Error('Cloudflare plugin not found in vite.config.ts; update verify.vite.config.ts');
}

export default {
  ...config,
  plugins: [...plugins, cloudflare({ persistState: { path: state } })],
} satisfies UserConfig;
