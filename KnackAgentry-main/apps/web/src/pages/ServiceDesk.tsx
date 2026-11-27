import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { get, post, ApiProblem } from '../lib/api';
import { Chip, Empty, ErrorState, Loading, PageHead, RuleChip, Segmented, type Tone } from '../components/ui';

/**
 * Screen 10 · Service desk. Queue and request side by side, so a technician never loses their place.
 * Claude sorts and drafts; nothing reaches the client until a technician approves it.
 */

type Filter = 'all' | 'escalated' | 'needs_review' | 'records' | 'waiting';
const FILTERS: [Filter, string][] = [['all', 'All'], ['escalated', 'Escalated'], ['needs_review', 'Needs review'], ['records', 'Records'], ['waiting', 'Waiting']];
const LANE: Record<string, { edge: string; tone: Tone; bg: string }> = {
  escalated: { edge: 'var(--danger)', tone: 'crit', bg: 'var(--danger-soft)' },
  needs_review: { edge: 'var(--accent)', tone: 'info', bg: 'var(--surface)' },
  records: { edge: 'var(--warn)', tone: 'warn', bg: 'var(--surface)' },
  waiting: { edge: 'var(--line)', tone: 'neutral', bg: 'var(--surface)' },
};
const GUARD: Record<string, string> = { pass: '#4ADE80', warn: '#FBBF77', fail: '#F87171' };
const GUARD_TEXT: Record<string, string> = { pass: 'Pass', warn: 'Check', fail: 'Fail' };

export default function ServiceDesk(_props: { clientId?: string }) {
  const [sp, setSp] = useSearchParams();
  const filter = (FILTERS.some(([f]) => f === sp.get('filter')) ? sp.get('filter') : 'all') as Filter;
  const selected = sp.get('r');
  const selectedDraft = sp.get('draft');
  const q = useQuery({ queryKey: ['desk', filter], queryFn: () => get<any>(`/v1/desk?filter=${filter}`) });

  const setParam = (k: string, v: string | null) => {
    const next = new URLSearchParams(sp);
    if (v) next.set(k, v); else next.delete(k);
    if (k === 'r') next.delete('draft');
    setSp(next, { replace: k === 'filter' });
  };

  if (q.isLoading) return <Loading rows={4} />;
  if (q.error) return <ErrorState error={q.error} />;
  const d = q.data;
  const counts = d.counts as Record<Filter, number>;
  const openable = d.items.filter((i: any) => !i.href);
  const current = selected ?? openable[0]?.id ?? null;

  return (
    <>
      <PageHead
        eyebrow={`All clients · ${counts.all} open · ${counts.escalated} escalated · AI drafts wait for a technician`}
        title="Service desk"
        lede="Queue and request side by side. Claude sorts and drafts; nothing reaches the client until a technician approves it. Anything that looks like an attack skips the AI and opens an incident."
        actions={<Segmented label="Filter requests" value={filter} onChange={(v) => setParam('filter', v)} options={FILTERS.map(([v, l]) => ({ value: v, label: `${l} ${counts[v] ?? 0}` }))} />}
      />
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 18, alignItems: 'flex-start' }}>
        <section aria-label="Queue" className="card" style={{ flex: '1 1 320px', minWidth: 0, overflow: 'hidden' }}>
          {d.items.length === 0 ? (
            <div style={{ padding: 16 }}><Empty>{filter === 'all' ? 'No open requests. New requests from client request links appear here.' : 'Nothing in this filter right now.'}</Empty></div>
          ) : (
            <ul style={{ listStyle: 'none', margin: 0, padding: 0 }}>
              {d.items.map((it: any) => <QueueRow key={it.id} it={it} active={it.id === current} onPick={() => setParam('r', it.id)} />)}
            </ul>
          )}
        </section>
        <section aria-label="Request" style={{ flex: '3 1 480px', minWidth: 0, display: 'flex', flexDirection: 'column', gap: 14 }}>
          {current ? <RequestDetail id={current} draftId={current === selected ? selectedDraft : null} /> : <Empty>Pick a request from the queue.</Empty>}
        </section>
      </div>
      <p className="muted" style={{ margin: 0, fontSize: 12 }}>Organizations marked (sample) are fictional. Rule IDs starting KH- are KnackHook practice, not law.</p>
    </>
  );
}

