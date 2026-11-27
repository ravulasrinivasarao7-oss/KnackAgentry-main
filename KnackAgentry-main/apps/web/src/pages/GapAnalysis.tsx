import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { get, patch, post } from '../lib/api';
import { Chip, Empty, ErrorState, Evidence, Kpi, Loading, PageHead, RuleChip, Segmented, shortDate } from '../components/ui';
import { ErrorLine, Panel, SevChip, pct } from '../components/analysis/shared';

/** Screen 5 · Gap analysis: one list of gaps, rules and Claude's explanations together. */
type Group = 'priority' | 'standard' | 'area';
type Mode = 'rules_ai' | 'rules';

const DECISION: Record<string, { label: string; tone: 'ok' | 'info' | 'warn' | 'neutral' }> = {
  accepted: { label: 'Accepted', tone: 'ok' },
  edited: { label: 'Edited', tone: 'ok' },
  rejected: { label: 'Rejected', tone: 'neutral' },
  pending: { label: 'To review', tone: 'info' },
};

export default function GapAnalysis({ clientId }: { clientId: string }) {
  const qc = useQueryClient();
  const nav = useNavigate();
  const [group, setGroup] = useState<Group>('priority');
  const [mode, setMode] = useState<Mode>('rules_ai');
  const [standard, setStandard] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null);

  const qs = new URLSearchParams({ group, mode, ...(standard ? { standard } : {}) });
  const q = useQuery({ queryKey: ['gaps', clientId, group, mode, standard], queryFn: () => get<any>(`/v1/clients/${clientId}/gaps?${qs}`) });
  const refresh = () => {
    qc.invalidateQueries({ queryKey: ['gaps', clientId] });
    qc.invalidateQueries({ queryKey: ['client', clientId] });
    qc.invalidateQueries({ queryKey: ['clients'] });
  };
  const run = useMutation({ mutationFn: () => post(`/v1/clients/${clientId}/analysis`), onSuccess: refresh });
  const build = useMutation({
    mutationFn: () => post(`/v1/clients/${clientId}/proposal`),
    onSuccess: () => { refresh(); qc.invalidateQueries({ queryKey: ['proposal', clientId] }); nav(`/clients/${clientId}/proposal`); },
  });

  if (q.isLoading) return <Loading rows={4} />;
  if (q.error) return <ErrorState error={q.error} />;
  const d = q.data;

  if (!d.run) {
    return (
      <>
        <PageHead eyebrow={d.org.name} title="Gap analysis" lede="The rules engine scores every requirement in scope from the confirmed intake answers and scans, then Claude explains each gap." />
        <Empty>
          No analysis yet. It runs once the intake answers are confirmed.
          {d.org.stage === 'intake' && <div style={{ marginTop: 12 }}><button className="btn" onClick={() => run.mutate()} disabled={run.isPending}>Run gap analysis</button></div>}
        </Empty>
        <ErrorLine error={run.error} />
      </>
    );
  }

  const gaps: any[] = d.gaps;
  const sel = gaps.find((g) => g.id === selected) ?? gaps[0];
  const k = d.kpis;
  const ai = mode === 'rules_ai';
  const stdName = (id: string) => d.standards.find((s: any) => s.id === id)?.name ?? id;
  const canBuild = d.org.stage === 'analysis' && d.gate.pending === 0;

  return (
    <>
      <PageHead
        eyebrow={`${d.org.name} · run ${d.run.number}${d.run.kind === 'recheck' ? ' (quarterly re-check)' : ''} · ${shortDate(d.run.started_at, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })} · library ${d.run.library_version}`}
        title={`Gap analysis: ${k.gaps} gap${k.gaps === 1 ? '' : 's'} across ${k.standards_in_scope} standards`}
        lede="One list of gaps, scored by the rules engine and explained by Claude. Switch the view to see gaps by priority, by standard or by area. Each gap shows the rule result and the AI explanation side by side, with the evidence both used."
        actions={
          <>
            {['intake', 'analysis', 'supported'].includes(d.org.stage) && (
              <button className="btn2" onClick={() => run.mutate()} disabled={run.isPending}>{run.isPending ? 'Running…' : d.org.stage === 'supported' ? 'Run quarterly re-check' : 'Re-run analysis'}</button>
            )}
            {d.org.stage === 'analysis' ? (
              <button className="btn" onClick={() => build.mutate()} disabled={!canBuild || build.isPending} aria-describedby="gate-note">
                {build.isPending ? 'Building…' : canBuild ? 'Build proposal' : `Build proposal · ${d.gate.pending} AI item${d.gate.pending === 1 ? '' : 's'} left`}
              </button>
            ) : ['proposal', 'approved'].includes(d.org.stage) ? (
              <Link className="btn" to={`/clients/${clientId}/proposal`}>Open proposal</Link>
            ) : null}
          </>
        }
      />
      <span id="gate-note" className="sr-only">Gate to proposal: every AI item accepted, edited or rejected.</span>
      <ErrorLine error={run.error || build.error} />

      <section aria-label="Totals" className="grid-kpi">
        <Kpi label="Coverage today" value={pct(k.coverage)} note={`${k.covered} of ${k.in_scope} requirements · ${k.partial} partial`} color={k.coverage < 50 ? 'var(--danger)' : k.coverage < 80 ? 'var(--warn-text)' : 'var(--ok-text)'} />
        <Kpi label="Gaps" value={k.gaps} note={['critical', 'high', 'medium', 'low'].filter((s) => k.by_severity[s]).map((s) => `${k.by_severity[s]} ${s}`).join(' · ') || 'None'} />
        <Kpi label="Standards in scope" value={k.standards_in_scope} note={`${k.standards_out} ruled out by triggers`} />
        {k.ai ? (
          <Kpi label="AI items reviewed" value={`${k.ai.decided} / ${k.ai.total}`} note={`${k.ai.accepted} accepted · ${k.ai.edited} edited · ${k.ai.rejected} rejected${k.ai.blocked ? ` · ${k.ai.blocked} blocked` : ''}`} color={k.ai.decided === k.ai.total ? 'var(--ok-text)' : 'var(--accent-text)'} />
        ) : (
          <Kpi label="AI items" value="Hidden" note="Rules only view" />
        )}
        <Kpi label="Evidence verified" value={pct(k.evidence_verified)} note="scan or document" color="var(--accent-text)" />
      </section>

      <section aria-label="View" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
        <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
          <Segmented label="Group gaps" value={group} onChange={setGroup} options={[{ value: 'priority', label: 'By priority' }, { value: 'standard', label: 'By standard' }, { value: 'area', label: 'By area' }]} />
          <Segmented label="Show" value={mode} onChange={setMode} options={[{ value: 'rules_ai', label: 'Rules + AI' }, { value: 'rules', label: 'Rules only' }]} />
        </div>
        <span className="muted" style={{ fontSize: 13 }} aria-live="polite">
          Filter: <b style={{ color: 'var(--ink)' }}>{standard ? stdName(standard) : 'All standards'}</b> · click a standard on the left
          {standard && <> · <button onClick={() => setStandard(null)} style={{ background: 'none', border: 0, padding: 0, color: 'var(--accent)', font: 'inherit', fontWeight: 600, cursor: 'pointer', minHeight: 24 }}>clear</button></>}
        </span>
      </section>

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 18, alignItems: 'flex-start' }}>
        <aside style={{ flex: '1 1 250px', maxWidth: 300, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 14 }}>
          <Panel title="Standards in scope">
            {d.standards.map((s: any) => {
              const t = Math.max(s.total, 1);
              return (
                <button key={s.id} onClick={() => setStandard(standard === s.id ? null : s.id)} aria-pressed={standard === s.id}
                  style={{ display: 'block', width: '100%', textAlign: 'left', fontFamily: 'inherit', color: 'var(--ink)', cursor: 'pointer', padding: '8px 6px', border: 0, borderTop: '1px solid var(--line2)', marginTop: 6, borderRadius: 8, background: standard === s.id ? 'var(--accent-soft)' : 'transparent', minHeight: 44 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 13, gap: 6 }}><span style={{ fontWeight: 600 }}>{s.name}</span><span style={{ fontWeight: 600 }}>{s.coverage}%</span></div>
                  <div aria-hidden style={{ height: 6, borderRadius: 999, background: 'var(--line2)', marginTop: 6, overflow: 'hidden', display: 'flex' }}>
                    <span style={{ width: `${(s.covered / t) * 100}%`, background: 'var(--ok)' }} /><span style={{ width: `${(s.partial / t) * 100}%`, background: '#F59E0B' }} />
                  </div>
                  <div className="mono muted" style={{ fontSize: 10, marginTop: 4 }}>{s.version} · {s.covered} covered · {s.partial} partial · {s.missed} missed · {s.gaps} gap{s.gaps === 1 ? '' : 's'}</div>
                </button>
              );
            })}
            {d.out_of_scope.length > 0 && <div className="muted" style={{ fontSize: 11, marginTop: 10, lineHeight: 1.5 }}>Not in scope: {d.out_of_scope.join(', ')} (sector triggers answered No)</div>}
          </Panel>
          <Panel title="Scan evidence">
            {d.scans.length === 0 ? <p className="muted" style={{ fontSize: 12, margin: '8px 0 0' }}>No scan evidence yet. Scans run once the client gives consent.</p> : d.scans.map((s: any) => (
              <div key={s.code} style={{ padding: '7px 0', borderTop: '1px solid var(--line2)', marginTop: 4 }}><Evidence kind="scan" code={s.code} label={s.label} /></div>
            ))}
          </Panel>
        </aside>

        <section aria-label="Gaps" style={{ flex: '999 1 560px', minWidth: 0, display: 'flex', flexDirection: 'column', gap: 10 }}>
          {gaps.length === 0 ? (
            <Empty>{standard ? 'No gaps affect this standard.' : 'No gaps found. Every requirement in scope is covered.'}</Empty>
          ) : sel && <GapCard gap={sel} ai={ai} clientId={clientId} stdName={stdName} />}

          {gaps.length > 0 && (
            <div className="card table" style={{ overflow: 'auto' }}>
              <table>
                <caption className="sr-only">Gaps grouped {group === 'priority' ? 'by priority' : group === 'area' ? 'by area' : 'by standard'}</caption>
                <thead><tr><th style={{ width: 96 }}>Severity</th><th>Gap</th><th style={{ width: 200 }}>Affects</th>{ai && <th style={{ width: 110 }}>AI item</th>}<th style={{ width: 100 }}>Fix effort</th></tr></thead>
                {d.groups.map((grp: any) => (
                  <tbody key={grp.key}>
                    <tr><td colSpan={ai ? 5 : 4} style={{ background: 'var(--rule-fill)', fontSize: 12, fontWeight: 700, color: 'var(--accent-text)', padding: '8px 12px' }}>
                      {grp.title}{group === 'standard' ? ' (a gap shows under every standard it affects)' : ''} · {grp.gaps.length} gap{grp.gaps.length === 1 ? '' : 's'}
                    </td></tr>
                    {grp.gaps.map((g: any) => (
                      <tr key={`${grp.key}-${g.id}`} style={{ background: sel?.id === g.id ? 'var(--accent-soft)' : undefined }}>
                        <td><SevChip severity={g.severity} /></td>
                        <td>
                          <button onClick={() => setSelected(g.id)} aria-pressed={sel?.id === g.id} style={{ background: 'none', border: 0, padding: 0, textAlign: 'left', cursor: 'pointer', font: 'inherit', color: 'var(--ink)', minHeight: 36 }}>
                            <span style={{ fontSize: 14, fontWeight: 600 }}><span className="mono muted" style={{ fontSize: 11, marginRight: 6 }}>{g.code}</span>{g.title}</span>
                          </button>
                          <div className="muted" style={{ fontSize: 12, marginTop: 2 }}>{g.area} · {g.rule.missed} missed, {g.rule.partial} partial{g.status === 'closed' ? ' · closed' : ''}</div>
                        </td>
                        <td><span className="mono" style={{ fontSize: 11, color: 'var(--accent-text)' }}>{g.standards.map(stdName).join(' · ')}</span></td>
                        {ai && <td>{g.ai ? <Chip tone={DECISION[g.ai.decision].tone}>{DECISION[g.ai.decision].label}</Chip> : g.ai_blocked ? <Chip tone="warn">Blocked</Chip> : <span className="muted" style={{ fontSize: 12 }}>None</span>}</td>}
                        <td style={{ fontSize: 12 }}>{g.task ? `${g.task.effort_hours} hours` : '—'}</td>
                      </tr>
                    ))}
                  </tbody>
                ))}
              </table>
            </div>
          )}

          <div style={{ background: 'var(--ok-soft)', borderRadius: 16, padding: '14px 18px', fontSize: 13, color: 'var(--ok-text)' }}>
            <b>Already in place ({d.in_place.length}):</b>{' '}
            {d.in_place.length ? d.in_place.map((r: any) => r.title).join(' · ') : 'Nothing in scope is fully covered yet.'}
          </div>
        </section>
      </div>
      <p className="muted" style={{ margin: 0, fontSize: 12 }}>Severity, status and counts come from the rules engine; Claude writes the explanation and suggested fix only. State-law requirement counts are KnackHook checklist items, not official counts.</p>
    </>
  );
}

