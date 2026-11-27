import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { get } from '../lib/api';
import { Empty, ErrorState, Kpi, Loading, PageHead, toneColor } from '../components/ui';

/** Screen 1 · Home: everything that needs a person today, and where every client is. */
const TODO_COLOR: Record<string, string> = { bad: '#F87171', warn: '#FBBF77', info: '#7EA0FF', ok: '#4ADE80' };

export default function Home() {
  const q = useQuery({ queryKey: ['home'], queryFn: () => get<any>('/v1/home'), refetchInterval: 60_000 });
  if (q.isLoading) return <Loading rows={4} />;
  if (q.error) return <ErrorState error={q.error} />;
  const d = q.data;
  const hour = new Date().getHours();
  const greet = hour < 12 ? 'Good morning' : hour < 17 ? 'Good afternoon' : 'Good evening';

  return (
    <>
      <PageHead
        eyebrow={`${new Date().toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' })} · signed in as ${d.me?.role ?? 'staff'}`}
        title={`${greet}. ${d.todo.length} thing${d.todo.length === 1 ? '' : 's'} need${d.todo.length === 1 ? 's' : ''} you today.`}
        lede="Every client is on one path: Intake, Gap analysis, Proposal, Approved, Plan, Supported. Work that needs a person shows here first, oldest deadline at the top."
        actions={<><Link className="btn2" to="/links">Invite organization</Link><Link className="btn" to="/desk">Open service desk</Link></>}
      />

      <section aria-label="Totals" className="grid-kpi">
        {d.kpis.map((k: any) => <Kpi key={k.key} label={k.label} value={k.value} note={k.note} href={k.href} color={toneColor[k.tone] ?? 'var(--ink)'} />)}
      </section>

      <section id="todo" className="dark" aria-label="Needs you today">
        <h2 className="h2" style={{ fontSize: 16 }}>Needs you today</h2>
        {d.todo.length === 0 ? (
          <p style={{ color: 'var(--nav-text)', fontSize: 14 }}>Nothing needs you right now. New escalations, drafts, deadlines and client OKs appear here as they come in.</p>
        ) : (
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(230px, 1fr))', gap: 8, marginTop: 12 }}>
            {d.todo.map((t: any, i: number) => (
              <Link key={i} to={t.href} style={{ display: 'block', color: '#FFFFFF', background: 'var(--nav2)', borderRadius: 12, padding: '10px 12px', borderLeft: `4px solid ${TODO_COLOR[t.tone]}` }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
                  <span style={{ fontSize: 13, fontWeight: 600 }}>{t.title}</span>
                  <span style={{ fontSize: 11, color: TODO_COLOR[t.tone], fontWeight: 600, whiteSpace: 'nowrap' }}>{dueLabel(t.due)}</span>
                </div>
                <div style={{ fontSize: 11, color: 'var(--nav-muted)', marginTop: 2 }}>{t.kind} · {t.org}</div>
              </Link>
            ))}
          </div>
        )}
      </section>

      <section id="pipeline" aria-label="Client pipeline" className="card pad">
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
          <h2 className="h2">Clients by stage</h2>
          <span className="muted" style={{ fontSize: 13 }}>Click a card to open the client at its current stage</span>
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: 10, marginTop: 14 }}>
          {d.pipeline.map((c: any) => (
            <div key={c.key} style={{ background: 'var(--ground)', borderRadius: 14, padding: 10, display: 'flex', flexDirection: 'column', gap: 8, minHeight: 300 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '2px 4px' }}>
                <span style={{ fontSize: 13, fontWeight: 700 }}>{c.name}</span>
                <span className="muted" style={{ fontSize: 12 }}>{c.cards.length}</span>
              </div>
              <div className="muted" style={{ fontSize: 11, padding: '0 4px', lineHeight: 1.4 }}>Gate: {c.gate}</div>
              {c.cards.length === 0 && <div className="muted" style={{ fontSize: 12, padding: 8, border: '1.5px dashed var(--empty-border)', borderRadius: 12 }}>No clients at this stage.</div>}
              {c.cards.map((k: any) => (
                <Link key={k.id} to={k.href} style={{ display: 'block', color: 'var(--ink)', background: '#FFFFFF', border: '1px solid var(--line)', borderRadius: 12, padding: 10 }}>
                  <div style={{ fontSize: 13, fontWeight: 600, lineHeight: 1.3 }}>{k.org}</div>
                  <div className="muted" style={{ fontSize: 11, marginTop: 2 }}>{k.meta}</div>
                  <Bar red={k.red} amber={k.amber} coverage={k.coverage} />
                  <div style={{ fontSize: 11, fontWeight: 600, marginTop: 8, color: 'var(--accent)' }}>{k.next}</div>
                </Link>
              ))}
            </div>
          ))}
        </div>
      </section>
      {!d.pipeline.some((c: any) => c.cards.length) && <Empty>No clients yet. Invite an organization to start.</Empty>}
      <p className="muted" style={{ margin: 0, fontSize: 12 }}>Organizations marked (sample) are fictional.</p>
    </>
  );
}

/** 8-segment bar: green = coverage, amber = medium/low gaps, red = critical/high gaps. */
function Bar({ red, amber, coverage }: { red: number; amber: number; coverage: number | null }) {
  if (coverage == null) return <div style={{ height: 5, marginTop: 8, borderRadius: 2, background: 'var(--line)' }} aria-hidden />;
  const g = Math.round((coverage / 100) * 8);
  const a = Math.min(8 - g, amber > 0 ? Math.max(1, Math.round(amber / 3)) : 0);
  const r = Math.min(8 - g - a, red > 0 ? Math.max(1, Math.round(red / 2)) : 0);
  const segs = Array.from({ length: 8 }, (_, i) => (i < g ? 'var(--ok)' : i < g + a ? '#F59E0B' : i < g + a + r ? 'var(--danger)' : 'var(--line)'));
  return (
    <div style={{ display: 'flex', gap: 2, marginTop: 8 }} role="img" aria-label={`Coverage ${coverage}%, ${red} high gaps, ${amber} other gaps`}>
      {segs.map((s, i) => <span key={i} style={{ flex: 1, height: 5, borderRadius: 2, background: s }} />)}
    </div>
  );
}

function dueLabel(due: string | null) {
  if (!due) return '';
  const d = new Date(due);
  const now = new Date();
  if (d < now) return d.toDateString() === now.toDateString() ? 'Now' : 'Overdue';
  if (d.toDateString() === now.toDateString()) return d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
  return d.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' });
}
