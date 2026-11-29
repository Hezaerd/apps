import type { Block, Subject } from '../data/db.ts';
import { formatDuration, formatTime } from '../lib/time.ts';
import { blockLabel } from './blockLabel.ts';

interface PlanListProps {
  blocks: readonly Block[];
  subjects: ReadonlyMap<string, Subject>;
  onOpen: (block: Block) => void;
}

/** The phone's version of the schedule: the day's blocks as a plain list. */
export function PlanList({ blocks, subjects, onOpen }: PlanListProps) {
  if (blocks.length === 0) {
    return <p className="empty">Rien de prévu pour l'instant.</p>;
  }

  return (
    <ul className="plan-list">
      {blocks.map((block) => {
        const subject = block.subjectId ? subjects.get(block.subjectId) : undefined;
        return (
          <li key={block.id}>
            <button
              type="button"
              className="plan-item"
              data-color={subject?.color ?? 'none'}
              onClick={() => onOpen(block)}
            >
              <span className="plan-item-title">{blockLabel(block, subject)}</span>
              <span className="plan-item-meta">
                {formatTime(block.start)} – {formatTime(block.end)} ·
                {block.room ? ` ${block.room} ·` : ''} {formatDuration(block.end - block.start)}
              </span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}
