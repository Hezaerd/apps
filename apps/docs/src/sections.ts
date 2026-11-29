import type { StarlightUserConfig } from '@astrojs/starlight/types';

/**
 * Each top-level group is one section of the site. The header shows the sections as tabs, and the
 * sidebar shows only the entries of the section you are in.
 */
export const sidebar = [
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
    ],
  },
  {
    label: 'Tide',
    items: [{ label: 'Start here', items: ['tide/introduction', 'tide/install'] }],
  },
  {
    label: 'Cozycal',
    items: [
      { label: 'Start here', items: ['cozycal/introduction'] },
      { label: 'Integrations', items: ['cozycal/assistants'] },
    ],
  },
  {
    label: 'Colibri',
    items: [{ label: 'Start here', items: ['colibri/introduction'] }],
  },
] satisfies StarlightUserConfig['sidebar'];

/** The icon beside each sidebar group, by label. Names are Starlight's built-in icons. */
export const groupIcons: Record<string, string> = {
  'Start here': 'rocket',
  Guides: 'open-book',
  Integrations: 'puzzle',
};
