import { useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { get, patch, post } from '../lib/api';
import { Chip, Empty, ErrorState, Loading, PageHead, type Tone } from '../components/ui';
import { DarkTile, MutationError, StepDot, dateTime, day } from '../components/care/common';
import '../components/care/care.css';

/** Screen 14 · Public records requests: one screen per request, from logging to closing (RCW 42.56). */

const TAG: Record<string, { label: string; tone: Tone }> = {
  responsive: { label: 'Responsive', tone: 'info' },
  not_responsive: { label: 'Not responsive', tone: 'neutral' },
  check: { label: 'Check', tone: 'warn' },
};
const STATE: Record<string, { label: string; tone: Tone }> = {
  to_review: { label: 'To review', tone: 'neutral' },
  responsive: { label: 'Ready', tone: 'ok' },
  not_responsive: { label: 'Skip', tone: 'neutral' },
  redact: { label: 'Redact', tone: 'bad' },
  withhold: { label: 'Withhold', tone: 'crit' },
};
const SOURCES = ['Email', 'OneDrive', 'SharePoint', 'Teams chats', 'Text export', 'Paper index'];

export default function Records({ clientId }: { clientId: string }) {
  const [params, setParams] = useSearchParams();
  const [logging, setLogging] = useState(false);
  const list = useQuery({ queryKey: ['records', clientId], queryFn: () => get<any>(`/v1/clients/${clientId}/records-requests`) });
  const items: any[] = list.data?.items ?? [];
  const selectedId = params.get('req') && items.some((r) => r.id === params.get('req')) ? params.get('req')! : items[0]?.id;
  const detail = useQuery({ queryKey: ['records-request', selectedId], queryFn: () => get<any>(`/v1/records-requests/${selectedId}`), enabled: !!selectedId });

  if (list.isLoading) return <Loading rows={4} />;
  if (list.error) return <ErrorState error={list.error} />;
  const open = items.filter((r) => r.status === 'open');
  const pick = (id: string) => { const p = new URLSearchParams(params); p.set('req', id); setParams(p, { replace: true }); };

  const logForm = logging && <LogRequest clientId={clientId} onDone={(id) => { setLogging(false); if (id) pick(id); }} />;

  if (!items.length) {
    return (
      <>
        <PageHead eyebrow={list.data.org.name} title="Public records requests" lede="Log a request the day it arrives. KnackAgentry counts business days, skips weekends and Washington state holidays, and places a hold so nothing in scope can be deleted."
          actions={<button className="btn" onClick={() => setLogging(true)}>Log a request</button>} />
        {logForm}
        <Empty>No public records requests for this client yet. Logged requests appear here with their response clock.</Empty>
      </>
    );
  }

  const d = detail.data;
  return (
    <>
      <PageHead
        eyebrow={`${list.data.org.name} · ${open.length} open request${open.length === 1 ? '' : 's'}`}
        title={d ? `${d.request.ref}: ${d.request.description}` : 'Public records requests'}
        lede="One screen per request, from logging to closing. The clock counts business days and skips weekends and Washington state holidays. The hold goes on when the request is logged, so nothing in scope can be deleted."
        actions={<>
          <div className="seg" role="group" aria-label="Requests">
            {items.map((r) => (
              <button key={r.id} type="button" aria-pressed={r.id === selectedId} onClick={() => pick(r.id)}>
                {r.ref} · {r.status === 'closed' ? 'closed' : r.step <= 2 ? `due ${day(r.five_day_due)}` : r.step_label.toLowerCase()}
              </button>
            ))}
          </div>
          <button className="btn2" onClick={() => setLogging(true)}>Log a request</button>
          {d && <PrimaryAction d={d} />}
        </>}
      />
      {logForm}
      {detail.isLoading && <Loading rows={3} />}
      {detail.error && <ErrorState error={detail.error} />}
      {d && <RequestDetail key={d.request.id} d={d} />}
      <p className="muted" style={{ margin: 0, fontSize: 12 }}>Withheld or redacted items need a written exemption reason in the exemption log (RCW 42.56.210). Holds follow RCW 42.56.100. AI tags are suggestions; the records officer decides.</p>
    </>
  );
}

function useInvalidate(id: string) {
  const qc = useQueryClient();
  return () => {
    qc.invalidateQueries({ queryKey: ['records-request', id] });
    qc.invalidateQueries({ queryKey: ['records'] });
    qc.invalidateQueries({ queryKey: ['home'] });
  };
}

function PrimaryAction({ d }: { d: any }) {
  const r = d.request;
  const done = useInvalidate(r.id);
  const step = useMutation({ mutationFn: (body: any) => patch(`/v1/records-requests/${r.id}`, body), onSuccess: done });
  const produce = useMutation({ mutationFn: () => post(`/v1/records-requests/${r.id}/productions`), onSuccess: done });
  if (r.status === 'closed') return <Chip tone="neutral">Closed · hold released</Chip>;
  const err = step.error || produce.error;
  let btn;
  if (r.step <= 2) btn = <button className="btn" disabled={step.isPending} onClick={() => step.mutate({ step: 3 })}>Record 5-day response sent</button>;
  else if (r.step === 3) btn = <button className="btn" disabled={step.isPending} onClick={() => step.mutate({ step: 4 })}>Move to review</button>;
  else if (d.counts.ready_to_produce > 0) btn = <button className="btn" disabled={produce.isPending} onClick={() => produce.mutate()}>Produce installment {d.productions.length + 1} ({d.counts.ready_to_produce})</button>;
  else btn = <button className="btn" disabled={step.isPending} onClick={() => { if (confirm('Close this request and release its hold?')) step.mutate({ status: 'closed' }); }}>Close and release hold</button>;
  return <span style={{ display: 'grid', gap: 4 }}>{btn}{err ? <span role="alert" style={{ color: 'var(--danger)', fontSize: 12 }}>{(err as Error).message}</span> : null}</span>;
}

function RequestDetail({ d }: { d: any }) {
  const r = d.request;
  const c = d.clock;
  const hold = d.holds.find((h: any) => h.active) ?? d.holds[0];
  return (
    <>
      <section aria-label="Request steps" className="card" style={{ padding: '14px 18px', display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
        {d.steps.map((s: any) => (
          <span key={s.n} aria-current={s.state === 'current' ? 'step' : undefined} style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, fontWeight: s.state === 'current' ? 700 : 500, padding: '6px 10px', borderRadius: 10, background: s.state === 'current' ? 'var(--accent-soft)' : 'transparent' }}>
            <StepDot state={s.state} n={s.n} />{s.n === 1 ? `Logged ${day(r.received_on)}` : s.label}
            <span className="sr-only">({s.state})</span>
          </span>
        ))}
      </section>

      <section aria-label="Response clock" className="card pad">
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <h2 className="h2" style={{ fontSize: 16 }}>Response clock · RCW 42.56.520</h2>
          {c.response_sent ? <Chip tone="ok">5-day response recorded · was due {day(c.due, { weekday: 'short', month: 'short', day: 'numeric' })}</Chip>
            : c.overdue ? <Chip tone="bad">Overdue · was due {day(c.due, { weekday: 'short', month: 'short', day: 'numeric' })}</Chip>
            : <Chip tone="warn">{c.business_day === 0 ? "Clock starts next business day" : `Business day ${Math.min(c.business_day, 5)} of 5`} · due {day(c.due, { weekday: 'short', month: 'short', day: 'numeric' })}</Chip>}
        </div>
        <div className="care-strip" role="list" aria-label="30-day calendar from receipt">
          {c.days.map((x: any) => {
            const off = x.kind === 'weekend' || x.kind === 'holiday';
            const cls = ['care-day', x.due ? 'due' : x.kind === 'received' ? 'received' : off ? 'off' : 'business', x.today ? 'today' : ''].join(' ');
            const note = x.kind === 'received' ? 'received' : x.holiday ? 'holiday' : x.business_day ? `day ${x.business_day}${x.due ? ' · due' : ''}` : '';
            return (
              <div key={x.date} role="listitem" className={cls} title={x.holiday ?? undefined} aria-label={`${x.dow} ${day(x.date)}: ${x.holiday ?? (x.kind === 'weekend' ? 'weekend' : note)}${x.today ? ', today' : ''}`}>
                <div style={{ fontSize: 11, fontWeight: 600 }}>{x.dow}</div>
                <div style={{ fontSize: 14, fontWeight: 700 }}>{day(x.date)}</div>
                <div style={{ fontSize: 10, marginTop: 2 }}>{note}{x.today ? (note ? ' · ' : '') + 'today' : ''}</div>
              </div>
            );
          })}
        </div>
        <div className="muted" style={{ fontSize: 12, marginTop: 8 }}>Striped days are weekends and Washington state legal holidays (RCW 1.16.050). The due day is outlined.</div>
      </section>

      <div className="care-split left-380">
        <SearchPanel d={d} hold={hold} />
        <section style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          <div className="dark" style={{ padding: '16px 18px' }}>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(110px, 1fr))', gap: 8 }}>
              {d.funnel.map((f: any, i: number) => (
                <DarkTile key={f.key} style={{ borderBottom: `4px solid ${['var(--nav-muted)', 'var(--accent)', 'var(--warn)', 'var(--danger)', 'var(--ok)'][i]}` }}>
                  <div style={{ fontFamily: 'var(--font-display)', fontSize: 22, fontWeight: 700 }}>{Number(f.value).toLocaleString('en-US')}</div>
                  <div style={{ fontSize: 11, color: 'var(--nav-text)' }}>{f.label}</div>
                </DarkTile>
              ))}
            </div>
          </div>
          <ReviewQueue d={d} />
          <Productions d={d} />
        </section>
      </div>
    </>
  );
}

