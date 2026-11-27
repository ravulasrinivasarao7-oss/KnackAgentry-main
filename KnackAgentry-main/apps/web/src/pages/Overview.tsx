import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { get, post, ApiProblem } from '../lib/api';
import { Chip, Empty, ErrorState, Kpi, Loading, PageHead, RuleChip, shortDate, toneColor, type Tone } from '../components/ui';
import { Radar } from '../components/supported/Radar';
import { ContactDetails } from '../components/ContactDetails';

/** Screen 9 · Client overview: everything about a supported client on one page. Every tile opens the screen that owns the detail. */

const STATUS: Record<string, { label: string; tone: Tone }> = {
  pass: { label: 'Pass', tone: 'ok' }, partial: { label: 'Warn', tone: 'warn' }, fail: { label: 'Fail', tone: 'bad' }, unknown: { label: 'Unknown', tone: 'neutral' },
};

export default function Overview({ clientId }: { clientId: string }) {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['overview', clientId], queryFn: () => get<any>(`/v1/clients/${clientId}/overview`) });
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const recheck = useMutation({
    mutationFn: () => post<any>(`/v1/clients/${clientId}/analysis`),
    onSuccess: () => {
      setMsg({ ok: true, text: 'Re-check started. Coverage and gaps update when the run finishes.' });
      qc.invalidateQueries({ queryKey: ['overview', clientId] });
      qc.invalidateQueries({ queryKey: ['client', clientId] });
    },
    onError: (e) => setMsg({ ok: false, text: e instanceof ApiProblem ? e.message : 'Could not start the re-check' }),
  });

  if (q.isLoading) return <Loading rows={4} />;
  if (q.error) return <ErrorState error={q.error} />;
  const d = q.data;
  const since = d.supported_since ? ` · supported since ${shortDate(d.supported_since, { month: 'short', year: 'numeric' })}` : '';

  return (
    <>
      <PageHead
        eyebrow={`${d.org.name} · ${d.org.type} · ${d.org.staff_count ?? '?'} staff${since}`}
        title={d.org.name.replace(' (sample)', '')}
        lede="Everything about this client on one page: how well it meets its standards, its security posture, backup, records and support use. Every tile opens the screen that owns the detail."
        actions={
          <button className="btn" onClick={() => { setMsg(null); recheck.mutate(); }} disabled={recheck.isPending}>
            {recheck.isPending ? 'Starting…' : 'Run re-check now'}
          </button>
        }
      />
      {msg && <div className={msg.ok ? 'card pad' : 'error'} role={msg.ok ? 'status' : 'alert'} style={msg.ok ? { color: 'var(--ok-text)', background: 'var(--ok-soft)', borderColor: 'var(--ok-soft)' } : undefined}>{msg.text}</div>}

      <section aria-label="Scorecards" style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: 12 }}>
        {d.tiles.map((t: any) => (
          <Kpi key={t.key} label={t.label} href={t.href} note={t.note} color={t.value == null ? 'var(--muted)' : toneColor[t.tone] ?? 'var(--ink)'}
            value={t.value ?? <span style={{ fontSize: 15, fontWeight: 600 }}>No data yet</span>} />
        ))}
      </section>

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 18, alignItems: 'flex-start' }}>
        <section id="posture" className="dark" aria-labelledby="posture-h" style={{ flex: '1 1 340px', minWidth: 0 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <h2 id="posture-h" className="h2" style={{ fontSize: 16 }}>Security posture</h2>
            {d.posture.score != null && <span style={{ fontFamily: 'var(--font-display)', fontSize: 22, fontWeight: 700 }}>{d.posture.score}</span>}
          </div>
          <div style={{ fontSize: 11, color: 'var(--nav-muted)', marginTop: 2 }}>NIST CSF 2.0 functions · KnackHook rating, not an official score</div>
          {d.posture.score == null ? (
            <p style={{ color: 'var(--nav-text)', fontSize: 14, lineHeight: 1.55, border: '1.5px dashed var(--nav-active)', borderRadius: 14, padding: 16, marginTop: 14 }}>
              No live checks yet. The radar appears after the Microsoft 365 connection reads sign-ins, devices, licenses and sharing (every 6 hours, set up in Plan phase 0).
            </p>
          ) : (
            <>
              <Radar points={d.posture.radar} />
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8, marginTop: 6 }}>
                {d.posture.feeds.map((f: any) => (
                  <div key={f.label} style={{ background: 'var(--nav2)', borderRadius: 10, padding: '8px 10px' }}>
                    <div style={{ fontSize: 10, color: 'var(--nav-muted)' }}>{f.label}</div>
                    <div style={{ fontSize: 14, fontWeight: 600 }}>{f.label === 'Last check' ? timeLabel(f.value) : f.value}</div>
                  </div>
                ))}
              </div>
            </>
          )}
        </section>

        <section className="card" aria-labelledby="checks-h" style={{ flex: '2 1 420px', minWidth: 0, overflow: 'hidden' }}>
          <div style={{ padding: '14px 18px', borderBottom: '1px solid var(--line2)', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <h2 id="checks-h" className="h2">Live checks</h2>
            <span className="muted" style={{ fontSize: 12 }}>every 6 hours{d.posture.last_checked_at ? ` · last ${timeLabel(d.posture.last_checked_at)}` : ''}</span>
          </div>
          {d.checks.length === 0 ? (
            <div style={{ padding: 18 }}><Empty>No checks have run for this client yet. Each check will name its source system, the time it ran and the rules it tests.</Empty></div>
          ) : (
            <ul style={{ listStyle: 'none', margin: 0, padding: 0 }}>
              {d.checks.map((c: any) => (
                <li key={c.key} style={{ display: 'grid', gridTemplateColumns: '64px minmax(0,1fr) auto', gap: 10, padding: '10px 18px', borderTop: '1px solid var(--line2)', alignItems: 'center' }}>
                  <Chip tone={STATUS[c.status]?.tone}>{STATUS[c.status]?.label ?? c.status}</Chip>
                  <div style={{ minWidth: 0 }}>
                    <div style={{ fontSize: 13, fontWeight: 600 }}>{c.label}</div>
                    <div className="muted" style={{ fontSize: 11, display: 'flex', flexWrap: 'wrap', gap: 4, alignItems: 'center', marginTop: 2 }}>
                      <span>{c.source}{c.csf_function ? ` · CSF ${c.csf_function}` : ''} ·</span>
                      {c.requirement_ids.map((r: string) => <RuleChip key={r} id={r} />)}
                    </div>
                  </div>
                  {c.href ? (
                    <Link to={c.href} style={{ fontSize: 12, fontWeight: 600, minHeight: 44, display: 'inline-flex', alignItems: 'center' }}>{c.action}</Link>
                  ) : (
                    <span className="muted" style={{ fontSize: 12 }}>{c.action ?? 'None'}</span>
                  )}
                </li>
              ))}
            </ul>
          )}
        </section>

        <aside style={{ flex: '1 1 260px', minWidth: 0, display: 'flex', flexDirection: 'column', gap: 14 }}>
          <section className="card" style={{ padding: 16 }} aria-labelledby="env-h">
            <h2 id="env-h" className="h2" style={{ fontSize: 15 }}>Environment</h2>
            {d.environment.length === 0 ? (
              <p className="muted" style={{ fontSize: 13, margin: '8px 0 0' }}>Licenses and devices appear after the first Microsoft 365 sync.</p>
            ) : d.environment.map((e: any) => (
              <div key={e.k} style={{ display: 'flex', justifyContent: 'space-between', gap: 8, fontSize: 12, borderTop: '1px solid var(--line2)', padding: '7px 0', marginTop: 3 }}>
                <span className="muted">{e.k}</span><b style={{ textAlign: 'right' }}>{e.v}</b>
              </div>
            ))}
          </section>
          <section className="card" style={{ padding: 16 }} aria-labelledby="contacts-h">
            <h2 id="contacts-h" className="h2" style={{ fontSize: 15 }}>Contacts and approval rule</h2>
            <ContactDetails contacts={d.contacts} approvalRule={d.approval_rule} approverOnFile={d.approver_on_file} />
          </section>
          <section className="card" style={{ padding: 16 }} aria-labelledby="recheck-h">
            <h2 id="recheck-h" className="h2" style={{ fontSize: 15 }}>Next quarterly re-check</h2>
            <p style={{ margin: '8px 0 0', fontSize: 14, fontWeight: 600 }}>
              {d.next_recheck_on ? shortDate(d.next_recheck_on, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' }) : 'Not scheduled'}
            </p>
            {d.latest_run && <p className="muted" style={{ margin: '4px 0 0', fontSize: 12 }}>Last run {shortDate(d.latest_run.started_at, { month: 'short', day: 'numeric', year: 'numeric' })} ({d.latest_run.kind})</p>}
          </section>
        </aside>
      </div>
      <p className="muted" style={{ margin: 0, fontSize: 12 }}>Organizations marked (sample) are fictional. Rule IDs starting KH- are KnackHook practice, not law.</p>
    </>
  );
}

function timeLabel(iso: string) {
  if (!iso) return '';
  const d = new Date(iso);
  const today = new Date().toDateString() === d.toDateString();
  return today ? d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }) : d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}
