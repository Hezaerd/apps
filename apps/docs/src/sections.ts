import type { StarlightUserConfig } from '@astrojs/starlight/types';

/**
 * Each top-level group is one section of the site. The header shows the sections as tabs, and the
 * sidebar shows only the entries of the section you are in.
 */
export const sidebar = [
  {
    label: 'Repository',
    items: [
      {
        label: 'Start here',
        items: ['repository/introduction', 'repository/layout'],
      },
      {
        label: 'Working in it',
        items: ['repository/build', 'repository/releases'],
      },
    ],
  },
  {
    label: 'Aperture',
    items: [
      {
        label: 'Start here',
        items: ['aperture/introduction', 'aperture/install'],
      },
      {
        label: 'Guides',
        items: [
          'aperture/capture',
          'aperture/shortcuts',
          'aperture/recording',
          'aperture/files-and-logs',
        ],
      },
      { label: 'Contribute', items: ['aperture/contributing'] },
    ],
  },
  {
    label: 'Tide',
    items: [{ label: 'Start here', items: ['tide/introduction', 'tide/install', 'tide/build'] }],
  },
  {
    label: 'Cozycal',
    items: [
      { label: 'Start here', items: ['cozycal/introduction'] },
      {
        label: 'Develop',
        items: ['cozycal/commands', 'cozycal/layout', 'cozycal/deploys'],
      },
      { label: 'Integrations', items: ['cozycal/assistants'] },
    ],
  },
  {
    label: 'Colibri',
    items: [{ label: 'Start here', items: ['colibri/introduction', 'colibri/develop'] }],
  },
] satisfies StarlightUserConfig['sidebar'];

/** The icon beside each sidebar group, by label. Names are Starlight's built-in icons. */
export const groupIcons: Record<string, string> = {
  'Start here': 'rocket',
  'Working in it': 'setting',
  Guides: 'open-book',
  Contribute: 'github',
  Develop: 'laptop',
  Integrations: 'puzzle',
};
