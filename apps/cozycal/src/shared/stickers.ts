/**
 * How a Cozycal sticker is drawn. Every sticker is a few SVG shapes in a 100 by 100 square, put
 * inside one shared frame that gives the soft outline. The starter set and the stickers the user asks
 * for go through the same frame, so they look like one sheet.
 */

export const INK = '#7a5563';
const BLUSH = '#f7a8c4';

export interface StickerDrawing {
  /** One or two French words. */
  label: string;
  /** The shapes, without the frame and without the face. */
  body: string;
  /** Where the shared face goes: the point midway between its eyes. Null for no face. */
  face: { cx: number; cy: number } | null;
}

export interface StarterDrawing extends StickerDrawing {
  name: string;
}

export const STARTERS: readonly StarterDrawing[] = [
  {
    name: 'star',
    label: 'Étoile',
    body: `<path d="M50 8 61 36 91 38 68 57 76 87 50 70 24 87 32 57 9 38 39 36Z" fill="#fde28a"/>`,
    face: { cx: 50, cy: 48 },
  },
  {
    name: 'heart',
    label: 'Cœur',
    body: `<path d="M50 88C20 66 8 48 8 33 8 19 19 11 30 11c9 0 16 5 20 12 4-7 11-12 20-12 11 0 22 8 22 22 0 15-12 33-42 55Z" fill="#f9a8c4"/><path d="M22 30c1-6 5-9 10-10" fill="none" stroke="#fff" stroke-width="4"/>`,
    face: null,
  },
  {
    name: 'flower',
    label: 'Fleur',
    body: `<g fill="#fbc4dc"><circle cx="50" cy="24" r="17"/><circle cx="75" cy="42" r="17"/><circle cx="66" cy="72" r="17"/><circle cx="34" cy="72" r="17"/><circle cx="25" cy="42" r="17"/></g><circle cx="50" cy="51" r="14" fill="#fde28a"/>`,
    face: { cx: 50, cy: 49 },
  },
  {
    name: 'leaf',
    label: 'Feuillage',
    body: `<path d="M50 94C50 70 50 40 50 14" fill="none"/><g fill="#b7e0c2"><path d="M50 30C38 28 30 18 30 8c12 2 20 10 20 22Z"/><path d="M50 30c12-2 20-12 20-22-12 2-20 10-20 22Z"/><path d="M50 54C36 52 26 42 24 30c14 2 24 10 26 24Z"/><path d="M50 54c14-2 24-12 26-24-14 2-24 10-26 24Z"/><path d="M50 78C36 76 26 66 24 54c14 2 24 10 26 24Z"/><path d="M50 78c14-2 24-12 26-24-14 2-24 10-26 24Z"/></g>`,
    face: null,
  },
  {
    name: 'cloud',
    label: 'Nuage',
    body: `<path d="M28 74C14 74 8 64 8 56c0-10 8-17 18-16 3-12 14-18 25-16 11-2 21 5 23 16 11 0 18 8 18 17 0 10-8 17-18 17Z" fill="#fff"/>`,
    face: { cx: 50, cy: 54 },
  },
  {
    name: 'sun',
    label: 'Soleil',
    body: `<g fill="none" stroke-width="5"><path d="M50 6v12M50 82v12M6 50h12M82 50h12M19 19l8 8M73 73l8 8M81 19l-8 8M27 73l-8 8"/></g><circle cx="50" cy="50" r="24" fill="#fdd978"/>`,
    face: { cx: 50, cy: 48 },
  },
  {
    name: 'moon',
    label: 'Lune',
    body: `<path d="M60 10C38 12 22 30 22 51c0 22 18 39 40 39 8 0 15-2 21-6-16-2-29-16-29-34 0-17 8-30 6-40Z" fill="#fdeeb0"/><path d="M80 18l2 6 6 2-6 2-2 6-2-6-6-2 6-2Z" fill="#fde28a" stroke-width="2"/>`,
    face: null,
  },
  {
    name: 'sparkle',
    label: 'Étincelle',
    body: `<path d="M50 6c4 28 16 40 44 44-28 4-40 16-44 44-4-28-16-40-44-44 28-4 40-16 44-44Z" fill="#fde28a"/>`,
    face: null,
  },
  {
    name: 'cup',
    label: 'Tasse',
    body: `<path d="M38 22c-4-6 4-8 0-14M52 22c-4-6 4-8 0-14" fill="none"/><path d="M72 46h6c7 0 12 5 12 12s-5 12-12 12h-8" fill="none"/><path d="M18 36h56v34c0 12-9 20-20 20H38c-11 0-20-8-20-20Z" fill="#fbd3e2"/>`,
    face: { cx: 46, cy: 60 },
  },
  {
    name: 'book',
    label: 'Livre',
    body: `<path d="M50 26C40 18 24 16 10 20v56c14-4 30-2 40 6 10-8 26-10 40-6V20c-14-4-30-2-40 6Z" fill="#e3d6f7"/><path d="M50 26v56" fill="none"/><path d="M20 36c7-1 14 0 20 3M20 50c7-1 14 0 20 3M60 39c6-3 13-4 20-3M60 53c6-3 13-4 20-3" fill="none" stroke-width="2.5"/>`,
    face: null,
  },
  {
    name: 'pencil',
    label: 'Crayon',
    body: `<g transform="rotate(45 50 50)"><path d="M40 6h20v62L50 92 40 68Z" fill="#fde28a"/><path d="M40 6h20v12H40Z" fill="#f9a8c4"/><path d="M40 68h20" fill="none"/><path d="M46.500 82 50 92l3.500-10Z" fill="${INK}"/></g>`,
    face: null,
  },
  {
    name: 'bow',
    label: 'Nœud',
    body: `<path d="M50 50C36 34 18 26 8 30c-2 12-2 28 0 40 10 4 28-4 42-20Z" fill="#f9a8c4"/><path d="M50 50c14-16 32-24 42-20 2 12 2 28 0 40-10 4-28-4-42-20Z" fill="#f9a8c4"/><path d="M44 58 36 88l14-8 14 8-8-30Z" fill="#fbc4dc"/><rect x="40" y="40" width="20" height="20" rx="7" fill="#fbd3e2"/>`,
    face: null,
  },
  {
    name: 'cherry',
    label: 'Cerises',
    body: `<path d="M30 62C34 40 44 24 62 12M70 62C70 42 68 26 62 12" fill="none"/><path d="M62 12c10-6 22-4 28 4-10 6-20 4-28-4Z" fill="#b7e0c2"/><circle cx="30" cy="72" r="18" fill="#f58fa8"/><circle cx="70" cy="72" r="18" fill="#f58fa8"/><path d="M20 66c1-4 4-7 8-8M60 66c1-4 4-7 8-8" fill="none" stroke="#fff" stroke-width="3.5"/>`,
    face: null,
  },
  {
    name: 'mushroom',
    label: 'Champignon',
    body: `<path d="M36 52h28l4 28c1 8-4 12-10 12H42c-6 0-11-4-10-12Z" fill="#fff6e6"/><path d="M8 54C8 28 26 8 50 8s42 20 42 46c0 4-3 6-7 6H15c-4 0-7-2-7-6Z" fill="#f58fa8"/><g fill="#fff" stroke="none"><circle cx="30" cy="34" r="7"/><circle cx="56" cy="24" r="6"/><circle cx="74" cy="42" r="6"/><circle cx="48" cy="46" r="4"/></g>`,
    face: { cx: 50, cy: 74 },
  },
  {
    name: 'cat',
    label: 'Chat',
    body: `<path d="M16 46 14 12l24 14c8-3 16-3 24 0l24-14-2 34c4 22-12 42-34 42S12 68 16 46Z" fill="#fde0c8"/><path d="M47 60h6l-3 4Z" fill="${BLUSH}"/><path d="M50 64c-2 5-7 5-9 2M50 64c2 5 7 5 9 2M12 56l14 2M12 66l14-2M88 56l-14 2M88 66l-14-2" fill="none" stroke-width="2.5"/><circle cx="36" cy="52" r="3" fill="${INK}" stroke="none"/><circle cx="64" cy="52" r="3" fill="${INK}" stroke="none"/>`,
    face: null,
  },
  {
    name: 'rainbow',
    label: 'Arc-en-ciel',
    body: `<g fill="none" stroke-width="9" stroke-linecap="butt"><path d="M12 76a38 38 0 0 1 76 0" stroke="#f9a8c4"/><path d="M22 76a28 28 0 0 1 56 0" stroke="#fde28a"/><path d="M32 76a18 18 0 0 1 36 0" stroke="#b9dcf5"/></g><g fill="#fff"><path d="M4 82c0-7 6-11 12-9 5-3 12 1 12 8 0 5-3 8-8 8H11c-4 0-7-3-7-7Z"/><path d="M72 82c0-7 6-11 12-9 5-3 12 1 12 8 0 5-3 8-8 8h-9c-4 0-7-3-7-7Z"/></g>`,
    face: null,
  },
  {
    name: 'strawberry',
    label: 'Fraise',
    body: `<path d="M50 94C28 84 12 62 14 42c2-12 16-18 36-18s34 6 36 18c2 20-14 42-36 52Z" fill="#f58fa8"/><path d="M50 26c-8-10-20-10-28-4 6 8 16 12 28 4Zm0 0c8-10 20-10 28-4-6 8-16 12-28 4Zm0 0V10" fill="#b7e0c2"/><g fill="#fff6e6" stroke="none"><ellipse cx="34" cy="48" rx="2.500" ry="3.500"/><ellipse cx="50" cy="44" rx="2.500" ry="3.500"/><ellipse cx="66" cy="48" rx="2.500" ry="3.500"/><ellipse cx="42" cy="62" rx="2.500" ry="3.500"/><ellipse cx="58" cy="62" rx="2.500" ry="3.500"/><ellipse cx="50" cy="78" rx="2.500" ry="3.500"/></g>`,
    face: null,
  },
  {
    name: 'bulb',
    label: 'Idée',
    body: `<path d="M50 4v8M14 20l6 6M86 20l-6 6" fill="none"/><path d="M38 70c0-8-12-14-12-30 0-13 11-22 24-22s24 9 24 22c0 16-12 22-12 30Z" fill="#fdeeb0"/><path d="M38 70h24v12c0 6-5 10-12 10s-12-4-12-10Z" fill="#e3d6f7"/><path d="M38 80h24" fill="none"/>`,
    face: { cx: 50, cy: 44 },
  },
  {
    name: 'check',
    label: 'Bravo',
    body: `<path d="M50 6l9 7 11-2 5 10 11 4-2 11 7 9-7 9 2 11-11 4-5 10-11-2-9 7-9-7-11 2-5-10-11-4 2-11-7-9 7-9-2-11 11-4 5-10 11 2Z" fill="#b7e0c2"/><path d="M32 51l12 12 24-26" fill="none" stroke="#fff" stroke-width="9"/><path d="M32 51l12 12 24-26" fill="none" stroke-width="3"/>`,
    face: null,
  },
  {
    name: 'plant',
    label: 'Plante',
    body: `<path d="M50 60V34" fill="none"/><path d="M50 40C36 40 26 30 26 14c14 0 24 10 24 26Z" fill="#b7e0c2"/><path d="M50 46c14 0 26-8 26-24-14 0-26 8-26 24Z" fill="#b7e0c2"/><path d="M24 58h52l-6 30c-1 4-4 6-8 6H38c-4 0-7-2-8-6Z" fill="#fddcc8"/>`,
    face: { cx: 50, cy: 72 },
  },
];

