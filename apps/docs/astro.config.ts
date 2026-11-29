import starlight from '@astrojs/starlight';
import { defineConfig, passthroughImageService } from 'astro/config';
import { sidebar } from './src/sections.ts';

export default defineConfig({
  // Plain copies, so the build needs no native image tooling.
  image: { service: passthroughImageService() },
  integrations: [
    starlight({
      title: 'Hezaerd Apps',
      description:
        'Guides for Aperture, Tide, Cozycal and Colibri, and for the repository they live in.',
      logo: { src: './src/assets/logo.svg', alt: 'Hezaerd Apps' },
      favicon: '/favicon.svg',
      social: [{ icon: 'github', label: 'GitHub', href: 'https://github.com/Hezaerd/apps' }],
      editLink: { baseUrl: 'https://github.com/Hezaerd/apps/edit/main/apps/docs/' },
      lastUpdated: true,
      customCss: ['@fontsource-variable/inter', './src/styles/theme.css'],
      sidebar,
      components: {
        Header: './src/components/Header.astro',
        Hero: './src/components/Hero.astro',
        PageTitle: './src/components/PageTitle.astro',
        Sidebar: './src/components/Sidebar.astro',
      },
    }),
  ],
});
