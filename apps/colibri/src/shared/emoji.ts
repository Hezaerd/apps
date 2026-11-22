export const DEFAULT_EMOJI = '🧹';

const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
const emojiPattern = /\p{Extended_Pictographic}|\p{Regional_Indicator}|\u20E3/u;

export function pickEmoji(text: string, current: string): string {
  let picked = current;
  for (const { segment } of graphemes.segment(text)) {
    if (segment !== current && emojiPattern.test(segment)) picked = segment;
  }
  return picked;
}