function QueueRow({ it, active, onPick }: { it: any; active: boolean; onPick: () => void }) {
  const m = LANE[it.lane] ?? LANE.waiting;
  const statusText = it.lane === 'escalated' ? `Escalated${it.incident_ref ? ` → ${it.incident_ref}` : ''}`
    : it.lane === 'records' ? `Records${it.records_ref ? ` ${it.records_ref}` : ''}`
    : it.lane === 'waiting' ? 'Waiting on client' : 'Needs review';
  const due = it.lane === 'escalated' ? 'No AI draft'
    : it.lane === 'records' && it.five_day_due ? `5-day due ${new Date(it.five_day_due).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' })}`
    : it.reply_due ? `Due ${dueLabel(it.reply_due)}`
    : `Asked ${new Date(it.received_at).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}`;
  const body = (
    <>
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, alignItems: 'center' }}>
        <span className="mono" style={{ fontSize: 11, color: 'var(--muted)' }}>{it.ref} · {it.org}</span>
        <Chip tone={m.tone}>{statusText}</Chip>
      </div>
      <div style={{ fontSize: 14, fontWeight: 600, marginTop: 5 }}>{it.title}</div>
      <div style={{ display: 'flex', justifyContent: 'space-between', marginTop: 6, fontSize: 11, gap: 8 }}>
        <Chip tone="neutral">{it.category}</Chip>
        <span style={{ color: it.lane === 'escalated' ? 'var(--danger)' : 'var(--muted)', fontWeight: 600 }}>{due}</span>
      </div>
    </>
  );
  const style: React.CSSProperties = {
    display: 'block', width: '100%', textAlign: 'left', color: 'var(--ink)', padding: '13px 16px', border: 0, borderTop: '1px solid var(--line2)',
    background: active ? 'var(--accent-soft)' : m.bg, borderLeft: `4px solid ${active ? 'var(--accent)' : m.edge}`, cursor: 'pointer', font: 'inherit',
  };
  return (
    <li>
      {it.href ? <Link to={it.href} style={style} aria-label={`${it.ref} ${it.org}: ${it.title}. Opens the ${it.lane === 'escalated' ? 'incident' : 'records request'}`}>{body}</Link>
        : <button type="button" style={style} onClick={onPick} aria-current={active ? 'true' : undefined}>{body}</button>}
    </li>
  );
}