function SearchPanel({ d, hold }: { d: any; hold: any }) {
  const r = d.request;
  const done = useInvalidate(r.id);
  const [sources, setSources] = useState<string[]>(['Email', 'OneDrive']);
  const [from, setFrom] = useState('');
  const [to, setTo] = useState(r.received_on);
  const [people, setPeople] = useState((hold?.people ?? []).join(', '));
  const [query, setQuery] = useState('');
  const [approved, setApproved] = useState(false);
  const m = useMutation({
    mutationFn: () => post(`/v1/records-requests/${r.id}/searches`, {
      sources, query, approved, date_from: from || undefined, date_to: to || undefined,
      people: people.split(',').map((s: string) => s.trim()).filter(Boolean),
    }),
    onSuccess: () => { done(); setQuery(''); setApproved(false); },
  });
  const closed = r.status === 'closed';
  return (
    <section className="card pad" aria-label="Search">
      <h2 className="h2">Search</h2>
      {hold && <div style={{ marginTop: 8 }}><Chip tone={hold.active ? 'ok' : 'neutral'}>{hold.active ? 'Hold on' : 'Hold released'} · {hold.people.length} {hold.people.length === 1 ? "person" : "people"}</Chip><div className="muted" style={{ fontSize: 12, marginTop: 4 }}>{hold.scope}</div></div>}
      {closed ? <p className="muted" style={{ fontSize: 13 }}>This request is closed.</p> : (
        <form onSubmit={(e) => { e.preventDefault(); m.mutate(); }} style={{ display: 'grid', gap: 12, marginTop: 12 }}>
          <fieldset style={{ border: 0, padding: 0, margin: 0 }}>
            <legend style={{ fontSize: 13, fontWeight: 600 }}>Where</legend>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 6 }}>
              {SOURCES.map((s) => (
                <label key={s} className="care-pill" style={{ minHeight: 44 }}>
                  <input type="checkbox" checked={sources.includes(s)} onChange={(e) => setSources(e.target.checked ? [...sources, s] : sources.filter((x) => x !== s))} />{s}
                </label>
              ))}
            </div>
          </fieldset>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(130px, 1fr))', gap: 8 }}>
            <label className="field">From<input className="input" type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></label>
            <label className="field">To<input className="input" type="date" value={to} onChange={(e) => setTo(e.target.value)} /></label>
          </div>
          <label className="field">People (comma separated)<input className="input" value={people} onChange={(e) => setPeople(e.target.value)} /></label>
          <label className="field">Search text<textarea className="input mono" rows={2} required minLength={2} value={query} onChange={(e) => setQuery(e.target.value)} placeholder='("land lease" OR easement) AND board' style={{ fontSize: 12 }} /></label>
          <label style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 13, minHeight: 44 }}>
            <input type="checkbox" checked={approved} onChange={(e) => setApproved(e.target.checked)} style={{ width: 18, height: 18 }} />
            Records officer approved this search text
          </label>
          <MutationError error={m.error} />
          <button className="btn" type="submit" disabled={m.isPending || !sources.length || !approved}>{m.isPending ? 'Running…' : 'Run search'}</button>
          {!approved && <span className="muted" style={{ fontSize: 12 }}>Only approved search text runs.</span>}
        </form>
      )}
      <div style={{ marginTop: 16 }}>
        <h3 style={{ fontSize: 13, margin: '0 0 6px' }}>Searches run</h3>
        {d.searches.length === 0 ? <p className="muted" style={{ fontSize: 12, margin: 0 }}>No searches yet.</p> : d.searches.map((s: any) => (
          <div key={s.id} className="care-panel-note" style={{ marginTop: 8 }}>
            <span className="mono">{s.query}</span>
            <div style={{ marginTop: 4 }}>{s.sources.join(', ')}{s.date_from || s.date_to ? ` · ${day(s.date_from) || 'start'} to ${day(s.date_to) || 'now'}` : ''} · {s.result_count != null ? `${s.result_count.toLocaleString('en-US')} found` : 'not run'} · {s.approved ? 'approved' : 'not approved'} · {dateTime(s.created_at)}</div>
          </div>
        ))}
      </div>
    </section>
  );
}

