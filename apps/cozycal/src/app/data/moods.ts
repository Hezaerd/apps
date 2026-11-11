import type { Mood } from './db.ts';

export const MOODS: readonly { value: Mood; face: string; label: string }[] = [
  { value: 1, face: '😴', label: 'Épuisée' },
  { value: 2, face: '😕', label: 'Bof' },
  { value: 3, face: '🙂', label: 'Ça va' },
  { value: 4, face: '😊', label: 'Bien' },
  { value: 5, face: '🤩', label: 'Super' },
];

export function moodFace(mood: Mood | null | undefined): string | undefined {
  return MOODS.find((candidate) => candidate.value === mood)?.face;
}
