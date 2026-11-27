import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { ApiProblem } from '../lib/api';

/** Shared building blocks (spec 5). Pages compose these and the classes in styles.css. */

export type Tone = 'ok' | 'warn' | 'bad' | 'info' | 'neutral' | 'crit';

/** Status chip: colour pair + text, never colour alone. */
export function Chip({ tone = 'neutral', children }: { tone?: Tone; children: ReactNode }) {
  return <span className={`chip ${tone}`}>{children}</span>;
}

/** Rule chip: mono, links to the requirement in Library. */
export function RuleChip({ id }: { id: string }) {
  return (
    <Link className="rule" to={`/library?req=${encodeURIComponent(id)}`}>
      {id}
    </Link>
  );
}

/** Evidence item: colour square for source + mono evidence ID + label. */
export function Evidence({ kind, code, label }: { kind: 'scan' | 'document' | 'said'; code: string; label?: string }) {
  const name = kind === 'scan' ? 'Scan' : kind === 'document' ? 'Document' : 'Client said so';
  return (
    <span style={{ display: 'inline-flex', gap: 8, alignItems: 'center', fontSize: 13 }}>
      <span className={`ev-sq ev-${kind}`} aria-label={name} title={name} />
      <span className="mono" style={{ fontSize: 11 }}>{code}</span>
      {label && <span>{label}</span>}
    </span>
  );
}

export function Kpi({ label, value, note, href, color }: { label: string; value: ReactNode; note?: ReactNode; href?: string; color?: string }) {
  const inner = (
    <>
      <div className="label">{label}</div>
      <div className="value" style={color ? { color } : undefined}>{value}</div>
      {note && <div className="note">{note}</div>}
    </>
  );
  return href ? <Link className="tile" to={href}>{inner}</Link> : <div className="tile">{inner}</div>;
}

export const toneColor: Record<string, string> = {
  accent: 'var(--accent)', bad: 'var(--danger)', warn: 'var(--warn-text)', ok: 'var(--ok-text)',
};

export function Segmented<T extends string>({ value, options, onChange, label }: { value: T; options: { value: T; label: string }[]; onChange: (v: T) => void; label: string }) {
  return (
    <div className="seg" role="group" aria-label={label}>
      {options.map((o) => (
        <button key={o.value} type="button" aria-pressed={value === o.value} onClick={() => onChange(o.value)}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function PageHead({ eyebrow, title, lede, actions }: { eyebrow?: ReactNode; title: ReactNode; lede?: ReactNode; actions?: ReactNode }) {
  return (
    <header className="page-head">
      <div>
        {eyebrow && <div className="eyebrow">{eyebrow}</div>}
        <h1 className="h1">{title}</h1>
        {lede && <p className="lede">{lede}</p>}
      </div>
      {actions && <div className="actions">{actions}</div>}
    </header>
  );
}

/** Empty state: dashed border and a sentence on when data will appear. Never fake numbers. */
export function Empty({ children }: { children: ReactNode }) {
  return <div className="empty">{children}</div>;
}

export function Loading({ rows = 3 }: { rows?: number }) {
  return (
    <div aria-busy="true" aria-live="polite" style={{ display: 'grid', gap: 12 }}>
      <span className="sr-only">Loading</span>
      {Array.from({ length: rows }).map((_, i) => <div key={i} className="skeleton" />)}
    </div>
  );
}

/** Error and no-permission states. */
export function ErrorState({ error }: { error: unknown }) {
  if (error instanceof ApiProblem && error.status === 403) {
    return <div className="error" role="alert">You do not have permission to see this. Ask an admin if you need access.</div>;
  }
  if (error instanceof ApiProblem && error.status === 404) {
    return <div className="error" role="alert">Not found. It may belong to a client you are not assigned to.</div>;
  }
  return <div className="error" role="alert">{error instanceof Error ? error.message : 'Something went wrong'}. Try again.</div>;
}

export function money(n: number | string | null | undefined, digits = 0) {
  if (n == null || n === '') return '[SOURCE NEEDED]';
  return Number(n).toLocaleString('en-US', { style: 'currency', currency: 'USD', minimumFractionDigits: digits, maximumFractionDigits: digits });
}

export function shortDate(d: string | Date | null | undefined, opts: Intl.DateTimeFormatOptions = { month: 'short', day: 'numeric' }) {
  if (!d) return '';
  return new Date(d).toLocaleDateString('en-US', opts);
}