function faceShapes(cx: number, cy: number): string {
  return (
    `<circle cx="${cx - 9}" cy="${cy}" r="2.6" fill="${INK}" stroke="none"/>` +
    `<circle cx="${cx + 9}" cy="${cy}" r="2.6" fill="${INK}" stroke="none"/>` +
    `<path d="M${cx - 4} ${cy + 5} q4 4 8 0" fill="none"/>` +
    `<circle cx="${cx - 16}" cy="${cy + 6}" r="3.4" fill="${BLUSH}" stroke="none" opacity=".7"/>` +
    `<circle cx="${cx + 16}" cy="${cy + 6}" r="3.4" fill="${BLUSH}" stroke="none" opacity=".7"/>`
  );
}

/** The whole sticker as an SVG file. `size` gives it a pixel size, which drawing to a canvas needs. */
export function stickerSvg(drawing: Pick<StickerDrawing, 'body' | 'face'>, size?: number): string {
  const pixels = size === undefined ? '' : ` width="${size}" height="${size}"`;
  const face = drawing.face ? faceShapes(drawing.face.cx, drawing.face.cy) : '';
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="-4 -4 108 108"${pixels} stroke="${INK}" ` +
    `stroke-width="3" stroke-linejoin="round" stroke-linecap="round">${drawing.body}${face}</svg>`
  );
}

/** Every colour the starter set uses. A new sticker may use these and no others. */
export const PALETTE: readonly string[] = [
  ...new Set(STARTERS.flatMap((starter) => starter.body.match(/#[0-9a-f]{3,6}\b/g) ?? [])),
];

// ---------- Accepting a drawing that Cozycal did not write ----------

const NUMBER = /^-?(?:\d+\.?\d*|\.\d+)$/;
const isNumber = (value: string) => NUMBER.test(value);
const isPaint = (value: string) => value === 'none' || PALETTE.includes(value.toLowerCase());

/** The attributes a shape may carry, each with the values it accepts. */
const ATTRIBUTES: Record<string, (value: string) => boolean> = {
  d: (value) => /^[MmLlHhVvCcSsQqTtAaZz\d\s,.-]+$/.test(value),
  cx: isNumber,
  cy: isNumber,
  r: isNumber,
  rx: isNumber,
  ry: isNumber,
  x: isNumber,
  y: isNumber,
  width: isNumber,
  height: isNumber,
  opacity: isNumber,
  'stroke-width': isNumber,
  'stroke-linecap': (value) => value === 'butt' || value === 'round' || value === 'square',
  fill: isPaint,
  stroke: isPaint,
  transform: (value) => /^(?:(?:rotate|translate|scale)\([\d\s,.-]+\)\s*)+$/.test(value),
};

const SHAPES = new Set(['path', 'circle', 'ellipse', 'rect']);
const TAG = /\s*<(\/?)([a-z]+)((?:\s+[a-z-]+="[^"<>&]*")*)\s*(\/?)>/y;
const MAX_BODY = 6000;
const MAX_SHAPES = 40;

/**
 * Why a body cannot be used, or null when it can. A body is a run of `path`, `circle`, `ellipse`
 * and `rect` shapes, grouped or not, with known attributes and palette colours. Anything else,
 * such as text, links, styles or scripts, is refused.
 */
export function bodyProblem(body: string): string | null {
  if (body.length > MAX_BODY) return 'too long';
  let at = 0;
  let depth = 0;
  let shapes = 0;
  for (;;) {
    TAG.lastIndex = at;
    const tag = TAG.exec(body);
    if (!tag) break;
    at = TAG.lastIndex;
    const [, closing, name = '', attributes = '', selfClosing] = tag;

    if (closing) {
      if (name !== 'g' || attributes || selfClosing || depth === 0) return `stray </${name}>`;
      depth -= 1;
      continue;
    }
    if (name === 'g') {
      if (!selfClosing) depth += 1;
    } else if (SHAPES.has(name)) {
      if (!selfClosing) return `unclosed ${name}`;
      shapes += 1;
    } else {
      return `element ${name}`;
    }
    for (const [, attribute = '', value = ''] of attributes.matchAll(/([a-z-]+)="([^"]*)"/g)) {
      if (!ATTRIBUTES[attribute]?.(value)) return `attribute ${attribute}="${value}"`;
    }
  }
  if (body.slice(at).trim() !== '') return 'unexpected text';
  if (depth !== 0) return 'unclosed g';
  if (shapes === 0) return 'no shape';
  if (shapes > MAX_SHAPES) return 'too many shapes';
  return null;
}

/** A drawing from outside, made safe to show, or null when it cannot be. */
export function acceptDrawing(drawing: StickerDrawing): StickerDrawing | null {
  if (bodyProblem(drawing.body) !== null) return null;
  const face = drawing.face && {
    cx: Math.round(drawing.face.cx),
    cy: Math.round(drawing.face.cy),
  };
  const faceFits = !face || (face.cx >= 20 && face.cx <= 80 && face.cy >= 6 && face.cy <= 88);
  return {
    label: drawing.label.trim().slice(0, 40) || 'Autocollant',
    body: drawing.body,
    face: faceFits ? face : null,
  };
}

/** Why the server could not draw. The app turns each into a sentence for the user. */
export type StickerFailure =
  | 'bad_prompt'
  | 'daily_limit'
  | 'refused'
  | 'no_sticker'
  | 'unavailable';
