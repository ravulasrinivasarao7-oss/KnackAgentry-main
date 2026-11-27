import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { get, patch, post } from '../lib/api';
import { Chip, Empty, ErrorState, Loading, PageHead, RuleChip, shortDate, type Tone } from '../components/ui';
import { ErrorLine, OneTimeUrl, pct } from '../components/analysis/shared';

/** Screen 8 · Plan and hand-off: the approved option as a 90-day plan, then hand the client to support. */
const STATE: Record<string, { label: string; tone: Tone }> = {
  todo: { label: 'To do', tone: 'neutral' },
  in_progress: { label: 'In progress', tone: 'info' },
  done: { label: 'Done', tone: 'ok' },
  blocked: { label: 'Blocked', tone: 'bad' },
};
const SEV_BORDER: Record<string, string> = { critical: 'var(--danger)', high: 'var(--warn)', medium: 'var(--accent)', low: 'var(--line)' };

export default function Plan({ clientId }: { clientId: string }) {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['plan', clientId], queryFn: () => get<any>(`/v1/clients/${clientId}/plan`) });
  const [link, setLink] = useState<{ url: string; label: string } | null>(null);
  const refresh = () => {
    qc.invalidateQueries({ queryKey: ['plan', clientId] });
    qc.invalidateQueries({ queryKey: ['client', clientId] });
    qc.invalidateQueries({ queryKey: ['clients'] });
    qc.invalidateQueries({ queryKey: ['home'] });
  };
  const generate = useMutation({ mutationFn: (aprId: string) => post(`/v1/approvals/${aprId}/plan`), onSuccess: refresh });
  const handoff = useMutation({
    mutationFn: () => post<any>(`/v1/clients/${clientId}/handoff`),
    onSuccess: (r) => { if (r.request_link?.url) setLink({ url: r.request_link.url, label: 'Request form link is now active' }); refresh(); },
  });

  if (q.isLoading) return <Loading rows={4} />;
  if (q.error) return <ErrorState error={q.error} />;
  const d = q.data;

  if (!d.plan) {
    return (
      <>
        <PageHead eyebrow={d.org.name} title="Plan" lede="The approved option becomes a 90-day plan from the task library." />
        <Empty>
          {d.approval ? <>Option {d.approval.option_key} was approved ({d.approval.ref}) but the plan has not been generated.
            <div style={{ marginTop: 12 }}><button className="btn" disabled={generate.isPending} onClick={() => generate.mutate(d.approval.id)}>Generate plan</button></div></>
            : <>No plan yet. It is created when the client approves an option on the <Link to={`/clients/${clientId}/proposal`}>proposal</Link>.</>}
        </Empty>
        <ErrorLine error={generate.error} />
      </>
    );
  }

  const left = 6 - d.handoff_passed;
  const supported = d.org.stage === 'supported';

  return (
    <>
      <PageHead
        eyebrow={`${d.org.name} · Option ${d.approval?.option_key ?? '?'} approved ${shortDate(d.approval?.at)} (${d.approval?.ref ?? 'no reference'}) · day ${d.plan.day} of 90`}
        title={`Plan: ${d.totals.done} of ${d.totals.steps} steps done`}
        lede="The approved option becomes a 90-day plan. Each step closes a named gap, needs evidence to finish, and changes to client systems wait for the client’s written OK. When the hand-off checks pass, the client moves to Supported."
        actions={supported ? <Chip tone="ok">Supported · re-check {shortDate(d.org.next_recheck_on, { month: 'short', day: 'numeric', year: 'numeric' })}</Chip> : (
          <button className="btn" disabled={left > 0 || handoff.isPending} onClick={() => handoff.mutate()}>
            {left > 0 ? `Move to supported · ${left} check${left === 1 ? '' : 's'} left` : 'Move to supported'}
          </button>
        )}
      />
      <ErrorLine error={handoff.error} />
      {link && <OneTimeUrl url={link.url} label={link.label} onClose={() => setLink(null)} />}

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 18 }}>
        <section className="dark" style={{ flex: '999 1 520px', minWidth: 0, padding: '20px 22px' }} aria-label="Coverage">
          <h2 className="h2" style={{ fontSize: 16 }}>Coverage across standards in scope</h2>
          <CoverageChart c={d.coverage} day={d.plan.day} approvedOn={d.approval?.at ?? d.plan.started_on} />
        </section>
        <section className="card" style={{ flex: '1 1 320px', maxWidth: 420, minWidth: 0, padding: 18 }} aria-label="Hand-off checks">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <h2 className="h2" style={{ fontSize: 16 }}>Hand-off checks</h2>
            <Chip tone={d.handoff_passed === 6 ? 'ok' : 'warn'}>{d.handoff_passed} of 6</Chip>
          </div>
          <ul style={{ listStyle: 'none', margin: 0, padding: 0 }}>
            {d.handoff.map((h: any) => (
              <li key={h.code} style={{ display: 'flex', gap: 10, alignItems: 'flex-start', padding: '8px 0', borderTop: '1px solid var(--line2)', marginTop: 4, fontSize: 13 }}>
                <span aria-hidden style={{ width: 20, height: 20, borderRadius: 6, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', fontSize: 12, fontWeight: 700, background: h.passed ? 'var(--ok)' : '#C9CDD5', color: '#fff', flex: 'none' }}>{h.passed ? '✓' : ''}</span>
                <span><span className="sr-only">{h.passed ? 'Passed: ' : 'Not yet: '}</span>{h.label}<br /><span className="muted" style={{ fontSize: 11 }}>{h.detail}</span></span>
              </li>
            ))}
          </ul>
          {supported && d.request_link && <p className="muted" style={{ fontSize: 12, margin: '8px 0 0' }}>Request form link active since {shortDate(d.request_link.created_at)}.</p>}
        </section>
      </div>

      <section aria-label="Plan lanes" style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))', gap: 14, alignItems: 'start' }}>
        {d.lanes.map((l: any) => (
          <div key={l.lane} style={{ background: 'var(--seg-track)', borderRadius: 20, padding: 12, display: 'flex', flexDirection: 'column', gap: 9 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '4px 6px' }}>
              <div><h2 style={{ margin: 0, fontFamily: 'var(--font-display)', fontWeight: 700, fontSize: 16 }}>{l.name}</h2><div className="muted" style={{ fontSize: 12 }}>{l.sub}</div></div>
              <Chip tone={l.total && l.done === l.total ? 'ok' : l.done ? 'info' : 'neutral'}>{l.done} of {l.total} done</Chip>
            </div>
            {l.steps.length === 0 && <div className="muted" style={{ fontSize: 12, padding: 8 }}>No steps in this lane.</div>}
            {l.steps.map((s: any) => <StepCard key={s.id} s={s} disabled={supported} onLink={(url) => setLink({ url, label: `Client OK link for “${s.title}”` })} onChange={refresh} />)}
          </div>
        ))}
      </section>
      <p className="muted" style={{ margin: 0, fontSize: 12 }}>Coverage is a KnackHook checklist score, not certification. Steps marked "Client OK" cannot start without an approval reference.</p>
    </>
  );
}

