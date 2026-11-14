import { cloudflare } from '@cloudflare/vite-plugin';
import { tanstackRouter } from '@tanstack/router-plugin/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';
import { VitePWA } from 'vite-plugin-pwa';

export default defineConfig({
  plugins: [
    tanstackRouter({
      target: 'react',
      autoCodeSplitting: true,
      routesDirectory: 'src/app/routes',
      generatedRouteTree: 'src/app/routeTree.gen.ts',
    }),
    react({ compiler: true }),
    VitePWA({
      registerType: 'prompt',
      includeAssets: ['apple-touch-icon.png'],
      manifest: {
        name: 'Cozycal',
        short_name: 'Cozycal',
        description: 'Mon agenda tout doux.',
        lang: 'fr',
        display: 'standalone',
        orientation: 'any',
        start_url: '/',
        background_color: '#fffaf5',
        theme_color: '#fffaf5',
        icons: [
          { src: 'icon-192.png', sizes: '192x192', type: 'image/png' },
          { src: 'icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any maskable' },
        ],
      },
      workbox: {
        globPatterns: ['**/*.{js,css,html,woff2,png,svg}'],
        navigateFallback: '/index.html',
        navigateFallbackDenylist: [
          /^\/api\//,
          /^\/oauth\//,
          /^\/\.well-known\//,
          /^\/mcp$/,
          /^\/connect$/,
        ],
        importScripts: ['/push-sw.js'],
      },
    }),
    cloudflare(),
  ],
});
