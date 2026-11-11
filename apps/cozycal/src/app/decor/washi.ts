/** Washi tapes are drawn with CSS alone, so they stay sharp at any size and need no image. */
export interface Washi {
  name: string;
  label: string;
  background: string;
}

const stripes = (a: string, b: string) =>
  `repeating-linear-gradient(45deg, ${a} 0 7px, ${b} 7px 14px)`;

const dots = (base: string, dot: string) =>
  `radial-gradient(circle, ${dot} 2.6px, transparent 3.1px) 0 0 / 13px 13px, ${base}`;

const gingham = (base: string, check: string) =>
  `linear-gradient(90deg, ${check} 50%, transparent 50%) 0 0 / 14px 14px, ` +
  `linear-gradient(${check} 50%, transparent 50%) 0 0 / 14px 14px, ${base}`;

export const WASHI: Washi[] = [
  { name: 'rose-stripes', label: 'Rayures roses', background: stripes('#fbd3e2', '#fff5f8') },
  { name: 'lilac-dots', label: 'Pois lilas', background: dots('#e3d6f7', '#ffffff') },
  { name: 'mint-gingham', label: 'Vichy menthe', background: gingham('#e9f7ef', '#b7e0c2aa') },
  { name: 'butter-stripes', label: 'Rayures jaunes', background: stripes('#fbeec2', '#fffbea') },
  { name: 'sky-dots', label: 'Pois bleus', background: dots('#d3e8f8', '#ffffff') },
  { name: 'peach-gingham', label: 'Vichy pêche', background: gingham('#fff1e8', '#fbc8a8aa') },
  { name: 'rose-dots', label: 'Pois roses', background: dots('#f9a8c4', '#fff5f8') },
  { name: 'lilac-plain', label: 'Lilas uni', background: '#d9c8f3' },
  { name: 'mint-plain', label: 'Menthe uni', background: '#bfe5cd' },
  { name: 'kraft', label: 'Kraft', background: stripes('#e8d3b8', '#e2caab') },
];

const byName = new Map(WASHI.map((tape) => [tape.name, tape]));

export const washi = (name: string): Washi | undefined => byName.get(name);
