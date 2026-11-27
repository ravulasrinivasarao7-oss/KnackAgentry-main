import { useEffect, useRef, useState } from 'react';
import { NavLink, Outlet, useNavigate, useParams, Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { get, devUser } from '../lib/api';
import { isDevAuth, signOut } from '../lib/auth';
import { ErrorState, Loading } from './ui';

const CLIENT_NAV = [
  ['overview', 'Overview'], ['intake', 'Intake'], ['gaps', 'Gap analysis'], ['proposal', 'Proposal'], ['plan', 'Plan'],
  ['ops', 'Operations'], ['backup', 'Backup'], ['records', 'Records requests'], ['incidents', 'Incidents'],
] as const;

const DEV_USERS = [
  ['madhu@knackhook.com', 'Madhu (admin)'], ['moon@knackhook.com', 'Moon Sanchez (technician)'], ['vikram@knackhook.com', 'Vikram (sales)'],
  ['david@knackhook.com', 'David Betz (contracts)'], ['alex.sample@knackhook.com', 'Alex Rivera (technician, one client)'],
];

function lastClient(): string | null {
  try { return localStorage.getItem('kh_last_client'); } catch { return null; }
}

/** Side menu with two groups: Workspace (across clients) and the Client group (acts on the switcher's client). */
export function Shell() {
  const { id } = useParams();
  const clientId = id ?? lastClient();
  const clients = useQuery({ queryKey: ['clients'], queryFn: () => get<{ items: any[] }>('/v1/clients') });
  const current = clients.data?.items.find((c) => c.id === clientId) ?? clients.data?.items[0];
  const desk = useQuery({ queryKey: ['desk-count'], queryFn: () => get<any>('/v1/desk?filter=all&limit=1').catch(() => null) });

  useEffect(() => {
    if (id) try { localStorage.setItem('kh_last_client', id); } catch { /* ignore */ }
  }, [id]);

  return (
    <div className="shell">
      <nav className="nav" aria-label="Main">
        <div className="brand">KnackAgentry</div>
        <div className="group">
          <div className="group-label">Workspace</div>
          <NavLink className="item" to="/home">Home</NavLink>
          <NavLink className="item" to="/links">Invite and links</NavLink>
          <NavLink className="item" to="/desk">
            Service desk{desk.data?.counts?.all ? <span className="badge">{desk.data.counts.all}</span> : null}
          </NavLink>
          <NavLink className="item" to="/library">Library</NavLink>
        </div>
        <ClientSwitcher current={current} items={clients.data?.items ?? []} />
        {current && (
          <div className="group">
            {CLIENT_NAV.map(([k, label]) => (
              <NavLink key={k} className="item" to={`/clients/${current.id}/${k}`}>{label}</NavLink>
            ))}
          </div>
        )}
        <div style={{ marginTop: 'auto', fontSize: 12, color: 'var(--nav-muted)' }}>
          {isDevAuth() ? (
            <label style={{ display: 'grid', gap: 4 }}>
              Signed in as (dev)
              <select
                className="input"
                style={{ minHeight: 36, fontSize: 12 }}
                value={devUser() ?? 'madhu@knackhook.com'}
                onChange={(e) => { try { localStorage.setItem('kh_dev_user', e.target.value); } catch { /* ignore */ } location.reload(); }}
              >
                {DEV_USERS.map(([e, n]) => <option key={e} value={e}>{n}</option>)}
              </select>
            </label>
          ) : (
            <button className="btn2" style={{ height: 36 }} onClick={signOut}>Sign out</button>
          )}
        </div>
      </nav>
      <main className="main" id="main">
        <Outlet />
      </main>
    </div>
  );
}

function ClientSwitcher({ current, items }: { current?: any; items: any[] }) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState('');
  const nav = useNavigate();
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => { if (open) ref.current?.focus(); }, [open]);
  if (!current) return null;
  const list = items.filter((c) => c.name.toLowerCase().includes(q.toLowerCase()));
  return (
    <div style={{ position: 'relative' }}>
      <button className="switcher" aria-label="Switch client" aria-expanded={open} onClick={() => setOpen(!open)}>
        <div style={{ fontSize: 11, letterSpacing: '.8px', textTransform: 'uppercase', color: 'var(--nav-muted)' }}>Client</div>
        <div style={{ fontSize: 14, fontWeight: 600, marginTop: 4, display: 'flex', justifyContent: 'space-between', gap: 6 }}>
          {current.name}<span style={{ color: 'var(--nav-muted)' }}>▾</span>
        </div>
        <div style={{ fontSize: 12, color: 'var(--nav-text)', marginTop: 2 }}>{current.type} · {current.staff_count ?? '?'} staff · {current.state}</div>
        <div style={{ marginTop: 8 }}>
          <span style={{ fontSize: 11, fontWeight: 600, background: current.stage === 'supported' ? 'var(--ok)' : 'var(--accent)', color: '#fff', borderRadius: 999, padding: '2px 8px' }}>
            Stage: {current.stage_label}
          </span>
        </div>
      </button>
      {open && (
        <div role="dialog" aria-label="Choose a client" style={{ position: 'absolute', zIndex: 20, left: 0, right: -40, top: '100%', marginTop: 6, background: '#fff', color: 'var(--ink)', borderRadius: 14, border: '1px solid var(--line)', boxShadow: '0 10px 30px rgba(0,0,0,.2)', padding: 10 }}>
          <input ref={ref} className="input" placeholder="Search clients" aria-label="Search clients" value={q} onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Escape') setOpen(false); }} />
          <ul style={{ listStyle: 'none', margin: '8px 0 0', padding: 0, maxHeight: 320, overflow: 'auto' }}>
            {list.map((c) => (
              <li key={c.id}>
                <button
                  style={{ width: '100%', textAlign: 'left', background: 'none', border: 0, padding: '10px 8px', borderRadius: 10, cursor: 'pointer', minHeight: 44 }}
                  onClick={() => { setOpen(false); setQ(''); nav(`/clients/${c.id}/${c.landing}`); }}
                >
                  <div style={{ fontWeight: 600, fontSize: 14 }}>{c.name}</div>
                  <div className="muted" style={{ fontSize: 12 }}>{c.type} · {c.staff_count ?? '?'} staff · {c.stage_label}</div>
                </button>
              </li>
            ))}
            {!list.length && <li className="muted" style={{ padding: 8, fontSize: 13 }}>No clients match.</li>}
          </ul>
        </div>
      )}
    </div>
  );
}