function GapCard({ gap, ai, clientId, stdName }: { gap: any; ai: boolean; clientId: string; stdName: (id: string) => string }) {
  const qc = useQueryClient();
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState('');
  const decide = useMutation({
    mutationFn: (b: { decision: string; edited_text?: string }) => patch(`/v1/gap-items/${gap.ai.id}`, b),
    onSuccess: () => { setEditing(false); qc.invalidateQueries({ queryKey: ['gaps', clientId] }); qc.invalidateQueries({ queryKey: ['home'] }); },
  });
  const it = gap.ai;
  const shownText = it?.decision === 'edited' && it.edited_text ? it.edited_text : it?.explanation;

  return (
    <article className="card" style={{ border: '2px solid var(--accent)', overflow: 'hidden' }} aria-label={`Selected gap ${gap.code}`}>
      <div style={{ padding: '16px 20px', display: 'flex', justifyContent: 'space-between', gap: 12, alignItems: 'flex-start', flexWrap: 'wrap' }}>
        <div>
          <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}><SevChip severity={gap.severity} /><span className="mono muted" style={{ fontSize: 11 }}>{gap.code} · area: {gap.area}</span>{gap.status !== 'open' && <Chip tone={gap.status === 'closed' ? 'ok' : 'warn'}>{gap.status === 'closed' ? 'Closed' : 'Partial'}</Chip>}</div>
          <h2 style={{ fontSize: 19, fontWeight: 700, margin: '8px 0 0' }}>{gap.title}</h2>
        </div>
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', maxWidth: 420, justifyContent: 'flex-end' }}>
          {gap.requirements.map((r: any) => <RuleChip key={r.id} id={r.id} />)}
        </div>
      </div>
      <div style={{ display: 'grid', gridTemplateColumns: ai ? 'repeat(auto-fit, minmax(280px, 1fr))' : 'minmax(0,1fr)', borderTop: '1px solid var(--line2)' }}>
        <div style={{ padding: '16px 20px', background: 'var(--table-head)' }}>
          <div className="eyebrow" style={{ fontSize: 12, fontWeight: 600, textTransform: 'uppercase', letterSpacing: 0.5 }}>Rule result</div>
          <p style={{ fontSize: 14, margin: '8px 0 0', lineHeight: 1.55 }}>
            {gap.rule.missed > 0 ? <>Missed in <b>{gap.rule.missed} requirement{gap.rule.missed === 1 ? '' : 's'}</b></> : <>Partial in <b>{gap.rule.partial} requirement{gap.rule.partial === 1 ? '' : 's'}</b></>}
            {gap.rule.missed > 0 && gap.rule.partial > 0 && <>, partial in {gap.rule.partial}</>} across {gap.rule.standards} standard{gap.rule.standards === 1 ? '' : 's'} ({gap.standards.map(stdName).join(', ')}).
            {' '}Severity is {gap.severity_label}: {gap.rule.severity_rule.toLowerCase()}.
          </p>
          <ul style={{ listStyle: 'none', margin: '10px 0 0', padding: 0, display: 'grid', gap: 4 }}>
            {gap.requirements.map((r: any) => (
              <li key={r.id} style={{ fontSize: 12 }}><span className="mono">{r.id}</span> {r.title} · <Chip tone={r.result === 'missed' ? 'bad' : r.result === 'partial' ? 'warn' : 'ok'}>{r.result}</Chip></li>
            ))}
          </ul>
          <div className="eyebrow" style={{ fontSize: 12, fontWeight: 600, textTransform: 'uppercase', letterSpacing: 0.5, marginTop: 14 }}>Evidence</div>
          {gap.evidence.length === 0 ? <p className="muted" style={{ fontSize: 13 }}>No evidence recorded.</p> : gap.evidence.map((e: any) => (
            <div key={e.code} style={{ marginTop: 8 }}><Evidence kind={e.kind} code={e.code} label={e.label} /></div>
          ))}
          {gap.task && <p style={{ fontSize: 12, margin: '12px 0 0' }} className="muted">Library task <span className="mono">{gap.task.id}</span>: {gap.task.title} · proof: {gap.task.proof}{gap.task.needs_client_ok ? ' · needs client OK' : ''}</p>}
        </div>
        {ai && (
          <div style={{ padding: '16px 20px' }}>
            {!it ? (
              <p className="muted" style={{ fontSize: 14 }}>{gap.ai_blocked ? 'The AI explanation was blocked by the validator (unknown or missing citations, a price, or banned wording) and is not shown. Explain this gap in the proposal by hand.' : 'No AI explanation for this gap.'}</p>
            ) : (
              <>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                  <div className="eyebrow" style={{ fontSize: 12, fontWeight: 600, textTransform: 'uppercase', letterSpacing: 0.5 }}>Claude explains</div>
                  <span className="mono muted" style={{ fontSize: 11 }}>{it.prompt_version} · validated {it.cited_ids.length}/{it.cited_ids.length} citations</span>
                </div>
                {editing ? (
                  <label className="field" style={{ marginTop: 8 }}>Edited explanation
                    <textarea className="input" rows={5} value={text} onChange={(e) => setText(e.target.value)} />
                  </label>
                ) : (
                  <p style={{ fontSize: 14, lineHeight: 1.6, margin: '8px 0 0', color: 'var(--neutral-text)' }}>{shownText}</p>
                )}
                <div style={{ background: 'var(--accent-soft)', borderRadius: 12, padding: '12px 14px', marginTop: 12 }}>
                  <div style={{ fontSize: 13, fontWeight: 700, color: 'var(--accent-text)' }}>Suggested fix · {it.effort} · {it.owner}</div>
                  <div style={{ fontSize: 13, marginTop: 4, lineHeight: 1.5 }}>{it.fix}</div>
                </div>
                <div style={{ marginTop: 8, display: 'flex', gap: 4, flexWrap: 'wrap' }}>{it.cited_ids.map((c: string) => <span key={c} className="rule">{c}</span>)}</div>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: 12, gap: 10, flexWrap: 'wrap' }}>
                  <span style={{ fontSize: 12 }}>
                    <span className="muted">Confidence </span><b style={{ color: it.confidence_label === 'High' ? 'var(--ok-text)' : it.confidence_label === 'Medium' ? 'var(--warn-text)' : 'var(--danger)' }}>{it.confidence_label}</b>
                    <span className="muted"> · {it.verified} of {it.evidence_cited} evidence items verified by scan or document</span>
                  </span>
                  <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                    {editing ? (
                      <>
                        <button className="btn2" onClick={() => setEditing(false)}>Cancel</button>
                        <button className="btn" disabled={decide.isPending || text.trim().length < 5} onClick={() => decide.mutate({ decision: 'edited', edited_text: text })}>Save edit</button>
                      </>
                    ) : (
                      <>
                        <button className="btn2" onClick={() => { setText(shownText ?? ''); setEditing(true); }}>Edit</button>
                        <button className="btn2" aria-pressed={it.decision === 'rejected'} disabled={decide.isPending} onClick={() => decide.mutate({ decision: 'rejected' })}>{it.decision === 'rejected' ? 'Rejected' : 'Reject'}</button>
                        <button className="btn" aria-pressed={it.decision === 'accepted'} disabled={decide.isPending} onClick={() => decide.mutate({ decision: 'accepted' })}>{it.decision === 'accepted' ? 'Accepted ✓' : 'Accept'}</button>
                      </>
                    )}
                  </div>
                </div>
                {it.decided_by && <div className="muted" style={{ fontSize: 11, marginTop: 6 }}>{DECISION[it.decision].label} by {it.decided_by} · {shortDate(it.decided_at, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}</div>}
                <ErrorLine error={decide.error} />
              </>
            )}
          </div>
        )}
      </div>
    </article>
  );
}
