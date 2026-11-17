import { Checkbox } from '@base-ui/react/checkbox';

import type { Member, MemberId } from '../../shared/records.ts';
import type { HouseholdView } from '../data/household.ts';

export const toneOf = (member: Member | undefined): string => `tone-${member?.color ?? 'none'}`;

export function displayName(home: HouseholdView, id: MemberId): string {
  return id === home.me ? 'Toi' : (home.memberOf.get(id)?.name ?? '?');
}

export function Name({ home, id }: { home: HouseholdView; id: MemberId }) {
  return <b className={`name ${toneOf(home.memberOf.get(id))}`}>{displayName(home, id)}</b>;
}

export function Avatar({ member }: { member: Member | undefined }) {
  return (
    <span className={`avatar ${toneOf(member)}`} aria-hidden="true">
      {member ? [...member.name][0]!.toLocaleUpperCase('fr') : '?'}
    </span>
  );
}

export function Check({
  checked,
  label,
  member,
  onToggle,
}: {
  checked: boolean;
  label: string;
  member: Member | undefined;
  onToggle: () => void;
}) {
  return (
    <Checkbox.Root
      className={`check ${toneOf(member)}`}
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
