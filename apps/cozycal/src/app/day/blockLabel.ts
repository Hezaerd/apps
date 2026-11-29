import type { Block, Subject } from '../data/db.ts';

export function blockLabel(block: Block, subject: Subject | undefined): string {
  return block.title || subject?.name || 'Sans titre';
}
