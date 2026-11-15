import { useId } from 'react';
import type { ReactNode } from 'react';

export function SettingsGroup({ title, children }: { title?: string; children: ReactNode }) {
  const id = useId();
  return (
    <section className="settings-section" aria-labelledby={title ? id : undefined}>
      {title && (
        <h2 id={id} className="settings-group-title">
          {title}
        </h2>
      )}
      <div className="settings-group">{children}</div>
    </section>
  );
}

export function SettingsRow({
  label,
  hint,
  children,
  stack = false,
  as: Row = 'div',
  className = '',
}: {
  label: ReactNode;
  hint?: ReactNode;
  children?: ReactNode;
  stack?: boolean;
  as?: 'div' | 'label';
  className?: string;
}) {
  return (
    <Row className={`settings-row${stack ? ' settings-row-stack' : ''} ${className}`.trim()}>
      <span className="settings-label">
        {label}
        {hint && <small>{hint}</small>}
      </span>
      {children && <span className="settings-controls">{children}</span>}
    </Row>
  );
}
