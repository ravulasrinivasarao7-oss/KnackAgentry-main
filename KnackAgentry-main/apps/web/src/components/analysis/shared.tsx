import { useState, type ReactNode } from 'react';
import { Chip, money, type Tone } from '../ui';

/** Small pieces shared by Gap analysis, Proposal, Plan and the client approval pages. */

export const SEV_TONE: Record<string, Tone> = { critical: 'crit', high: 'bad', medium: 'warn', low: 'neutral' };
export const SEV_LABEL: Record<string, string> = { critical: 'Critical', high: 'High', medium: 'Medium', low: 'Low' };

export function SevChip({ severity }: { severity: string }) {
  return <Chip tone={SEV_TONE[severity] ?? 'neutral'}>{SEV_LABEL[severity] ?? severity}</Chip>;
}

export function pct(n: number | null | undefined, digits = 0) {
  if (n == null) return '—';
  return `${Number(n).toFixed(digits)}%`;
}

/** Segment meter: n of total filled (colour + text label next to it, never colour alone). */
export function Meter({ n, total, label }: { n: number; total: number; label: string }) {
  const segs = Math.max(total, 1);
  return (
    <div role="img" aria-label={label} style={{ display: 'flex', gap: 3 }}>
      {Array.from({ length: segs }).map((_, i) => (
        <span key={i} style={{ flex: 1, height: 8, borderRadius: 3, background: i < n ? 'var(--ok)' : 'var(--line)' }} />
      ))}
    </div>
  );
}

/** A secure-link URL is shown once at creation: show it with a copy button. */
export function OneTimeUrl({ url, label, onClose }: { url: string; label: string; onClose?: () => void }) {
  const [copied, setCopied] = useState(false);
  return (
    <div role="status" className="card pad" style={{ background: 'var(--accent-soft)', borderColor: 'var(--rule-border)', display: 'grid', gap: 8 }}>
      <div style={{ fontSize: 13, fontWeight: 700, color: 'var(--accent-text)' }}>{label}</div>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
        <code className="mono" style={{ fontSize: 12, wordBreak: 'break-all', flex: '1 1 260px' }}>{url}</code>
        <button type="button" className="btn2" onClick={() => { navigator.clipboard?.writeText(url).then(() => setCopied(true)).catch(() => {}); }}>
          {copied ? 'Copied' : 'Copy link'}
        </button>
        {onClose && <button type="button" className="btn2" onClick={onClose}>Done</button>}
      </div>
      <div className="muted" style={{ fontSize: 12 }}>This link is shown once. It was also emailed to the contact; only its fingerprint is stored.</div>
    </div>
  );
}

export function ErrorLine({ error }: { error: unknown }) {
  if (!error) return null;
  return <div className="error" role="alert">{error instanceof Error ? error.message : 'Something went wrong'}</div>;
}

export type ClientOption = {
  key: string; title: string; what: string; summary?: string; recommended?: boolean;
  gaps_closed: number; coverage_after: number; timeline: string;
  setup: number | null; monthly: number | null; ms_monthly: number | null;
};

export function khMonthly(o: ClientOption, careRate?: { price: number | null; unit: string } | null) {
  if (o.monthly && o.monthly > 0) return money(o.monthly);
  if (o.key === 'B' && careRate) return `As used · ${money(careRate.price)} per ${careRate.unit}`;
  return 'None';
}

/** Client-facing option picker (screen 7). Also used by the staff "Preview what the client sees". */
export function ClientOptionPicker({ options, totalGaps, value, onChange, careRate }: {
  options: ClientOption[]; totalGaps: number; value: string | null; onChange: (k: string) => void; careRate?: { price: number | null; unit: string } | null;
}) {
  return (
    <div role="radiogroup" aria-label="Options" style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))', gap: 16 }}>
      {options.map((o) => {
        const on = value === o.key;
        return (
          <button key={o.key} type="button" role="radio" aria-checked={on} onClick={() => onChange(o.key)}
            style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-start', textAlign: 'left', font: 'inherit', color: 'var(--ink)', cursor: 'pointer', borderRadius: 20, padding: 22, minHeight: 230,
              background: on ? 'var(--rule-fill)' : 'var(--surface)', border: on ? '2px solid var(--accent)' : '1px solid var(--line)' }}>
            <span style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', width: '100%' }}>
              <span style={{ fontSize: 13, fontWeight: 700, letterSpacing: 0.6, color: 'var(--muted)' }}>OPTION {o.key}{o.recommended ? ' · RECOMMENDED' : ''}</span>
              <span aria-hidden style={{ width: 22, height: 22, borderRadius: '50%', border: on ? '7px solid var(--accent)' : '2px solid #94A3B8', background: '#fff' }} />
            </span>
            <span style={{ fontFamily: 'var(--font-display)', fontSize: 21, fontWeight: 600, marginTop: 8 }}>{o.title}</span>
            <span className="muted" style={{ fontSize: 14, marginTop: 6, lineHeight: 1.5 }}>{o.what}</span>
            <span style={{ display: 'flex', gap: 18, marginTop: 16, fontSize: 13, flexWrap: 'wrap' }}>
              <span><span className="muted">One-time</span><br /><strong style={{ fontSize: 15 }}>{money(o.setup)}</strong></span>
              <span><span className="muted">Monthly (KnackHook)</span><br /><strong style={{ fontSize: 15 }}>{khMonthly(o, careRate)}</strong></span>
              <span><span className="muted">Microsoft / month</span><br /><strong style={{ fontSize: 15 }}>{money(o.ms_monthly)}</strong></span>
            </span>
            <span style={{ fontSize: 13, fontWeight: 600, color: 'var(--ok-text)', marginTop: 12 }}>Closes {o.gaps_closed} of {totalGaps} gaps · {o.timeline}</span>
          </button>
        );
      })}
    </div>
  );
}

export const AFTER_APPROVAL: { title: string; text: string }[] = [
  { title: 'Signed quote and kickoff', text: 'KnackHook sends the signed quote; we meet your team for one hour.' },
  { title: 'Backup first', text: 'An independent copy of email and files before anything changes.' },
  { title: 'Step-by-step changes', text: 'Each change has a date, a plain explanation and your written OK.' },
  { title: 'Hand-off to support', text: 'Your staff send requests to one address; a person answers every one.' },
];

export function NextSteps() {
  return (
    <section aria-label="What happens next" className="card" style={{ flex: '1 1 380px', padding: 24 }}>
      <h2 className="h2" style={{ fontSize: 20, marginBottom: 14 }}>What happens after you approve</h2>
      <ol style={{ margin: 0, padding: 0, listStyle: 'none', display: 'flex', flexDirection: 'column', gap: 14 }}>
        {AFTER_APPROVAL.map((n, i) => (
          <li key={n.title} style={{ display: 'flex', gap: 14 }}>
            <span aria-hidden style={{ flex: 'none', width: 30, height: 30, borderRadius: '50%', background: 'var(--accent-soft)', color: 'var(--accent-text)', fontWeight: 600, fontSize: 14, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>{i + 1}</span>
            <span style={{ fontSize: 15, lineHeight: 1.5 }}><strong>{n.title}</strong><br /><span className="muted" style={{ fontSize: 14 }}>{n.text}</span></span>
          </li>
        ))}
      </ol>
    </section>
  );
}

export function Panel({ title, children, right }: { title: ReactNode; children: ReactNode; right?: ReactNode }) {
  return (
    <section className="card" style={{ padding: 16 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
        <h2 className="h2" style={{ fontSize: 15 }}>{title}</h2>
        {right}
      </div>
      {children}
    </section>
  );
}