/** Stage bar at the top of every client screen: six stages, done/current/to-do, each a link, plus the next gate. */
export function StageBar({ clientId }: { clientId: string }) {
  const q = useClient(clientId);
  if (q.isLoading) return <div className="skeleton" style={{ minHeight: 56 }} />;
  if (q.error) return <ErrorState error={q.error} />;
  const bar = q.data!.stage_bar as any[];
  return (
    <section aria-label="Client stage" className="stagebar">
      {bar.map((s, i) => (
        <span key={s.key} style={{ display: 'contents' }}>
          {i > 0 && <span className={`conn ${bar[i - 1].state === 'done' ? 'passed' : ''}`} aria-hidden />}
          <Link to={`/clients/${clientId}/${s.screen}`} className={s.state} aria-current={s.state === 'current' ? 'step' : undefined}>
            <span className="dot">{s.state === 'done' ? '✓' : i + 1}</span>{s.label}
          </Link>
        </span>
      ))}
      <span className="gate">Next gate: {q.data!.next_gate}</span>
    </section>
  );
}

export function useClient(clientId: string) {
  return useQuery({ queryKey: ['client', clientId], queryFn: () => get<any>(`/v1/clients/${clientId}`) });
}

/** Wrapper used by every client screen. */
export function ClientPage({ clientId, children }: { clientId: string; children: React.ReactNode }) {
  return (
    <>
      <StageBar clientId={clientId} />
      {children}
    </>
  );
}

export { Loading };