function okChip(s: any): { label: string; tone: Tone } {
  if (!s.needs_ok) return { label: 'No client OK needed', tone: 'neutral' };
  if (s.ok_state === 'approved') return { label: s.approval_ref ?? 'Approved', tone: 'ok' };
  if (s.ok_state === 'requested') return { label: `Client OK requested${s.ok_requested_at ? ` ${shortDate(s.ok_requested_at)}` : ''}`, tone: 'warn' };
  return { label: 'Needs client OK', tone: 'warn' };
}

function StepCard({ s, disabled, onLink, onChange }: { s: any; disabled: boolean; onLink: (url: string) => void; onChange: () => void }) {
  const [proofOpen, setProofOpen] = useState(false);
  const [note, setNote] = useState('');
  const upd = useMutation({ mutationFn: (state: string) => patch(`/v1/plan-steps/${s.id}`, { state }), onSuccess: onChange });
  const ask = useMutation({ mutationFn: () => post<any>(`/v1/plan-steps/${s.id}/approval-request`), onSuccess: (r) => { onLink(r.url); onChange(); } });
  const proof = useMutation({ mutationFn: () => post(`/v1/plan-steps/${s.id}/evidence`, { note }), onSuccess: () => { setProofOpen(false); setNote(''); onChange(); } });
  const ok = okChip(s);
  const st = s.ok_state === 'requested' && s.state === 'todo' ? { label: 'Waiting on client', tone: 'warn' as Tone } : STATE[s.state];
  const open = s.state !== 'done' && !disabled;

  return (
    <article className="card" style={{ borderRadius: 14, padding: '11px 13px', borderLeft: `4px solid ${SEV_BORDER[s.severity] ?? 'var(--line)'}` }} aria-label={s.title}>
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}><span style={{ fontSize: 14, fontWeight: 600 }}>{s.title}</span><Chip tone={st.tone}>{st.label}</Chip></div>
      <div className="muted" style={{ fontSize: 12, marginTop: 3, display: 'flex', gap: 4, flexWrap: 'wrap', alignItems: 'center' }}>
        <span>Closes {s.gap_codes.join(' ') || '—'} · {s.severity}</span>
        {s.rule_ids.slice(0, 3).map((r: string) => <RuleChip key={r} id={r} />)}
        {s.rule_ids.length > 3 && <span>+{s.rule_ids.length - 3}</span>}
      </div>
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, marginTop: 7, fontSize: 11, flexWrap: 'wrap' }}><Chip tone={ok.tone}>{ok.label}</Chip><span className="muted">{s.owner}</span></div>
      <div style={{ fontSize: 11, marginTop: 5, color: 'var(--neutral-text)' }}>
        Proof: {s.proof?.note ? <><b>{s.proof.note}</b>{s.done_at ? ` · ${shortDate(s.done_at)}` : ''}</> : s.proof_expected ?? 'Describe what was done'}
      </div>
      {open && (
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 8 }}>
          {s.needs_ok && s.ok_state !== 'approved' && (
            <button className="btn2" style={{ height: 36, fontSize: 12 }} disabled={ask.isPending} onClick={() => ask.mutate()}>{s.ok_state === 'requested' ? 'Resend OK link' : 'Request client OK'}</button>
          )}
          {s.can_start && s.state === 'todo' && <button className="btn2" style={{ height: 36, fontSize: 12 }} disabled={upd.isPending} onClick={() => upd.mutate('in_progress')}>Start</button>}
          {s.can_start && <button className="btn2" style={{ height: 36, fontSize: 12 }} onClick={() => setProofOpen(!proofOpen)} aria-expanded={proofOpen}>Add proof</button>}
          {s.state === 'in_progress' && <button className="btn2" style={{ height: 36, fontSize: 12 }} disabled={upd.isPending} onClick={() => upd.mutate('blocked')}>Mark blocked</button>}
          {s.state === 'blocked' && <button className="btn2" style={{ height: 36, fontSize: 12 }} disabled={upd.isPending} onClick={() => upd.mutate('in_progress')}>Unblock</button>}
        </div>
      )}
      {proofOpen && (
        <form onSubmit={(e) => { e.preventDefault(); proof.mutate(); }} style={{ display: 'grid', gap: 6, marginTop: 8 }}>
          <label className="field" style={{ fontSize: 12 }}>Proof ({s.proof_expected ?? 'what was done'})
            <textarea className="input" rows={2} value={note} onChange={(e) => setNote(e.target.value)} />
          </label>
          <button className="btn" style={{ height: 36 }} disabled={note.trim().length < 3 || proof.isPending}>Save proof and mark done</button>
        </form>
      )}
      <ErrorLine error={upd.error || ask.error || proof.error} />
    </article>
  );
}

