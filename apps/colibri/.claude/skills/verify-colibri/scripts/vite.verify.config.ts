/**
 * Verification scaffolding: the project's Vite config with the Cloudflare plugin's state and
 * `.dev.vars` moved into one run directory, so a verification instance never reads or writes the
 * checkout's `.cloudflare/state` or `.dev.vars`. `colibri-verify.mjs up` sets COLIBRI_VERIFY_RUN.
 */
import { cloudflare } from '@cloudflare/vite-plugin';
import path from 'node:path';
import type { PluginOption } from 'vite';

import project from '../../../../vite.config.ts';

const runDir = process.env.COLIBRI_VERIFY_RUN;
if (!runDir) throw new Error('COLIBRI_VERIFY_RUN is not set. Start with colibri-verify.mjs up.');

const plugins = [project.plugins ?? []].flat(Infinity as 1) as PluginOption[];
const kept = plugins.filter(
  (plugin) =>
    !(
      plugin &&
      typeof plugin === 'object' &&
      'name' in plugin &&
      plugin.name.startsWith('vite-plugin-cloudflare')
    ),
);
if (kept.length === plugins.length) {
  throw new Error('No vite-plugin-cloudflare plugin found to replace; the run would share state.');
}

export default {
  ...project,
  envDir: runDir,
  plugins: [...kept, cloudflare({ persistState: { path: path.join(runDir, 'state') } })],
};
