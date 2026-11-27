import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, get, patch, post } from '../lib/api';
import { Chip, Empty, ErrorState, Loading, PageHead, money, shortDate, type Tone } from '../components/ui';
import { ClientOptionPicker, ErrorLine, Meter, NextSteps, OneTimeUrl, Panel, khMonthly, pct } from '../components/analysis/shared';

/** Screen 6 · Proposal and packages: three costed options sized to the client; check, sign and send. */
const STACK_COST: Record<string, { label: string; tone: Tone }> = {
  included: { label: 'Included', tone: 'ok' },
  quote: { label: 'Quote needed', tone: 'warn' },
  no_cost: { label: 'In setup', tone: 'ok' },
};
const ACTION_LABEL: Record<string, string> = {
  'proposal.create': 'built the proposal',
  'proposal.prices_filled': 'prices filled from the price table',
  'proposal.edit': 'edited the proposal',
  'proposal.sign': 'signed as reviewer',
  'proposal.send': 'sent the approval link',
  'proposal.approve': 'approved',
  'proposal.board_quote': 'asked for a board quote',
};

export default function Proposal({ clientId }: { clientId: string }) {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['proposal', clientId], queryFn: () => get<any>(`/v1/clients/${clientId}/proposal`) });
  const [sentUrl, setSentUrl] = useState<string | null>(null);
  const [preview, setPreview] = useState(false);
  const refresh = (data?: any) => {
    if (data?.proposal) qc.setQueryData(['proposal', clientId], data);
    qc.invalidateQueries({ queryKey: ['proposal', clientId] });
    qc.invalidateQueries({ queryKey: ['client', clientId] });
    qc.invalidateQueries({ queryKey: ['clients'] });
    qc.invalidateQueries({ queryKey: ['home'] });
  };
  const build = useMutation({ mutationFn: (newVersion: boolean) => post(`/v1/clients/${clientId}/proposal`, { new_version: newVersion }), onSuccess: refresh });
  const pid = q.data?.proposal?.id;
  const edit = useMutation({ mutationFn: (b: any) => patch(`/v1/proposals/${pid}`, b), onSuccess: refresh });
  const sign = useMutation({ mutationFn: () => post(`/v1/proposals/${pid}/sign`), onSuccess: () => refresh() });
  const send = useMutation({ mutationFn: () => post<any>(`/v1/proposals/${pid}/send`), onSuccess: (r) => { setSentUrl(r.url); refresh(); } });

  if (q.isLoading) return <Loading rows={4} />;
  if (q.error) return <ErrorState error={q.error} />;
  const d = q.data;

  if (!d.proposal) {
    return (
      <>
        <PageHead eyebrow={d.org.name} title="Proposal" lede="Options, packages and the client report are one object, built from the open gaps once every AI item has a decision." />
        <Empty>
          No proposal yet.{' '}
          {d.org.stage === 'analysis'
            ? d.pending_ai_items > 0 ? <>Decide the {d.pending_ai_items} AI item{d.pending_ai_items === 1 ? '' : 's'} on <Link to={`/clients/${clientId}/gaps`}>Gap analysis</Link> first.</> : 'Every AI item has a decision.'
            : 'It is built from Gap analysis.'}
          {d.org.stage === 'analysis' && (
            <div style={{ marginTop: 12 }}><button className="btn" disabled={d.pending_ai_items > 0 || build.isPending} onClick={() => build.mutate(false)}>Build proposal</button></div>
          )}
        </Empty>
        <ErrorLine error={build.error} />
      </>
    );
  }

  const p = d.proposal;
  const sel = d.options.find((o: any) => o.key === p.selected_option) ?? d.options[1] ?? d.options[0];
  const failing = d.checks.filter((c: any) => !c.passed).length;
  const editable = ['draft', 'signed'].includes(p.status);
  const canSend = !!p.signed_at && d.all_passed && ['signed', 'sent'].includes(p.status);
  const msLines = sel.lines.filter((l: any) => !l.knackhook);
  const khLines = sel.lines.filter((l: any) => l.knackhook);
  const statusTone: Record<string, Tone> = { draft: 'neutral', signed: 'info', sent: 'info', approved: 'ok', board: 'warn', superseded: 'neutral', changes_requested: 'warn' };
  const approval = d.approvals.find((a: any) => a.kind === 'proposal');
  const board = d.approvals.find((a: any) => a.kind === 'board_quote');

  return (
    <>
      <PageHead
        eyebrow={<>{d.org.name} · proposal v{p.version} · prices checked {d.prices_checked_on.map((x: string) => shortDate(x, { month: 'short', day: 'numeric', year: 'numeric' })).join(', ')} · <Chip tone={statusTone[p.status] ?? 'neutral'}>{p.status}</Chip></>}
        title={`Proposal: three ways to close ${sel.total_gaps} gaps`}
        lede="Options, packages and the client report are one object. The package is picked from staff size and the gaps each option closes; license math comes from the price table. The reviewer fixes the checks on the right, signs, and the client gets one link."
        actions={
          <>
            <button className="btn2" onClick={() => setPreview(!preview)} aria-expanded={preview}>{preview ? 'Close preview' : 'Preview what the client sees'}</button>
            {p.status === 'approved' ? (
              <Link className="btn" to={`/clients/${clientId}/plan`}>Open plan</Link>
            ) : (
              <button className="btn" disabled={!canSend || send.isPending} onClick={() => send.mutate()}>
                {p.status === 'sent' || p.status === 'board' ? 'Resend link' : canSend ? 'Send to client' : `Send to client · ${failing + (p.signed_at ? 0 : 1)} fix${failing + (p.signed_at ? 0 : 1) === 1 ? '' : 'es'} left`}
              </button>
            )}
          </>
        }
      />
      <ErrorLine error={send.error || build.error} />
      {sentUrl && <OneTimeUrl url={sentUrl} label={`Approval link sent to ${d.approver?.name ?? 'the approver'}`} onClose={() => setSentUrl(null)} />}
      {approval && <div className="card pad" style={{ background: 'var(--ok-soft)', color: 'var(--ok-text)', fontSize: 14 }}><b>Option {approval.option_key} approved</b> by {approval.name}{approval.title ? `, ${approval.title}` : ''} · {shortDate(approval.at, { month: 'short', day: 'numeric', year: 'numeric' })} · <span className="mono">{approval.ref}</span></div>}
      {!approval && board && <div className="card pad" style={{ background: 'var(--warn-soft)', color: 'var(--warn-text)', fontSize: 14 }}><b>Sent for board approval</b> (Option {board.option_key}) by {board.name} · quote <span className="mono">{board.ref}</span>. The link stays open for the board decision.</div>}
      {!approval && d.link && <p className="muted" style={{ margin: 0, fontSize: 13 }}>Approval link: {d.link.status}{d.link.opened_at ? ` · opened ${shortDate(d.link.opened_at)}` : ''}{d.link.expires_at ? ` · expires ${shortDate(d.link.expires_at)}` : ''}</p>}

      {preview && (
        <section aria-label="Client preview" className="card" style={{ padding: 20, display: 'grid', gap: 16, background: 'var(--ground)' }}>
          <div className="dark" style={{ padding: 22 }}>
            <div className="eyebrow" style={{ color: 'var(--nav-text)' }}>Preview · {d.org.name} · {d.approver ? `secure link for ${d.approver.name}` : 'no approver on file'}</div>
            <h2 style={{ margin: '8px 0 0', fontFamily: 'var(--font-display)', fontSize: 28 }}>Your IT Health Check is ready</h2>
            <p style={{ margin: '8px 0 0', color: 'var(--nav-text)', lineHeight: 1.55 }}>{p.narrative.intro}</p>
          </div>
          <ClientOptionPicker options={d.options} totalGaps={sel.total_gaps} value={sel.key} onChange={(k) => editable && edit.mutate({ selected_option: k })} careRate={d.care_rate} />
          <p className="muted" style={{ margin: 0, fontSize: 14, lineHeight: 1.55 }}><b>Option {sel.key}:</b> {sel.summary}</p>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 24 }}><NextSteps /></div>
        </section>
      )}

      <section aria-label="Size tier" className="card" style={{ padding: '14px 18px', display: 'flex', alignItems: 'center', gap: 16, flexWrap: 'wrap' }}>
        <div style={{ fontSize: 14 }}><b>{d.tier.staff} staff</b> → size tier</div>
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          {d.tier.tiers.map((t: any) => (
            <span key={t.key} aria-current={t.active ? 'true' : undefined} style={{ height: 30, padding: '0 12px', borderRadius: 999, fontSize: 12, fontWeight: t.active ? 600 : 400, display: 'inline-flex', alignItems: 'center', background: t.active ? 'var(--accent)' : 'var(--surface)', color: t.active ? '#fff' : 'var(--muted)', border: t.active ? 0 : '1px solid var(--line)' }}>
              {t.label}{t.active ? ` · ${d.tier.base.label}` : ''}
            </span>
          ))}
        </div>
        <div className="muted" style={{ fontSize: 12, marginLeft: 'auto', maxWidth: 420, lineHeight: 1.4 }}>{d.tier.note} Rule: Business plans stop at 300 users; government cloud only if a contract or data type requires it.</div>
      </section>

      <section aria-label="Options" style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))', gap: 14 }}>
        {d.options.map((o: any) => {
          const on = o.key === sel.key;
          return (
            <button key={o.key} aria-pressed={on} disabled={edit.isPending || !['draft', 'signed', 'sent', 'board'].includes(p.status)} onClick={() => !on && edit.mutate({ selected_option: o.key })}
              style={{ textAlign: 'left', fontFamily: 'inherit', color: 'var(--ink)', cursor: 'pointer', borderRadius: 20, padding: 18, background: on ? 'var(--rule-fill)' : 'var(--surface)', border: on ? '2px solid var(--accent)' : '1px solid var(--line)', boxShadow: on ? '0 6px 20px rgba(41,82,227,0.12)' : undefined }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <span className="mono muted" style={{ fontSize: 12 }}>OPTION {o.key}{on ? ' · selected' : ''}</span>
                {o.recommended && <span style={{ height: 22, padding: '0 8px', borderRadius: 999, fontSize: 11, fontWeight: 600, display: 'inline-flex', alignItems: 'center', background: 'var(--accent)', color: '#fff' }}>Recommended</span>}
              </div>
              <div style={{ fontFamily: 'var(--font-display)', fontSize: 21, fontWeight: 700, marginTop: 6 }}>{o.title}</div>
              <div className="muted" style={{ fontSize: 13, marginTop: 4, lineHeight: 1.45, minHeight: 38 }}>{o.what}</div>
              <div style={{ marginTop: 12 }}><Meter n={o.gaps_closed} total={o.total_gaps} label={`Closes ${o.gaps_closed} of ${o.total_gaps} gaps`} /></div>
              <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12, marginTop: 6, gap: 8 }}><span>Closes <b>{o.gaps_closed} of {o.total_gaps}</b> gaps</span><span>Coverage after: <b>{pct(o.coverage_after)}</b></span></div>
              <dl style={{ borderTop: '1px solid var(--line2)', margin: '12px 0 0', paddingTop: 10, display: 'grid', gap: 7, fontSize: 13 }}>
                {[
                  ['Closes', o.gaps_closed === o.total_gaps ? `All ${o.total_gaps} gaps${o.key === 'C' ? ' + keeps them closed' : ''}` : o.gap_codes.join(' ')],
                  ['Microsoft / month', money(o.ms_monthly)],
                  ['KnackHook setup', money(o.setup)],
                  ['KnackHook monthly', khMonthly(o, d.care_rate)],
                  ['Timeline', o.timeline],
                ].map(([k, v]) => (
                  <div key={k} style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}><dt className="muted">{k}</dt><dd style={{ margin: 0, fontWeight: 700, textAlign: 'right' }}>{v}</dd></div>
                ))}
              </dl>
            </button>
          );
        })}
      </section>
      <ErrorLine error={edit.error} />

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 18, alignItems: 'flex-start' }}>
        <div style={{ flex: '999 1 560px', minWidth: 0, display: 'flex', flexDirection: 'column', gap: 14 }}>
          <section aria-label="Package" className="card" style={{ overflow: 'hidden' }}>
            <div style={{ padding: '14px 18px', borderBottom: '1px solid var(--line2)', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <h2 className="h2">Package for Option {sel.key} · click an option above</h2><span className="muted" style={{ fontSize: 12 }}>Every line closes a named gap</span>
            </div>
            <div className="table">
              <table>
                <thead><tr><th style={{ width: 150 }}>Need</th><th>Tool</th><th style={{ width: 120 }}>Closes</th><th style={{ width: 130 }}>Cost / month</th></tr></thead>
                <tbody>
                  {sel.stack.map((s: any, i: number) => {
                    const line = s.sku ? sel.lines.find((l: any) => l.sku === s.sku) : null;
                    return (
                      <tr key={i}>
                        <td style={{ fontWeight: 600 }}>{s.need}</td>
                        <td><div>{s.tool}</div><div className="muted" style={{ fontSize: 11 }}>{s.note}</div></td>
                        <td><span className="mono" style={{ fontSize: 11, color: 'var(--accent-text)' }}>{s.gaps.length ? s.gaps.join(' ') : 'all users'}</span></td>
                        <td>{s.kind === 'line'
                          ? line ? <Chip tone={line.price == null ? 'bad' : 'info'}>{money(line.total, line.total != null && line.total % 1 ? 2 : 0)}</Chip> : <Chip tone="neutral">—</Chip>
                          : <Chip tone={STACK_COST[s.kind].tone}>{STACK_COST[s.kind].label}</Chip>}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <div style={{ padding: '12px 18px', background: 'var(--nav)', color: '#fff', display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10, fontSize: 13 }}>
              <span className="mono">{msLines.map((l: any) => `${l.qty} × ${l.name.replace('Microsoft 365 ', '')} ${money(l.price, l.price != null && l.price % 1 ? 2 : 0)}`).join(' + ')}</span>
              <span>Microsoft subtotal <b style={{ fontFamily: 'var(--font-display)', fontSize: 22, marginLeft: 8 }}>{money(sel.ms_monthly, sel.ms_monthly != null && sel.ms_monthly % 1 ? 2 : 0)}</b></span>
            </div>
          </section>

          <section aria-label="License math" className="card" style={{ overflow: 'hidden' }}>
            <div style={{ padding: '14px 18px', borderBottom: '1px solid var(--line2)' }}><h2 className="h2" style={{ fontSize: 15 }}>License math and price sources</h2></div>
            <div className="table">
              <table>
                <thead><tr><th>Item</th><th>Qty</th><th>Price</th><th>Checked</th><th>Total</th></tr></thead>
                <tbody>
                  {[...msLines, ...khLines].map((l: any) => (
                    <tr key={l.sku}>
                      <td><div style={{ fontWeight: 600 }}>{l.name}</div><div className="mono muted" style={{ fontSize: 11 }}>{l.sku} · {l.source}</div>{l.note && <div className="muted" style={{ fontSize: 11 }}>{l.note}</div>}</td>
                      <td>{l.qty}</td>
                      <td>{money(l.price, l.price != null && l.price % 1 ? 2 : 0)} <span className="muted" style={{ fontSize: 11 }}>/ {l.unit}</span></td>
                      <td>{l.checked_on ? shortDate(l.checked_on, { month: 'short', day: 'numeric', year: 'numeric' }) : '—'}</td>
                      <td><b>{money(l.total, l.total != null && l.total % 1 ? 2 : 0)}</b></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div style={{ padding: '10px 18px', fontSize: 13, display: 'flex', gap: 18, flexWrap: 'wrap', borderTop: '1px solid var(--line2)' }}>
              <span>KnackHook setup <b>{money(sel.setup)}</b></span>
              <span>KnackHook monthly <b>{khMonthly(sel, d.care_rate)}</b></span>
              <span>Coverage after <b>{pct(sel.coverage_after)}</b></span>
            </div>
          </section>

          <Wording key={`${p.id}-${sel.key}-${p.updated_at}`} p={p} sel={sel} editable={editable} busy={edit.isPending} onSave={(b) => edit.mutate(b)} />
        </div>

        <aside style={{ flex: '1 1 320px', maxWidth: 380, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 14 }}>
          <section className="dark" aria-label="Checks before sending">
            <h2 className="h2" style={{ fontSize: 16 }}>Checks before sending</h2>
            {d.checks.map((c: any) => (
              <div key={c.code} style={{ display: 'flex', gap: 10, alignItems: 'flex-start', background: 'var(--nav2)', borderRadius: 12, padding: '10px 12px', marginTop: 8 }}>
                <span aria-hidden style={{ width: 10, height: 10, borderRadius: 999, background: c.passed ? '#4ADE80' : '#F87171', marginTop: 4, flex: 'none' }} />
                <div><div style={{ fontSize: 13, fontWeight: 600 }}>{c.passed ? 'Pass' : 'Fix'}: {c.label}</div><div style={{ fontSize: 11, color: 'var(--nav-muted)', marginTop: 2 }}>{c.detail}</div></div>
              </div>
            ))}
            <div style={{ display: 'flex', gap: 10, alignItems: 'flex-start', background: 'var(--nav2)', borderRadius: 12, padding: '10px 12px', marginTop: 8 }}>
              <span aria-hidden style={{ width: 10, height: 10, borderRadius: 999, background: p.signed_at ? '#4ADE80' : '#FBBF77', marginTop: 4, flex: 'none' }} />
              <div><div style={{ fontSize: 13, fontWeight: 600 }}>Reviewer signature</div><div style={{ fontSize: 11, color: 'var(--nav-muted)', marginTop: 2 }}>{p.signed_at ? `Signed by ${p.signed_by ?? 'reviewer'} · ${shortDate(p.signed_at, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}` : 'Waiting'}</div></div>
            </div>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 14 }}>
              {editable && <button className="btn2" disabled={edit.isPending} onClick={() => edit.mutate({ recalculate: true })}>Recalculate from engine</button>}
              {p.status === 'draft' && (
                <button className="btn" disabled={!d.all_passed || sign.isPending} onClick={() => sign.mutate()}>
                  {d.all_passed ? 'I reviewed this proposal · sign' : `Sign · ${failing} check${failing === 1 ? '' : 's'} failing`}
                </button>
              )}
            </div>
            <ErrorLine error={sign.error} />
          </section>

          <Panel title="Edit log">
            {d.edit_log.length === 0 ? <p className="muted" style={{ fontSize: 12 }}>No edits yet.</p> : d.edit_log.map((l: any, i: number) => (
              <div key={i} style={{ fontSize: 12, borderTop: '1px solid var(--line2)', padding: '8px 0', marginTop: 4 }}>
                <b>{l.who}</b> <span className="muted">{ACTION_LABEL[l.action] ?? l.action}{l.after?.selected_option ? ` · Option ${l.after.selected_option}` : ''}{l.after?.options ? ` · wording of Option ${[].concat(l.after.options).join(', ')}` : ''}{l.after?.recalculated ? ' · recalculated' : ''}{l.after?.signature === 'cleared' ? ' · signature cleared' : ''} · {shortDate(l.at, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}</span>
              </div>
            ))}
          </Panel>

          {['draft', 'signed', 'sent', 'board'].includes(p.status) && d.org.stage === 'proposal' && <SendBack clientId={clientId} onDone={refresh} />}
          {d.org.stage === 'proposal' && ['draft', 'signed'].includes(p.status) && (
            <button className="btn2" onClick={() => build.mutate(true)} disabled={build.isPending}>Build a new version from the latest analysis</button>
          )}
        </aside>
      </div>
      <p className="muted" style={{ margin: 0, fontSize: 12 }}>Microsoft list prices per user per month, annual; confirm with the reseller before sending. KnackHook fees come from the price sheet. Every price on this page is read from the price table with its checked date; a missing price shows [SOURCE NEEDED] and blocks sending.</p>
    </>
  );
}

function Wording({ p, sel, editable, busy, onSave }: { p: any; sel: any; editable: boolean; busy: boolean; onSave: (b: any) => void }) {
  const [intro, setIntro] = useState(p.narrative.intro ?? '');
  const [summary, setSummary] = useState(sel.summary ?? '');
  useEffect(() => { setIntro(p.narrative.intro ?? ''); setSummary(sel.summary ?? ''); }, [p.narrative.intro, sel.summary]);
  const dirty = intro !== (p.narrative.intro ?? '') || summary !== (sel.summary ?? '');
  return (
    <section aria-label="Client wording" className="card" style={{ padding: 18, display: 'grid', gap: 12 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
        <h2 className="h2" style={{ fontSize: 15 }}>What the client reads</h2>
        <span className="muted" style={{ fontSize: 12 }}>
          {p.narrative.source === 'claude' ? 'Written by Claude, validated' : p.narrative.source === 'edited' ? 'Edited by staff' : 'Standard wording'}
          {p.narrative.blocked ? ` · AI text blocked: ${p.narrative.blocked}` : ''} · cites {sel.cited.join(' ') || 'no gaps'}
        </span>
      </div>
      <label className="field">Introduction
        <textarea className="input" rows={3} value={intro} disabled={!editable} onChange={(e) => setIntro(e.target.value)} />
      </label>
      <label className="field">Option {sel.key} summary
        <textarea className="input" rows={3} value={summary} disabled={!editable} onChange={(e) => setSummary(e.target.value)} />
      </label>
      {editable && (
        <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
          <button className="btn" disabled={!dirty || busy || summary.trim().length < 10} onClick={() => onSave({ narrative: { intro, options: { [sel.key]: summary } } })}>Save wording</button>
          <span className="muted" style={{ fontSize: 12 }}>Do not write prices here; they come from the price table. Saving after signing clears the signature.</span>
        </div>
      )}
    </section>
  );
}

function SendBack({ clientId, onDone }: { clientId: string; onDone: () => void }) {
  const [reason, setReason] = useState('');
  const m = useMutation({ mutationFn: () => api(`/v1/clients/${clientId}/stage`, { method: 'POST', json: { to: 'analysis', reason } }), onSuccess: onDone });
  return (
    <Panel title="Send back to analysis">
      <form onSubmit={(e) => { e.preventDefault(); m.mutate(); }} style={{ display: 'grid', gap: 8, marginTop: 8 }}>
        <label className="field">Reason (required)
          <input className="input" value={reason} onChange={(e) => setReason(e.target.value)} />
        </label>
        <button className="btn2" disabled={!reason.trim() || m.isPending}>Send back</button>
        <ErrorLine error={m.error} />
      </form>
    </Panel>
  );
}
