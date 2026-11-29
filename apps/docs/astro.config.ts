import starlight from '@astrojs/starlight';
import { defineConfig, passthroughImageService } from 'astro/config';
import { sidebar } from './src/sections.ts';

export default defineConfig({
  site: 'https://apps.hezaerd.com',
  // Fetch a page when a link is hovered, so most navigations are already loaded.
  prefetch: { prefetchAll: true, defaultStrategy: 'hover' },
  // Plain copies, so the build needs no native image tooling.
  image: { service: passthroughImageService() },
  integrations: [
    starlight({
      title: 'Hezaerd Apps',
      description:
        'Guides for Aperture, Tide, Cozycal and Colibri, and for the repository they live in.',
      logo: { src: './src/assets/logo.svg', alt: '' },
      favicon: '/favicon.svg',
      social: [{ icon: 'github', label: 'GitHub', href: 'https://github.com/Hezaerd/apps' }],
      editLink: { baseUrl: 'https://github.com/Hezaerd/apps/edit/master/apps/docs/' },
      lastUpdated: true,
      customCss: ['./src/styles/fonts.css', './src/styles/theme.css'],
      sidebar,
      expressiveCode: {
        themes: ['min-dark', 'min-light'],
        styleOverrides: { borderRadius: '0.5rem', borderColor: 'var(--sl-color-hairline-light)' },
      },
      components: {
        Head: './src/components/Head.astro',
        Header: './src/components/Header.astro',
        Hero: './src/components/Hero.astro',
        PageTitle: './src/components/PageTitle.astro',
        Sidebar: './src/components/Sidebar.astro',
        TableOfContents: './src/components/TableOfContents.astro',
        MobileTableOfContents: './src/components/MobileTableOfContents.astro',
      },
    }),
  ],
});