function RequestDetail({ id, draftId }: { id: string; draftId: string | null }) {
  const qc = useQueryClient();
  const draftQuery = draftId ? `?draft_id=${encodeURIComponent(draftId)}` : '';
  const q = useQuery({ queryKey: ['request', id, draftId], queryFn: () => get<any>(`/v1/requests/${id}${draftQuery}`) });
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState('');
  const [minutes, setMinutes] = useState(10);
  const [nextStatus, setNextStatus] = useState<'closed' | 'waiting'>('closed');
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  useEffect(() => { setEditing(false); setMsg(null); setMinutes(10); setNextStatus('closed'); }, [id]);

  const decide = useMutation({
    mutationFn: (decision: 'approve' | 'edit' | 'reject') =>
      post<any>(`/v1/requests/${id}/decision`, { decision, minutes, next_status: nextStatus, ...(decision === 'edit' ? { reply: text } : {}) }),
    onSuccess: (r, decision) => {
      setEditing(false);
      setMsg({ ok: true, text: decision === 'reject' ? 'Draft rejected. Write the reply with Edit.' : `Reply ${r.sent ? 'queued to the requester' : 'recorded'}; request is now ${r.status === 'waiting' ? 'waiting on the client' : 'closed'}. ${minutes} min logged.` });
      qc.invalidateQueries({ queryKey: ['request', id] });
      qc.invalidateQueries({ queryKey: ['desk'] });
      qc.invalidateQueries({ queryKey: ['desk-count'] });
    },
    onError: (e) => setMsg({ ok: false, text: e instanceof ApiProblem ? e.message : 'Could not save the decision' }),
  });

  if (q.isLoading) return <Loading rows={2} />;
  if (q.error) return <ErrorState error={q.error} />;
  const { request: r, draft, time, decisions, models, redacted_description } = q.data;
  const closed = r.status === 'closed';
  const usable = draft && !draft.blocked && !draft.rejected;
  const used = Math.round((time.month_minutes / 60) * 10) / 10;

  return (
    <>
      <div className="card" style={{ padding: '18px 20px' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
          <div style={{ minWidth: 0 }}>
            <div className="mono" style={{ fontSize: 12, color: 'var(--muted)' }}>{r.ref} · {r.org_name} · {r.requester_name} · {new Date(r.received_at).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}</div>
            <h2 style={{ fontSize: 20, fontWeight: 700, margin: '4px 0 0' }}>{firstLine(r.description)}</h2>
          </div>
          <div style={{ display: 'flex', gap: 6, alignItems: 'flex-start', flexWrap: 'wrap' }}>
            <Chip tone="info">{r.category ?? r.kind}</Chip>
            <Chip tone={r.urgency === 'urgent' ? 'bad' : r.urgency === 'high' ? 'warn' : 'neutral'}>{r.urgency === 'urgent' ? "Can't work" : r.urgency === 'high' ? 'Deadline at risk' : 'Normal'}</Chip>
            {q.data.reply_due && <Chip tone="warn">Due {dueLabel(q.data.reply_due)}</Chip>}
            {closed && <Chip tone="ok">Closed</Chip>}
            {r.status === 'waiting' && <Chip tone="neutral">Waiting on client</Chip>}
          </div>
        </div>
        <div style={{ background: 'var(--table-head)', border: '1px solid var(--line2)', borderRadius: 12, padding: '12px 14px', marginTop: 12, fontSize: 14, lineHeight: 1.55 }}>
          “{redacted_description}”
          <div className="muted" style={{ fontSize: 11, marginTop: 6 }}>
            {draft?.redaction_note ?? 'Shown with secrets and codes removed.'}{r.screenshot_key ? ' · Screenshot attached (stored as a placeholder key).' : ''}
          </div>
        </div>
      </div>

      {r.incident && (
        <div className="error" role="note">
          Security words in this request opened <Link to={r.incident.href}><b>{r.incident.ref}</b>: {r.incident.title}</Link>. Escalations never get an AI draft; work it from the incident.
        </div>
      )}
      {r.records && (
        <div className="card pad" role="note" style={{ background: 'var(--warn-soft)', borderColor: 'var(--warn-soft)', color: 'var(--warn-text)' }}>
          This is a public records request. The 5-day clock runs on <Link to={r.records.href}><b>{r.records.ref}</b></Link>{r.records.five_day_due ? ` (due ${new Date(r.records.five_day_due).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' })})` : ''}. No AI draft here.
        </div>
      )}

      {!r.incident && !r.records && (
        <div className="card" style={{ overflow: 'hidden' }}>
          <div style={{ padding: '14px 20px', borderBottom: '1px solid var(--line2)', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <h2 className="h2">Draft reply and steps</h2>
            <span className="mono" style={{ fontSize: 11, color: 'var(--muted)' }}>{models.draft} · sorted by {models.sort}{draft?.prompt_version ? ` · ${draft.prompt_version}` : ''}</span>
          </div>
          {!draft ? (
            <div style={{ padding: 18 }}><Empty>No AI draft for this request. Use Edit to write the reply.</Empty></div>
          ) : (
            <div style={{ display: 'flex', flexWrap: 'wrap' }}>
              <div style={{ flex: '1 1 300px', padding: '16px 20px', borderRight: '1px solid var(--line2)', minWidth: 0 }}>
                <Th>Reply to requester</Th>
                {draft.blocked ? (
                  <p className="error" style={{ marginTop: 8 }}>The AI draft was blocked by the validator and is not shown. Write the reply with Edit.</p>
                ) : editing ? (
                  <label className="field" style={{ marginTop: 8 }}>
                    <span className="sr-only">Edited reply</span>
                    <textarea className="input" rows={7} value={text} onChange={(e) => setText(e.target.value)} />
                  </label>
                ) : (
                  <p style={{ fontSize: 13, lineHeight: 1.6, margin: '8px 0 0', color: 'var(--neutral-text)', textDecoration: draft.rejected ? 'line-through' : undefined }}>{draft.reply}</p>
                )}
                {draft.rejected && <p className="muted" style={{ fontSize: 12 }}>Draft rejected. Write the reply with Edit.</p>}
                <Th style={{ marginTop: 14 }}>Technician steps</Th>
                <ol style={{ listStyle: 'none', margin: 0, padding: 0 }}>
                  {draft.steps.map((s: any) => (
                    <li key={s.n} style={{ display: 'flex', gap: 8, marginTop: 8, fontSize: 13, lineHeight: 1.45 }}>
                      <span aria-hidden style={{ width: 20, height: 20, borderRadius: 999, background: 'var(--accent-soft)', color: 'var(--accent-text)', fontSize: 11, fontWeight: 700, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', flex: 'none' }}>{s.n}</span>
                      <span>{s.text} {s.rule_ids.map((id: string) => <RuleChip key={id} id={id} />)}</span>
                    </li>
                  ))}
                </ol>
              </div>
              <div style={{ flex: '1 1 240px', padding: '16px 20px', background: 'var(--nav)', color: '#FFFFFF', minWidth: 0 }}>
                <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--nav-muted)', textTransform: 'uppercase', letterSpacing: '.5px' }}>Guardrail checks</div>
                <ul style={{ listStyle: 'none', margin: 0, padding: 0 }}>
                  {draft.guardrails.map((g: any) => (
                    <li key={g.label} style={{ display: 'flex', gap: 8, alignItems: 'flex-start', marginTop: 9, fontSize: 13 }}>
                      <span aria-hidden style={{ width: 10, height: 10, borderRadius: 999, background: GUARD[g.status], marginTop: 4, flex: 'none' }} />
                      <div>{g.label} <span style={{ fontSize: 11, color: GUARD[g.status], fontWeight: 600 }}>· {GUARD_TEXT[g.status]}</span><div style={{ fontSize: 11, color: 'var(--nav-muted)' }}>{g.note}</div></div>
                    </li>
                  ))}
                </ul>
              </div>
            </div>
          )}
          {!draft && editing && (
            <div style={{ padding: '0 20px 16px' }}>
              <label className="field">Reply to requester
                <textarea className="input" rows={7} value={text} onChange={(e) => setText(e.target.value)} />
              </label>
            </div>
          )}
          {!closed && (
            <div style={{ padding: '14px 20px', borderTop: '1px solid var(--line2)', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
              <div style={{ display: 'flex', gap: 14, alignItems: 'center', fontSize: 13, flexWrap: 'wrap' }}>
                {draft && !draft.blocked && <span>Draft quality <b>{draft.quality} / 5</b></span>}
                <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>Time (min)
                  <input className="input mono" type="number" min={0} max={600} value={minutes} onChange={(e) => setMinutes(Math.max(0, Math.min(600, Number(e.target.value) || 0)))} style={{ width: 80 }} />
                </label>
                <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>Then
                  <select className="input" value={nextStatus} onChange={(e) => setNextStatus(e.target.value as any)} style={{ width: 'auto' }}>
                    <option value="closed">Close</option>
                    <option value="waiting">Wait for client</option>
                  </select>
                </label>
                <span className="muted">{time.request_minutes} min on this request · {used} h of {time.monthly_hours} h plan this month</span>
              </div>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                {usable && <button className="btn2" disabled={decide.isPending} onClick={() => decide.mutate('reject')}>Reject</button>}
                {editing ? (
                  <>
                    <button className="btn2" onClick={() => setEditing(false)}>Cancel</button>
                    <button className="btn" disabled={decide.isPending || text.trim().length < 10} onClick={() => decide.mutate('edit')}>Send edited reply</button>
                  </>
                ) : (
                  <button className="btn2" onClick={() => { setText(usable ? draft.reply : ''); setEditing(true); }}>Edit</button>
                )}
                {usable && !editing && <button className="btn" disabled={decide.isPending} onClick={() => decide.mutate('approve')}>Approve and send</button>}
              </div>
            </div>
          )}
        </div>
      )}

      {msg && <div className={msg.ok ? 'card pad' : 'error'} role={msg.ok ? 'status' : 'alert'} style={msg.ok ? { background: 'var(--ok-soft)', color: 'var(--ok-text)', borderColor: 'var(--ok-soft)' } : undefined}>{msg.text}</div>}

      {decisions.length > 0 && (
        <div className="card pad">
          <h2 className="h2" style={{ fontSize: 15 }}>History</h2>
          <ul style={{ listStyle: 'none', margin: '8px 0 0', padding: 0, fontSize: 13 }}>
            {decisions.map((x: any, i: number) => (
              <li key={i} style={{ borderTop: '1px solid var(--line2)', padding: '8px 0' }}>
                <b>{x.decision === 'approve' ? 'Approved and sent' : x.decision === 'edit' ? 'Edited and sent' : 'Draft rejected'}</b>
                <span className="muted"> · {x.decided_by ?? 'staff'} · {new Date(x.at).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}</span>
                {x.final_reply && <div style={{ marginTop: 4, color: 'var(--neutral-text)' }}>{x.final_reply}</div>}
              </li>
            ))}
          </ul>
        </div>
      )}
    </>
  );
}

function Th({ children, style }: { children: React.ReactNode; style?: React.CSSProperties }) {
  return <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--muted)', textTransform: 'uppercase', letterSpacing: '.5px', ...style }}>{children}</div>;
}

function firstLine(s: string) {
  const t = s.split(/(?<=[.!?])\s/)[0];
  return t.length > 90 ? `${t.slice(0, 87)}…` : t;
}

function dueLabel(iso: string) {
  const d = new Date(iso);
  const now = new Date();
  if (d < now) return 'now (overdue)';
  if (d.toDateString() === now.toDateString()) return d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
  return d.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' });
}
