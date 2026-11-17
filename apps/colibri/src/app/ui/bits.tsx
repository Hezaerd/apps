import { Checkbox } from '@base-ui/react/checkbox';

import { tally } from '../../shared/plan.ts';
import type { IsoDate, Member } from '../../shared/records.ts';
import type { HouseholdView } from '../data/household.ts';
import { initials } from './format.ts';

export function Avatar({ member, size }: { member: Member | undefined; size?: 'large' }) {
  return (
    <span
      className={`avatar tone-${member?.color ?? 'none'}${size ? ` avatar-${size}` : ''}`}
      aria-hidden="true"
    >
      {member ? initials(member.name) : '?'}
    </span>
  );
}

export function Check({
  checked,
  label,
  size,
  onToggle,
}: {
  checked: boolean;
  label: string;
  size?: 'small';
  onToggle: () => void;
}) {
  return (
    <Checkbox.Root
      className={size ? `check check-${size}` : 'check'}
      checked={checked}
      onCheckedChange={onToggle}
      aria-label={label}
    >
      <Checkbox.Indicator className="check-mark" keepMounted>
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="M5 12.5l4.5 4.5L19 7.5" />
        </svg>
      </Checkbox.Indicator>
    </Checkbox.Root>
  );
}

export function Tally({ home, days }: { home: HouseholdView; days: readonly IsoDate[] }) {
  const counts = tally(home.completions.values(), days);
  const most = Math.max(1, ...counts.values());
  return (
    <ul className="tally">
      {home.members.map((member) => {
        const count = counts.get(member.id) ?? 0;
        return (
          <li key={member.id} className={`tone-${member.color}`}>
            <span className="tally-name">{member.name}</span>
            <span className="tally-track">
              <span className="tally-fill" style={{ width: `${(count / most) * 100}%` }} />
            </span>
            <span className="tally-count">{count}</span>
          </li>
        );
      })}
    </ul>
  );
}
