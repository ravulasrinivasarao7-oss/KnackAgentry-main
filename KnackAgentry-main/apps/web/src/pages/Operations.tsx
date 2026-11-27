import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { get, patch, post, ApiProblem } from '../lib/api';
import { Chip, Empty, ErrorState, Kpi, Loading, PageHead, money, shortDate, toneColor } from '../components/ui';

/**
 * Screen 12 · Operations: people, devices, licenses, routines.
 * A leaver cannot complete while a records hold covers that person; overdue recurring checks show on Home.
 */
export default function Operations({ clientId }: { clientId: string }) {
  const qc = useQueryClient();
  const key = ['ops', clientId];
  const q = useQuery({ queryKey: key, queryFn: () => get<any>(`/v1/clients/${clientId}/ops`) });
  const [adding, setAdding] = useState(false);
  const refresh = () => { qc.invalidateQueries({ queryKey: key }); qc.invalidateQueries({ queryKey: ['home'] }); };

  if (q.isLoading) return <Loading rows={4} />;
  if (q.error) return <ErrorState error={q.error} />;
  const d = q.data;
  const open = d.people.filter((p: any) => p.state === 'open').length;

  return (
    <>
      <PageHead
        eyebrow={`${d.org.name} · ${new Date().toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' })}`}
        title="Operations: people, devices, licenses, routines"
        lede="Day-to-day IT for the client. KnackAgentry builds checklists from templates; a technician approves anything that changes access. Recurring checks feed the posture score and the quarterly report."
        actions={<button className="btn" onClick={() => setAdding((v) => !v)} aria-expanded={adding}>Add joiner or leaver</button>}
      />
      {adding && <StartLifecycle clientId={clientId} onDone={() => { setAdding(false); refresh(); }} />}

      <section aria-label="Health" style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: 12 }}>
        {d.tiles.map((t: any) => (
          <Kpi key={t.key} label={t.label} note={t.note} color={t.value == null ? 'var(--muted)' : toneColor[t.tone] ?? 'var(--ink)'}
            value={t.value ?? <span style={{ fontSize: 15, fontWeight: 600 }}>No data yet</span>} />
        ))}
      </section>

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 18, alignItems: 'flex-start' }}>
        <section className="card pad" aria-labelledby="people-h" style={{ flex: '1 1 320px', minWidth: 0 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <h2 id="people-h" className="h2">Joiners and leavers</h2>
            <Chip tone="info">{open} active</Chip>
          </div>
          {d.people.length === 0 && <div style={{ marginTop: 12 }}><Empty>No joiners or leavers yet. Use “Add joiner or leaver” when someone starts or leaves.</Empty></div>}
          {d.people.map((p: any) => <Checklist key={p.id} p={p} clientId={clientId} onChange={refresh} />)}
        </section>

        <section className="card" aria-labelledby="dev-h" style={{ flex: '1 1 320px', minWidth: 0, overflow: 'hidden' }}>
          <div style={{ padding: '14px 18px', borderBottom: '1px solid var(--line2)', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
            <h2 id="dev-h" className="h2">Devices</h2>
            <span className="muted" style={{ fontSize: 13 }}>{d.devices.length} · exceptions first</span>
          </div>
          {d.devices.length === 0 ? (
            <div style={{ padding: 18 }}><Empty>No devices yet. They appear after the first Intune sync.</Empty></div>
          ) : (
            <ul style={{ listStyle: 'none', margin: 0, padding: 0 }}>
              {d.devices.map((x: any) => (
                <li key={x.id} style={{ display: 'grid', gridTemplateColumns: 'minmax(0,1fr) auto auto', gap: 8, padding: '10px 18px', borderTop: '1px solid var(--line2)', alignItems: 'center' }}>
                  <div style={{ minWidth: 0 }}>
                    <div style={{ fontSize: 13, fontWeight: 600 }}>{x.name}</div>
                    <div className="muted" style={{ fontSize: 11 }}>{x.owner ?? 'Unassigned'} · {x.os ?? 'Unknown OS'}</div>
                    {x.exception && <div style={{ fontSize: 11, color: 'var(--warn-text)', fontWeight: 600 }}>{x.exception}</div>}
                  </div>
                  <Chip tone={x.encrypted === true ? 'ok' : x.encrypted === false ? 'bad' : 'neutral'}>{x.encrypted === true ? 'Encrypted' : x.encrypted === false ? 'Not encrypted' : 'N/A'}</Chip>
                  <Chip tone={x.patch_age_days == null ? 'neutral' : x.patch_age_days <= 14 ? 'ok' : 'warn'}>{x.patch_age_days == null ? 'Patch unknown' : x.patch_age_days <= 14 ? 'Current' : x.patch_age_days > 60 ? `${Math.round(x.patch_age_days / 30)} months` : `${x.patch_age_days} days`}</Chip>
                </li>
              ))}
            </ul>
          )}
        </section>

        <aside style={{ flex: '1 1 280px', minWidth: 0, display: 'flex', flexDirection: 'column', gap: 14 }}>
          <Recurring items={d.recurring} onChange={refresh} />
          <Licenses items={d.licenses} />
          <section className="card" style={{ padding: 16 }} aria-labelledby="pol-h">
            <h2 id="pol-h" className="h2" style={{ fontSize: 15 }}>Policy sign-offs</h2>
            {d.policies.length === 0 ? <p className="muted" style={{ fontSize: 13, margin: '8px 0 0' }}>No policies sent for signature yet.</p> : d.policies.map((p: any) => (
              <div key={p.policy} style={{ display: 'flex', justifyContent: 'space-between', fontSize: 13, marginTop: 9, gap: 8 }}>
                <span>{p.policy}</span><Chip tone={p.signed === p.total ? 'ok' : 'warn'}>{p.signed} of {p.total}</Chip>
              </div>
            ))}
          </section>
        </aside>
      </div>
      <p className="muted" style={{ margin: 0, fontSize: 12 }}>Organizations marked (sample) are fictional. Prices come from the price table with the date they were checked.</p>
    </>
  );
}

function StartLifecycle({ clientId, onDone }: { clientId: string; onDone: () => void }) {
  const [kind, setKind] = useState<'joiner' | 'leaver'>('joiner');
  const [person, setPerson] = useState('');
  const m = useMutation({ mutationFn: () => post(`/v1/clients/${clientId}/lifecycle`, { kind, person }), onSuccess: onDone });
  return (
    <form className="card pad" onSubmit={(e) => { e.preventDefault(); m.mutate(); }} style={{ display: 'flex', gap: 12, flexWrap: 'wrap', alignItems: 'flex-end' }}>
      <label className="field" style={{ flex: '0 1 180px' }}>Type
        <select className="input" value={kind} onChange={(e) => setKind(e.target.value as any)}>
          <option value="joiner">Joiner (starting)</option>
          <option value="leaver">Leaver (leaving)</option>
        </select>
      </label>
      <label className="field" style={{ flex: '1 1 240px' }}>Person or role
        <input className="input" value={person} onChange={(e) => setPerson(e.target.value)} placeholder="e.g. Seasonal billing clerk" required minLength={2} />
      </label>
      <button className="btn" disabled={m.isPending || person.trim().length < 2}>Start checklist</button>
      {kind === 'leaver' && <p className="muted" style={{ flexBasis: '100%', margin: 0, fontSize: 12 }}>Leaver checklists start with “Check records holds”. A leaver cannot complete while a hold covers that person.</p>}
      {m.error && <div className="error" role="alert" style={{ flexBasis: '100%' }}>{m.error instanceof ApiProblem ? m.error.message : 'Could not start the checklist'}</div>}
    </form>
  );
}

function Checklist({ p, clientId, onChange }: { p: any; clientId: string; onChange: () => void }) {
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState<number | null>(null);
  const tick = async (n: number, done: boolean) => {
    setErr(null); setBusy(n);
    try { await patch(`/v1/lifecycle/${p.id}/items/${n}`, { done }); onChange(); } catch (e) { setErr(e instanceof ApiProblem ? e.message : 'Could not save'); }
    setBusy(null);
  };
  const leaver = p.kind === 'leaver';
  return (
    <div style={{ border: '1px solid var(--line)', borderRadius: 14, padding: 13, marginTop: 12, opacity: p.state === 'done' ? 0.75 : 1 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
        <div>
          <div style={{ fontSize: 15, fontWeight: 600 }}>{p.person}</div>
          <div className="muted" style={{ fontSize: 12 }}>{p.state === 'done' ? `Completed ${shortDate(p.completed_at)}` : `Started ${shortDate(p.started_at, { weekday: 'short', month: 'short', day: 'numeric' })}`}</div>
        </div>
        <Chip tone={p.state === 'done' ? 'neutral' : leaver ? 'warn' : 'ok'}>{leaver ? 'Leaver' : 'Joiner'}{p.state === 'done' ? ' · done' : ''}</Chip>
      </div>
      {p.holds?.length > 0 && (
        <div role="note" style={{ marginTop: 10, background: 'var(--warn-soft)', color: 'var(--warn-text)', borderRadius: 10, padding: '8px 10px', fontSize: 12, lineHeight: 1.45 }}>
          Records hold{p.holds[0].records_ref ? ` ${p.holds[0].records_ref}` : ''} covers this person ({p.holds[0].scope}). Keep mail and files; this checklist cannot complete until the hold is released on <Link to={`/clients/${clientId}/records`}>Records</Link>.
        </div>
      )}
      <ul style={{ listStyle: 'none', margin: '6px 0 0', padding: 0 }}>
        {p.items.map((it: any, n: number) => (
          <li key={n}>
            <label style={{ display: 'flex', gap: 10, alignItems: 'center', fontSize: 13, minHeight: 44, cursor: 'pointer', color: it.done ? 'var(--muted)' : 'var(--ink)' }}>
              <input type="checkbox" checked={it.done} disabled={busy !== null} onChange={(e) => tick(n, e.target.checked)} style={{ width: 18, height: 18, accentColor: 'var(--ok)', flex: 'none' }} />
              <span style={{ textDecoration: it.done ? 'line-through' : undefined }}>{it.label}</span>
            </label>
          </li>
        ))}
      </ul>
      {err && <div className="error" role="alert" style={{ fontSize: 13 }}>{err}</div>}
    </div>
  );
}

const DUE_COLOR: Record<string, string> = { overdue: '#F87171', due: '#FBBF77', ok: '#C9D2E0' };

function Recurring({ items, onChange }: { items: any[]; onChange: () => void }) {
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const run = async (id: string) => {
    setErr(null); setBusy(id);
    try { await patch(`/v1/recurring-jobs/${id}`, {}); onChange(); } catch (e) { setErr(e instanceof ApiProblem ? e.message : 'Could not save'); }
    setBusy(null);
  };
  return (
    <section className="dark" style={{ padding: 16 }} aria-labelledby="rec-h">
      <h2 id="rec-h" className="h2" style={{ fontSize: 15 }}>Recurring checks</h2>
      {items.length === 0 && <p style={{ fontSize: 13, color: 'var(--nav-text)', margin: '8px 0 0' }}>No recurring checks scheduled yet. They are set up at hand-off to Supported.</p>}
      <ul style={{ listStyle: 'none', margin: 0, padding: 0 }}>
        {items.map((r) => (
          <li key={r.id} style={{ background: 'var(--nav2)', borderRadius: 10, padding: '9px 11px', display: 'flex', justifyContent: 'space-between', gap: 8, alignItems: 'center', marginTop: 7 }}>
            <div style={{ minWidth: 0 }}>
              <div style={{ fontSize: 13, fontWeight: 600 }}>{r.name}</div>
              <div style={{ fontSize: 11, color: 'var(--nav-muted)' }}>{r.cadence}{r.last_run_on ? ` · last ${shortDate(`${r.last_run_on}T12:00:00`)}` : ''}</div>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flex: 'none' }}>
              <span style={{ fontSize: 12, fontWeight: 600, color: DUE_COLOR[r.status] }}>
                {r.status === 'overdue' ? 'Overdue' : shortDate(`${r.next_due_on}T12:00:00`)}
              </span>
              <button type="button" className="btn2" style={{ height: 36, padding: '0 10px', fontSize: 12 }} disabled={busy === r.id} onClick={() => run(r.id)} aria-label={`Mark ${r.name} as run today`}>Mark run</button>
            </div>
          </li>
        ))}
      </ul>
      {err && <div className="error" role="alert" style={{ marginTop: 8 }}>{err}</div>}
    </section>
  );
}

function Licenses({ items }: { items: any[] }) {
  const savings = items.filter((l) => l.monthly_saving);
  return (
    <section className="card" style={{ padding: 16 }} aria-labelledby="lic-h">
      <h2 id="lic-h" className="h2" style={{ fontSize: 15 }}>Licenses</h2>
      {items.length === 0 && <p className="muted" style={{ fontSize: 13, margin: '8px 0 0' }}>No licenses yet. They appear after the first Microsoft 365 sync.</p>}
      {items.map((l) => {
        const pct = l.total ? Math.round((l.assigned / l.total) * 100) : 0;
        const gb = /backup/i.test(l.name);
        return (
          <div key={l.id} style={{ marginTop: 10 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 13, gap: 8 }}>
              <span>{l.name.replace(/^Microsoft 365 /, '')}</span><span className="mono">{gb ? `~${l.assigned} GB` : `${l.assigned} of ${l.total}`}</span>
            </div>
            <div role="img" aria-label={`${pct}% in use`} style={{ height: 6, background: 'var(--line2)', borderRadius: 999, marginTop: 4, overflow: 'hidden' }}>
              <span style={{ display: 'block', height: '100%', width: `${pct}%`, background: gb ? 'var(--accent)' : l.unused ? 'var(--warn)' : 'var(--ok)' }} />
            </div>
          </div>
        );
      })}
      {savings.map((l) => (
        <div key={l.id} style={{ fontSize: 12, color: 'var(--warn-text)', marginTop: 10, fontWeight: 600, lineHeight: 1.45 }}>
          {l.unused} unused {l.name.replace(/^Microsoft 365 /, '')} seat{l.unused === 1 ? '' : 's'}: {l.saving_note ? `${l.saving_note.replace(/\.$/, '').toLowerCase()}, ` : 'remove at renewal, '}saves {money(l.monthly_saving)} a month
          <span className="muted" style={{ fontWeight: 400 }}> (price checked {shortDate(l.price_checked_on, { month: 'short', day: 'numeric', year: 'numeric' })})</span>
        </div>
      ))}
    </section>
  );
}