/** Approval → now → day 90 target. y maps 0-100% onto the chart; x for "now" is the plan day. */
function CoverageChart({ c, day, approvedOn }: { c: { at_approval: number | null; now: number | null; target: number | null }; day: number; approvedOn: string }) {
  const y = (v: number | null) => 120 - ((v ?? 0) / 100) * 100;
  const xNow = 60 + (Math.min(day, 90) / 90) * 620;
  const label = `Coverage ${pct(c.at_approval)} at approval, ${pct(c.now)} now, ${pct(c.target)} planned at day 90`;
  return (
    <svg viewBox="0 0 700 160" style={{ width: '100%', height: 'auto', marginTop: 8 }} role="img" aria-label={label}>
      <g stroke="#1C2B44"><line x1="40" y1="20" x2="690" y2="20" /><line x1="40" y1="70" x2="690" y2="70" /><line x1="40" y1="120" x2="690" y2="120" /></g>
      <g fontSize="11" fill="#93A3BA"><text x="0" y="24">100%</text><text x="6" y="74">50%</text><text x="14" y="124">0%</text></g>
      <polyline points={`60,${y(c.at_approval)} ${xNow},${y(c.now)}`} fill="none" stroke="#4ADE80" strokeWidth="3" />
      <polyline points={`${xNow},${y(c.now)} 680,${y(c.target)}`} fill="none" stroke="#7EA0FF" strokeWidth="3" strokeDasharray="6 6" />
      <circle cx="60" cy={y(c.at_approval)} r="5" fill="#FFFFFF" />
      <circle cx={xNow} cy={y(c.now)} r="6" fill="#4ADE80" />
      <circle cx="680" cy={y(c.target)} r="5" fill="#FFFFFF" />
      <g fontSize="13" fontWeight="600" fill="#FFFFFF">
        <text x="50" y={y(c.at_approval) - 12}>{pct(c.at_approval)}</text>
        <text x={Math.min(xNow - 12, 560)} y={y(c.now) - 12}>{pct(c.now)} now</text>
        <text x="640" y={Math.max(y(c.target) - 10, 14)}>{pct(c.target)}</text>
      </g>
      <g fontSize="12" fill="#C9D2E0">
        <text x="40" y="150">Approved {shortDate(approvedOn)}</text>
        <text x={Math.min(Math.max(xNow - 40, 170), 520)} y="150">Today · day {day}</text>
        <text x="630" y="150">Day 90</text>
      </g>
    </svg>
  );
}
