import { Select } from '@base-ui/react/select';

import { formatTime } from '../lib/time.ts';

export function TimeSelect({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: number;
  options: readonly number[];
  onChange: (minute: number) => void;
}) {
  const items = options.map((minute) => ({ value: minute, label: formatTime(minute) }));

  return (
    <Select.Root
      items={items}
      value={value}
      onValueChange={(minute) => {
        if (minute !== null) onChange(minute);
      }}
    >
      <div className="field">
        <Select.Label className="field-label">{label}</Select.Label>
        <Select.Trigger className="input time-select-trigger">
          <Select.Value />
          <Select.Icon className="time-select-icon">
            <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
              <path d="m4 6 4 4 4-4" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
            </svg>
          </Select.Icon>
        </Select.Trigger>
      </div>
      <Select.Portal>
        <Select.Positioner
          className="time-select-positioner"
          align="start"
          sideOffset={6}
          alignItemWithTrigger={false}
        >
          <Select.Popup className="time-select-popup">
            <Select.List>
              {items.map((item) => (
                <Select.Item key={item.value} value={item.value} className="time-select-item">
                  <Select.ItemText>{item.label}</Select.ItemText>
                  <Select.ItemIndicator aria-hidden="true">✓</Select.ItemIndicator>
                </Select.Item>
              ))}
            </Select.List>
          </Select.Popup>
        </Select.Positioner>
      </Select.Portal>
    </Select.Root>
  );
}
