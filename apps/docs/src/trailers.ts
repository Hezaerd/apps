import type { ImageMetadata } from 'astro';
import aperture from './assets/apps/aperture.svg';

/** A short film of an app. The files live in `public/media/`. */
export interface Trailer {
  /** Unique id, used by `<Trailer id="…" />`. */
  id: string;
  /** The app it shows, as named in the sidebar. */
  app: string;
  icon?: ImageMetadata;
  /** One line under the app name on the landing page. */
  description: string;
  /** Where "Read the docs" points. */
  href: string;
  /** Length as m:ss, shown on the play button. */
  duration: string;
  /** Intrinsic size, so the player reserves its box before anything loads. */
  width: number;
  height: number;
  poster: string;
  /** Best first: the browser plays the first one it supports. */
  sources: { src: string; type: string }[];
}

/** In the order the landing page shows them. */
export const trailers: Trailer[] = [
  {
    id: 'aperture',
    app: 'Aperture',
    icon: aperture,
    description: 'Capture, mark up, record and copy the text on your screen.',
    href: '/aperture/introduction/',
    duration: '0:32',
    width: 1920,
    height: 1080,
    poster: '/media/aperture-trailer-poster.webp',
    sources: [
      { src: '/media/aperture-trailer.webm', type: 'video/webm; codecs="av01.0.09M.08, opus"' },
      { src: '/media/aperture-trailer.mp4', type: 'video/mp4' },
    ],
  },
];

export function getTrailer(id: string): Trailer {
  const trailer = trailers.find((t) => t.id === id);
  if (!trailer) throw new Error(`No trailer with id "${id}" in src/trailers.ts`);
  return trailer;
}
