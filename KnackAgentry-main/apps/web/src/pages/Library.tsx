import { useSearchParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { get } from '../lib/api';
import { Chip, Empty, ErrorState, Loading, PageHead, Segmented, money } from '../components/ui';
import { day } from '../components/care/common';
import '../components/care/care.css';

/** Screen 16 · Library (admin): reference data behind rules, AI and proposals. Read-only in the app. */

type Tab = 'std' | 'price' | 'task' | 'ai';
const TABS: { value: Tab; label: string }[] = [
  { value: 'std', label: 'Standards and rules' }, { value: 'price', label: 'Price table' },
  { value: 'task', label: 'Task library' }, { value: 'ai', label: 'AI quality' },
];

const fmtPrice = (p: number | null) => (p == null ? '[SOURCE NEEDED]' : money(p, p % 1 ? 2 : 0));
const unit = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`;
const effort = (h: number) => (h >= 40 ? unit(Math.round((h / 40) * 10) / 10, 'week') : h >= 8 ? unit(Math.round((h / 8) * 10) / 10, 'day') : unit(h, 'hour'));

export default function Library() {
  const [params, setParams] = useSearchParams();
  const req = params.get('req');
  const tab: Tab = req ? 'std' : ((params.get('tab') as Tab) || 'std');
  const setTab = (t: Tab) => { const p = new URLSearchParams(); if (t !== 'std') p.set('tab', t); setParams(p, { replace: true }); };
  const openReq = (id: string) => setParams(new URLSearchParams({ req: id }), { replace: false });

  const std = useQuery({ queryKey: ['lib', 'standards'], queryFn: () => get<any>('/v1/library/standards') });
  const ai = useQuery({ queryKey: ['lib', 'ai'], queryFn: () => get<any>('/v1/library/ai-quality') });

  if (std.isLoading) return <Loading rows={4} />;
  if (std.error) return <ErrorState error={std.error} />;
  const t = std.data.totals;
  const aiSum = ai.data?.summary;

  return (
    <>
      <PageHead
        eyebrow={`Admin · reference data used by every screen · library ${t.version ?? 'unversioned'}`}
        title="Library: standards, rules, prices and tasks"
        lede="One place for the reference data behind the rules engine, the AI and the proposals. A requirement links to the intake questions that answer it, the live checks that test it, the task that fixes it and the product that supports it."
        actions={<Segmented label="Library section" value={tab} options={TABS} onChange={setTab} />}
      />
      <div className="care-panel-note" role="note">Read-only here. Changes go by pull request to the versioned seed files (<span className="mono">apps/api/seeds/library/*.json</span>) and are reviewed before release. Results store the library version they used.</div>

      <section aria-label="Library totals" className="care-tiles" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: 12 }}>
        <Tile l="Standards" v={String(t.standards)} n={`${t.always_on} always in scope · ${t.requirements} requirements`} />
        <Tile l="Price table" v={`${t.prices} items`} n={t.oldest_price ? `oldest checked ${day(t.oldest_price, { month: 'short', day: 'numeric', year: 'numeric' })}` : 'No prices yet'} />
        <Tile l="Task library" v={`${t.tasks} tasks`} n="effort, owner role, proof" />
        <Tile l={`AI quality, ${ai.data?.days ?? 30} days`} v={aiSum?.accepted_pct != null ? `${aiSum.accepted_pct}%` : 'No data'} n={aiSum?.accepted_pct != null ? `accepted without edits${aiSum.citation_validity_pct != null ? ` · citations ${aiSum.citation_validity_pct}%` : ''}` : 'appears after staff decide on AI items'} />
      </section>

      {tab === 'std' && <Standards data={std.data} req={req} openReq={openReq} />}
      {tab === 'price' && <Prices />}
      {tab === 'task' && <Tasks openReq={openReq} />}
      {tab === 'ai' && <AiQuality q={ai} />}
      <p className="muted" style={{ margin: 0, fontSize: 12 }}>Reference data is versioned; results store the version they used, so an old report can be reproduced exactly. State-law counts are KnackHook checklist items, not official counts.</p>
    </>
  );
}

function Tile({ l, v, n }: { l: string; v: string; n: string }) {
  return <div className="tile"><div className="label">{l}</div><div className="value" style={{ fontSize: 24 }}>{v}</div><div className="note">{n}</div></div>;
}

function Standards({ data, req, openReq }: { data: any; req: string | null; openReq: (id: string) => void }) {
  return (
    <div className="care-split right-440">
      <section className="card" style={{ overflow: 'hidden' }} aria-label="Standards">
        <div className="table">
          <table>
            <thead><tr><th>Standard</th><th>Version</th><th>Applies when</th><th>Requirements</th></tr></thead>
            <tbody>
              {data.items.map((s: any) => (
                <tr key={s.id} style={{ background: s.always_on ? undefined : 'var(--table-head)' }}>
                  <td><div style={{ fontWeight: 600, fontSize: 14 }}>{s.name}</div><div className="muted mono" style={{ fontSize: 11 }}>{s.id}</div></td>
                  <td className="mono" style={{ fontSize: 11 }}>{s.version}</td>
                  <td className="muted" style={{ fontSize: 12 }}>{s.applies_when}</td>
                  <td>
                    <div style={{ fontSize: 12, marginBottom: 4 }}>{s.requirement_count} requirement{s.requirement_count === 1 ? '' : 's'}</div>
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
                      {s.requirement_ids.map((id: string) => (
                        <button key={id} type="button" className="rule" style={{ cursor: 'pointer', minHeight: 24, outlineOffset: 1, borderColor: id === req ? 'var(--accent)' : undefined }} aria-pressed={id === req} onClick={() => openReq(id)}>{id}</button>
                      ))}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
      <Crosswalk id={req} openReq={openReq} />
    </div>
  );
}

function Crosswalk({ id, openReq }: { id: string | null; openReq: (id: string) => void }) {
  const q = useQuery({ queryKey: ['lib', 'req', id], queryFn: () => get<any>(`/v1/library/requirements/${encodeURIComponent(id!)}`), enabled: !!id });
  if (!id) return <section className="card pad"><Empty>Pick a requirement to see its crosswalk: the intake questions that answer it, the checks that test it, the task that fixes it and the products that support it.</Empty></section>;
  if (q.isLoading) return <Loading rows={2} />;
  if (q.error) return <ErrorState error={q.error} />;
  const d = q.data;
  const r = d.requirement;
  const Group = ({ h, children, empty }: { h: string; children: React.ReactNode; empty: boolean }) => (
    <div style={{ borderTop: '1px solid var(--line2)', padding: '10px 0', marginTop: 8 }}>
      <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--muted)', textTransform: 'uppercase', letterSpacing: '.5px' }}>{h}</div>
      {empty ? <div className="muted" style={{ fontSize: 13, marginTop: 5 }}>None recorded</div> : children}
    </div>
  );
  const Line = ({ code, children }: { code: React.ReactNode; children: React.ReactNode }) => (
    <div style={{ fontSize: 13, marginTop: 5, display: 'flex', gap: 8 }}><span className="mono" style={{ fontSize: 11, color: 'var(--accent-text)', minWidth: 96 }}>{code}</span><span>{children}</span></div>
  );
  return (
    <section className="card pad" aria-label={`Crosswalk for ${r.id}`} aria-live="polite">
      <div className="mono" style={{ fontSize: 12, color: 'var(--accent-text)' }}>{r.standard_name} {r.standard_version} · {r.id}</div>
      <h2 className="h2" style={{ marginTop: 4 }}>{r.title}</h2>
      <div style={{ marginTop: 6, display: 'flex', gap: 6, flexWrap: 'wrap' }}>
        <Chip tone={r.severity === 'critical' ? 'crit' : r.severity === 'high' ? 'bad' : r.severity === 'medium' ? 'warn' : 'neutral'}>Severity {r.severity}</Chip>
        <Chip tone="neutral">{r.area}</Chip>
      </div>
      <Group h="Answered by intake" empty={!d.answered_by.length}>{d.answered_by.map((x: any) => <Line key={x.id} code={x.id}>{x.text}</Line>)}</Group>
      <Group h="Tested by live checks" empty={!d.tested_by.length}>{d.tested_by.map((x: any) => <Line key={x.id} code={x.id}>Live check</Line>)}</Group>
      <Group h="Fixed by task" empty={!d.fixed_by}>{d.fixed_by && <Line code={d.fixed_by.id}>{d.fixed_by.title} · {effort(Number(d.fixed_by.effort_hours))} · {d.fixed_by.owner_role} · proof: {d.fixed_by.proof}</Line>}</Group>
      <Group h="Supported by product" empty={!d.supported_by.length}>{d.supported_by.map((x: any) => <Line key={x.sku} code={x.sku}>{x.why} · {fmtPrice(x.price == null ? null : Number(x.price))} {x.unit ?? ''}</Line>)}</Group>
      <Group h="Same requirement in" empty={!d.same_in_other_standards.length}>
        {d.same_in_other_standards.map((x: any) => (
          <Line key={x.id} code={<button type="button" className="care-linkbtn mono" style={{ fontSize: 11 }} onClick={() => openReq(x.id)}>{x.id}</button>}>{x.standard_name}: {x.title}</Line>
        ))}
      </Group>
      <div className="muted" style={{ fontSize: 11, marginTop: 6 }}>"Same requirement in" lists requirements fixed by the same task. Products are derived from the requirement area.</div>
    </section>
  );
}

function Prices() {
  const q = useQuery({ queryKey: ['lib', 'prices'], queryFn: () => get<any>('/v1/library/prices') });
  if (q.isLoading) return <Loading rows={2} />;
  if (q.error) return <ErrorState error={q.error} />;
  if (!q.data.items.length) return <Empty>No prices in the library yet. Add them by pull request with a checked date and source.</Empty>;
  return (
    <section className="card" style={{ overflow: 'hidden' }} aria-label="Price table">
      <div className="table">
        <table>
          <thead><tr><th>SKU</th><th>Product</th><th>Price</th><th>Unit</th><th>Checked</th><th>Source</th></tr></thead>
          <tbody>
            {q.data.items.map((p: any) => (
              <tr key={p.sku}>
                <td className="mono" style={{ fontSize: 11 }}>{p.sku}</td>
                <td>{p.name}</td>
                <td style={{ fontWeight: 600, color: p.price == null ? 'var(--danger)' : undefined }}>{fmtPrice(p.price)}</td>
                <td>{p.unit}</td>
                <td style={{ whiteSpace: 'nowrap' }}>{day(p.checked_on, { month: 'short', day: 'numeric', year: 'numeric' })}</td>
                <td className="muted" style={{ fontSize: 12 }}>{p.source}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="muted" style={{ padding: '10px 18px', borderTop: '1px solid var(--line2)', fontSize: 12 }}>Prices come only from this table, each with the date it was checked. A missing price shows [SOURCE NEEDED] and is never filled in by AI.</div>
    </section>
  );
}

function Tasks({ openReq }: { openReq: (id: string) => void }) {
  const q = useQuery({ queryKey: ['lib', 'tasks'], queryFn: () => get<any>('/v1/library/tasks') });
  if (q.isLoading) return <Loading rows={2} />;
  if (q.error) return <ErrorState error={q.error} />;
  if (!q.data.items.length) return <Empty>No tasks in the library yet.</Empty>;
  return (
    <section className="card" style={{ overflow: 'hidden' }} aria-label="Task library">
      <div className="table">
        <table>
          <thead><tr><th>Task</th><th>What</th><th>Effort</th><th>Owner role</th><th>Proof</th><th>Closes</th></tr></thead>
          <tbody>
            {q.data.items.map((t: any) => (
              <tr key={t.id}>
                <td className="mono" style={{ fontSize: 11 }}>{t.id}</td>
                <td>{t.title}{t.needs_client_ok && <div style={{ marginTop: 4 }}><Chip tone="info">Needs client OK</Chip></div>}</td>
                <td style={{ whiteSpace: 'nowrap' }}>{effort(t.effort_hours)}</td>
                <td>{t.owner_role}</td>
                <td className="muted" style={{ fontSize: 12 }}>{t.proof}</td>
                <td><div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>{t.requirement_ids.map((id: string) => <button key={id} type="button" className="rule" style={{ cursor: 'pointer' }} onClick={() => openReq(id)}>{id}</button>)}</div></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="muted" style={{ padding: '10px 18px', borderTop: '1px solid var(--line2)', fontSize: 12 }}>{q.data.items.length} tasks. Each links to the requirements it closes; gaps are grouped by shared task.</div>
    </section>
  );
}

function AiQuality({ q }: { q: any }) {
  if (q.isLoading) return <Loading rows={2} />;
  if (q.error) return <ErrorState error={q.error} />;
  const items = q.data.items as any[];
  if (!items.length) return <Empty>No AI runs or staff decisions in the last {q.data.days} days. Accept, edit and reject rates appear here per prompt version once staff review AI items.</Empty>;
  const pct = (v: number | null) => (v == null ? '·' : `${v}%`);
  return (
    <section className="card" style={{ overflow: 'hidden' }} aria-label="AI quality">
      <div className="table">
        <table>
          <thead><tr><th>Prompt version</th><th>Model</th><th>Decided</th><th>Accepted as is</th><th>Edited</th><th>Rejected</th><th>AI runs</th><th>Citation validity</th></tr></thead>
          <tbody>
            {items.map((x) => (
              <tr key={x.prompt_version}>
                <td><span className="mono" style={{ fontSize: 12 }}>{x.prompt_version}</span>{x.task && <div className="muted" style={{ fontSize: 11 }}>{x.task}</div>}</td>
                <td className="mono" style={{ fontSize: 11 }}>{x.model ?? ''}</td>
                <td>{x.decided}</td>
                <td>{pct(x.accepted_pct)}</td>
                <td>{pct(x.edited_pct)}</td>
                <td>{pct(x.rejected_pct)}</td>
                <td>{x.runs}{x.blocked ? ` (${x.blocked} blocked)` : ''}</td>
                <td>{x.citation_validity_pct == null ? '·' : <Chip tone={x.citation_validity_pct === 100 ? 'ok' : 'bad'}>{x.citation_validity_pct}%</Chip>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="muted" style={{ padding: '10px 18px', borderTop: '1px solid var(--line2)', fontSize: 12 }}>Last {q.data.days} days, for the clients you can see. Decisions come from gap analysis reviews; citation validity is the share of AI runs not blocked by the validator. It must stay at 100%; the release blocks otherwise.</div>
    </section>
  );
}