function ReviewQueue({ d }: { d: any }) {
  const closed = d.request.status === 'closed';
  return (
    <div className="card" style={{ overflow: 'hidden' }}>
      <div style={{ padding: '12px 18px', borderBottom: '1px solid var(--line2)', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
        <h2 className="h2">Review queue</h2>
        <span className="muted" style={{ fontSize: 12 }}>AI tags are suggestions; the records officer decides</span>
      </div>
      {d.items.length === 0 ? <div style={{ padding: 18 }}><Empty>No items to review yet. Items found by approved searches land here with an AI tag.</Empty></div>
        : d.items.map((i: any) => <ReviewRow key={i.id} item={i} requestId={d.request.id} closed={closed} />)}
    </div>
  );
}

function ReviewRow({ item, requestId, closed }: { item: any; requestId: string; closed: boolean }) {
  const done = useInvalidate(requestId);
  const [state, setState] = useState<string>(item.state);
  const [rcw, setRcw] = useState('');
  const [reason, setReason] = useState('');
  const m = useMutation({
    mutationFn: () => patch(`/v1/review-items/${item.id}`, { state, exemption: state === 'redact' || state === 'withhold' ? { rcw, reason } : undefined }),
    onSuccess: () => { done(); setRcw(''); setReason(''); },
  });
  const needsEx = state === 'redact' || state === 'withhold';
  const tag = TAG[item.ai_tag] ?? { label: item.ai_tag ?? 'No tag', tone: 'neutral' as Tone };
  const st = STATE[item.state];
  return (
    <div className="care-row" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))' }}>
      <div style={{ minWidth: 0, gridColumn: 'span 2' }}>
        <div style={{ fontSize: 13, fontWeight: 600 }}><span className="mono muted" style={{ fontSize: 11 }}>{item.item_ref}</span> {item.title}</div>
        <div className="muted" style={{ fontSize: 11 }}>{item.source}</div>
        {item.ai_reason && <div style={{ fontSize: 12, marginTop: 4 }}><Chip tone={tag.tone}>AI: {tag.label}</Chip> <span className="muted">{item.ai_reason}</span></div>}
        {item.exemption && <div className="mono" style={{ fontSize: 11, color: 'var(--accent-text)', marginTop: 4 }}>Exemption: {item.exemption}</div>}
        {item.decided_by && <div className="muted" style={{ fontSize: 11, marginTop: 2 }}>Decided by {item.decided_by} · {dateTime(item.decided_at)}</div>}
      </div>
      <div style={{ display: 'grid', gap: 6 }}>
        <Chip tone={st.tone}>{st.label}</Chip>
        {!closed && (
          <form onSubmit={(e) => { e.preventDefault(); m.mutate(); }} style={{ display: 'grid', gap: 6 }}>
            <label className="sr-only" htmlFor={`st-${item.id}`}>Decision for {item.title}</label>
            <select id={`st-${item.id}`} className="input" value={state} onChange={(e) => setState(e.target.value)}>
              <option value="to_review">To review</option>
              <option value="responsive">Responsive (ready)</option>
              <option value="not_responsive">Not responsive</option>
              <option value="redact">Redact (needs exemption)</option>
              <option value="withhold">Withhold (needs exemption)</option>
            </select>
            {needsEx && (
              <>
                <label className="field" style={{ fontSize: 12 }}>RCW cite<input className="input" required value={rcw} onChange={(e) => setRcw(e.target.value)} placeholder="RCW 42.56.230(1)" /></label>
                <label className="field" style={{ fontSize: 12 }}>Reason<textarea className="input" required minLength={5} rows={2} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="What is exempt and why" /></label>
              </>
            )}
            {state !== item.state || needsEx ? <button className="btn2" type="submit" disabled={m.isPending}>Save decision</button> : null}
            <MutationError error={m.error} />
          </form>
        )}
      </div>
    </div>
  );
}

