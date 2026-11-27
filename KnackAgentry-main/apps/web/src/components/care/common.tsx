import type { CSSProperties, ReactNode } from 'react';
import { ApiProblem } from '../../lib/api';

/** Small helpers shared by the care screens (Backup, Records, Incidents, Library). */

export function dateTime(d: string | null | undefined) {
  if (!d) return '';
  return new Date(d).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
}

export function time(d: string | null | undefined) {
  if (!d) return '';
  return new Date(d).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
}

/** Format a plain 'YYYY-MM-DD' date without time-zone drift. */
export function day(d: string | null | undefined, opts: Intl.DateTimeFormatOptions = { month: 'short', day: 'numeric' }) {
  if (!d) return '';
  const [y, m, dd] = d.slice(0, 10).split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, dd)).toLocaleDateString('en-US', { ...opts, timeZone: 'UTC' });
}

/** Inline error message for a failed mutation (problem+json title). */
export function MutationError({ error }: { error: unknown }) {
  if (!error) return null;
  const msg = error instanceof ApiProblem ? error.message : error instanceof Error ? error.message : 'Something went wrong';
  return <div className="error" role="alert" style={{ marginTop: 10, fontSize: 13 }}>{msg}</div>;
}

/** Numbered dot used by step bars and timelines. */
export function StepDot({ state, n, size = 22 }: { state: 'done' | 'current' | 'todo'; n: number | string; size?: number }) {
  const style: CSSProperties = {
    width: size, height: size, flex: 'none', borderRadius: 999, display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
    fontSize: size > 24 ? 12 : 11, fontWeight: 700,
    background: state === 'done' ? 'var(--ok)' : state === 'current' ? 'var(--accent)' : 'var(--neutral-soft)',
    color: state === 'todo' ? 'var(--muted)' : '#FFFFFF',
  };
  return <span style={style} aria-hidden>{state === 'done' ? '✓' : n}</span>;
}

/** Dark sub-panel used inside .dark sections. */
export function DarkTile({ children, style }: { children: ReactNode; style?: CSSProperties }) {
  return <div style={{ background: 'var(--nav2)', borderRadius: 12, padding: '10px 12px', ...style }}>{children}</div>;
}

export const twoCol = (right: string): CSSProperties => ({
  display: 'grid', gridTemplateColumns: `repeat(auto-fit, minmax(min(100%, ${right}), 1fr))`, gap: 18, alignItems: 'start',
});
