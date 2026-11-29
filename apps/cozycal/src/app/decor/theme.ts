import { useEffect } from 'react';

import type { Theme } from '../data/db.ts';
import { usePrefs } from '../data/prefs.ts';
import type { Prefs } from '../data/prefs.ts';

export const THEME_LABEL: Record<Theme, string> = {
  rose: 'Rose',
  lavande: 'Lavande',
  menthe: 'Menthe',
  peche: 'Pêche',
  ciel: 'Ciel',
};

type Look = Pick<Prefs, 'theme' | 'font' | 'handTitles'>;

// A copy outside the database, so the right look is there before the first paint.
const LOOK_KEY = 'cozycal.look';

function syncThemeColor(): void {
  document
    .querySelector('meta[name="theme-color"]')
    ?.setAttribute('content', getComputedStyle(document.documentElement).backgroundColor);
}

/** Keeps the status bar the colour of the page behind it. Call once at startup. */
export function followPageColor(): void {
  const root = document.documentElement;
  root.addEventListener('transitionend', (event) => {
    if (event.target === root && event.propertyName === 'background-color') syncThemeColor();
  });
  syncThemeColor();
}

function show(look: Look): void {
  const root = document.documentElement;
  root.dataset.theme = look.theme;
  root.dataset.font = look.font;
  root.dataset.titles = look.handTitles ? 'hand' : 'plain';
}

/** Call once before rendering, to avoid a flash of the default colours and font. */
export function showRememberedLook(): void {
  try {
    const remembered = JSON.parse(localStorage.getItem(LOOK_KEY) ?? 'null') as Look | null;
    if (remembered) show(remembered);
  } catch {
    // Nothing usable remembered: the defaults show until the database is read.
  }
}

/** Keeps the page in step with the user's choices, including ones made on another device. */
export function useShowLook(): void {
  const { theme, font, handTitles, ready } = usePrefs();
  useEffect(() => {
    if (!ready) return;
    const look = { theme, font, handTitles };
    show(look);
    localStorage.setItem(LOOK_KEY, JSON.stringify(look));
  }, [theme, font, handTitles, ready]);
}