function Productions({ d }: { d: any }) {
  return (
    <div className="card pad">
      <h2 className="h2" style={{ fontSize: 15 }}>Installments produced</h2>
      {d.productions.length === 0 ? <p className="muted" style={{ fontSize: 13, marginBottom: 0 }}>None yet. Produce an installment once items are marked responsive or redacted.</p> : (
        <ul style={{ margin: '8px 0 0', paddingLeft: 18, fontSize: 13 }}>
          {d.productions.map((p: any) => <li key={p.id}>Installment {p.installment}: {p.item_count} item{p.item_count === 1 ? '' : 's'} on {day(p.produced_on, { month: 'short', day: 'numeric', year: 'numeric' })}</li>)}
        </ul>
      )}
    </div>
  );
}

function LogRequest({ clientId, onDone }: { clientId: string; onDone: (id?: string) => void }) {
  const qc = useQueryClient();
  const [requester, setRequester] = useState('');
  const [description, setDescription] = useState('');
  const [received, setReceived] = useState(new Date().toLocaleDateString('en-CA', { timeZone: 'America/Los_Angeles' }));
  const [scope, setScope] = useState('');
  const [people, setPeople] = useState('');
  const m = useMutation({
    mutationFn: () => post<any>(`/v1/clients/${clientId}/records-requests`, {
      requester, description, received_on: received, hold_scope: scope || undefined,
      hold_people: people.split(',').map((s) => s.trim()).filter(Boolean),
    }),
    onSuccess: (out) => { qc.invalidateQueries({ queryKey: ['records', clientId] }); qc.invalidateQueries({ queryKey: ['home'] }); onDone(out.request.id); },
  });
  return (
    <section className="card pad" aria-label="Log a request">
      <h2 className="h2">Log a public records request</h2>
      <p className="muted" style={{ fontSize: 13 }}>Logging places a hold at once (RCW 42.56.100) and starts the 5-business-day response clock (RCW 42.56.520).</p>
      <form onSubmit={(e) => { e.preventDefault(); m.mutate(); }} style={{ display: 'grid', gap: 12, gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))' }}>
        <label className="field">Requester<input className="input" required minLength={2} value={requester} onChange={(e) => setRequester(e.target.value)} /></label>
        <label className="field">Received on<input className="input" type="date" required value={received} onChange={(e) => setReceived(e.target.value)} /></label>
        <label className="field" style={{ gridColumn: '1 / -1' }}>What they asked for<textarea className="input" required minLength={3} rows={2} value={description} onChange={(e) => setDescription(e.target.value)} /></label>
        <label className="field">Hold scope (optional)<input className="input" value={scope} onChange={(e) => setScope(e.target.value)} placeholder="Defaults to the request wording" /></label>
        <label className="field">People under hold (comma separated)<input className="input" value={people} onChange={(e) => setPeople(e.target.value)} /></label>
        <div className="actions" style={{ gridColumn: '1 / -1' }}>
          <button type="button" className="btn2" onClick={() => onDone()}>Cancel</button>
          <button type="submit" className="btn" disabled={m.isPending}>{m.isPending ? 'Logging…' : 'Log request and place hold'}</button>
        </div>
      </form>
      <MutationError error={m.error} />
    </section>
  );
}
