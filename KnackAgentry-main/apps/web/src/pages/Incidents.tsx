import { useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { get, patch, post } from '../lib/api';
import { Chip, Empty, ErrorState, Loading, PageHead, type Tone } from '../components/ui';
import { DarkTile, MutationError, StepDot, dateTime, day, time } from '../components/care/common';
import '../components/care/care.css';

/** Screen 15 · Incidents: a playbook with a full, time-stamped record. */

const SEV: Record<string, Tone> = { critical: 'crit', high: 'bad', medium: 'warn', low: 'neutral' };
const CONTACT: Record<string, { label: string; tone: Tone }> = {
  pending: { label: 'Pending', tone: 'warn' },
  approved: { label: 'Approved to tell', tone: 'info' },
  notified: { label: 'Told', tone: 'ok' },
  not_needed: { label: 'Not needed', tone: 'neutral' },
};

export default function Incidents({ clientId }: { clientId: string }) {
  const [params, setParams] = useSearchParams();
  const selected = params.get('inc') ?? undefined;
  const [opening, setOpening] = useState(false);
  const q = useQuery({
    queryKey: ['incidents', clientId, selected ?? null],
    queryFn: () => get<any>(`/v1/clients/${clientId}/incidents${selected ? `?selected=${selected}` : ''}`),
  });
  if (q.isLoading) return <Loading rows={4} />;
  if (q.error) return <ErrorState error={q.error} />;
  const d = q.data;
  const s = d.selected;
  const pick = (id: string) => { const p = new URLSearchParams(params); p.set('inc', id); setParams(p, { replace: true }); };
  const form = opening && <OpenIncident clientId={clientId} data={d} onDone={(id) => { setOpening(false); if (id) pick(id); }} />;

  if (!s) {
    return (
      <>
        <PageHead eyebrow={d.org.name} title="Incidents" lede="Handle a security incident with a playbook and a time-stamped log. Nothing goes to outside parties without the client lead's approval."
          actions={<button className="btn" onClick={() => setOpening(true)}>Open an incident</button>} />
        {form}
        <Empty>No incidents recorded for this client. Escalated service desk requests and incidents opened here appear with their full log.</Empty>
      </>
    );
  }

  const i = s.incident;
  const current = s.steps.find((x: any) => x.state === 'current');
  return (
    <>
      <PageHead
        eyebrow={[i.ref, i.from_requests ? `opened from ${i.from_requests}` : null, dateTime(i.opened_at), `severity ${i.severity}`].filter(Boolean).join(' · ')}
        title={i.title}
        lede={`A playbook with a time-stamped log. KnackAgentry checks whether a breach notice may be needed and lists who to tell. Nothing goes to outside parties without ${i.client_lead ?? 'the client lead'}'s approval.`}
        actions={<>
          <Chip tone={i.status === 'closed' ? 'neutral' : i.status === 'contained' ? 'info' : 'bad'}>{i.status === 'open' ? 'Open' : i.status === 'contained' ? 'Contained' : `Closed ${dateTime(i.closed_at)}`}</Chip>
          <button className="btn2" onClick={() => setOpening(true)}>Open an incident</button>
          {current && <a className="btn" href="#current-step">Complete step {current.n}</a>}
        </>}
      />
      {form}
      {d.items.length > 1 && (
        <nav aria-label="Incidents for this client" className="seg">
          {d.items.map((x: any) => (
            <button key={x.id} type="button" aria-pressed={x.id === i.id} onClick={() => pick(x.id)}>{x.ref} · {x.status}</button>
          ))}
        </nav>
      )}

      <div className="care-split right-370" key={i.id}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
          <Playbook s={s} clientId={clientId} />
          <Log s={s} />
        </div>
        <aside style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          <Breach s={s} clientId={clientId} />
          <Contacts s={s} clientId={clientId} />
          <StatusActions s={s} clientId={clientId} />
        </aside>
      </div>
      <p className="muted" style={{ margin: 0, fontSize: 12 }}>Breach rules summarized from RCW 42.56.590; counsel decides whether notice is required. Every step and contact change is logged with who did it and when.</p>
    </>
  );
}

function useInvalidate(clientId: string) {
  const qc = useQueryClient();
  return () => { qc.invalidateQueries({ queryKey: ['incidents', clientId] }); qc.invalidateQueries({ queryKey: ['home'] }); };
}

function Playbook({ s, clientId }: { s: any; clientId: string }) {
  const done = useInvalidate(clientId);
  const [note, setNote] = useState('');
  const m = useMutation({
    mutationFn: (step: string) => post(`/v1/incidents/${s.incident.id}/events`, { step, note: note || undefined }),
    onSuccess: () => { setNote(''); done(); },
  });
  const closed = s.incident.status === 'closed';
  return (
    <section className="card pad" aria-label="Playbook">
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
        <h2 className="h2">Playbook: {s.playbook.name.toLowerCase()}</h2>
        <Chip tone="info">{s.done} of {s.steps.length} steps done</Chip>
      </div>
      <ol style={{ listStyle: 'none', margin: 0, padding: 0 }}>
        {s.steps.map((st: any) => (
          <li key={st.key} id={st.state === 'current' ? 'current-step' : undefined} style={{ display: 'grid', gridTemplateColumns: '76px 28px minmax(0,1fr)', gap: 12, alignItems: 'start', marginTop: 12 }}>
            <span className="mono muted" style={{ fontSize: 12, paddingTop: 5 }}>{st.at ? time(st.at) : st.state === 'current' ? 'Now' : ''}</span>
            <StepDot state={st.state} n={st.n} size={28} />
            <div style={{ border: '1px solid var(--line)', borderRadius: 12, padding: '10px 12px', background: st.state === 'current' ? 'var(--accent-soft)' : st.state === 'done' ? 'var(--surface)' : 'var(--table-head)' }}>
              <div style={{ fontSize: 14, fontWeight: 600 }}>{st.title}<span className="sr-only"> ({st.state})</span></div>
              <div className="muted" style={{ fontSize: 12, marginTop: 2, lineHeight: 1.45 }}>{st.note ?? st.detail}</div>
              {st.state === 'done' && <div className="muted" style={{ fontSize: 11, marginTop: 4 }}>{st.actor} · {dateTime(st.at)}</div>}
              {st.state === 'current' && !closed && (
                <form onSubmit={(e) => { e.preventDefault(); m.mutate(st.key); }} style={{ display: 'grid', gap: 8, marginTop: 10 }}>
                  <label className="field" style={{ fontSize: 12 }}>What was done
                    <textarea className="input" rows={2} value={note} onChange={(e) => setNote(e.target.value)} maxLength={2000} placeholder="Short note for the record" />
                  </label>
                  <div><button className="btn" type="submit" disabled={m.isPending}>{m.isPending ? 'Saving…' : `Mark step ${st.n} done`}</button></div>
                  <MutationError error={m.error} />
                </form>
              )}
            </div>
          </li>
        ))}
      </ol>
    </section>
  );
}

function Log({ s }: { s: any }) {
  return (
    <section className="card pad" aria-label="Incident log">
      <h2 className="h2" style={{ fontSize: 15 }}>Time-stamped log</h2>
      {s.log.length === 0 ? <p className="muted" style={{ fontSize: 13 }}>No events yet.</p> : (
        <ul style={{ listStyle: 'none', margin: '8px 0 0', padding: 0 }}>
          {s.log.map((e: any) => (
            <li key={e.id} style={{ borderTop: '1px solid var(--line2)', padding: '8px 0', fontSize: 13, display: 'grid', gridTemplateColumns: 'minmax(110px, 140px) minmax(0, 1fr)', gap: 10 }}>
              <span className="mono muted" style={{ fontSize: 11 }}>{dateTime(e.at)}</span>
              <span><strong>{e.title === 'note' ? 'Note' : e.title === 'contact' ? 'Who to tell' : e.title}</strong>{e.note ? `: ${e.note}` : ''} <span className="muted">· {e.actor}</span></span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function Breach({ s, clientId }: { s: any; clientId: string }) {
  const done = useInvalidate(clientId);
  const b = s.breach;
  const val = (k: string) => b.inputs.find((x: any) => x.key === k)?.value;
  const [editing, setEditing] = useState(false);
  const [discovered, setDiscovered] = useState<string>(val('discovered_on') ?? '');
  const [types, setTypes] = useState<string>((val('data_types') ?? []).join(', '));
  const [residents, setResidents] = useState<string>(val('residents_affected') == null ? '' : String(val('residents_affected')));
  const m = useMutation({
    mutationFn: () => patch(`/v1/incidents/${s.incident.id}`, {
      discovered_on: discovered || null,
      data_types: types.split(',').map((t) => t.trim()).filter(Boolean),
      residents_affected: residents === '' ? null : Number(residents),
    }),
    onSuccess: () => { setEditing(false); done(); },
  });
  const closed = s.incident.status === 'closed';
  return (
    <section className="dark" aria-label="Breach notice check">
      <h2 className="h2" style={{ fontSize: 16 }}>Breach notice check</h2>
      <div style={{ fontSize: 12, color: 'var(--nav-text)', marginTop: 2 }}>{b.rule} · counsel decides</div>
      {editing ? (
        <form onSubmit={(e) => { e.preventDefault(); m.mutate(); }} style={{ display: 'grid', gap: 10, marginTop: 10 }}>
          <label className="field">Discovered on<input className="input" type="date" value={discovered} onChange={(e) => setDiscovered(e.target.value)} /></label>
          <label className="field">Personal information types (comma separated)<input className="input" value={types} onChange={(e) => setTypes(e.target.value)} placeholder="Name, account number" /></label>
          <label className="field">Washington residents affected<input className="input" type="number" min={0} value={residents} onChange={(e) => setResidents(e.target.value)} placeholder="Leave blank if not yet known" /></label>
          <MutationError error={m.error} />
          <div className="actions"><button type="button" className="btn2" onClick={() => setEditing(false)}>Cancel</button><button className="btn" type="submit" disabled={m.isPending}>Save inputs</button></div>
        </form>
      ) : (
        <>
          {b.inputs.map((x: any) => (
            <DarkTile key={x.key} style={{ marginTop: 8 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
                <span style={{ fontSize: 13, fontWeight: 600 }}>{x.label}</span>
                <span style={{ fontSize: 12, fontWeight: 600, color: x.value == null || (Array.isArray(x.value) && !x.value.length) ? '#FBBF77' : '#FFFFFF', textAlign: 'right' }}>{x.key === 'discovered_on' && x.value ? day(x.value, { month: 'short', day: 'numeric', year: 'numeric' }) : x.display}</span>
              </div>
            </DarkTile>
          ))}
          {!closed && <button className="btn2" style={{ marginTop: 10 }} onClick={() => setEditing(true)}>Update inputs</button>}
        </>
      )}
      <div style={{ marginTop: 12, display: 'grid', gap: 6 }}>
        {b.deadlines.map((x: any) => (
          <div key={x.key} style={{ fontSize: 12, lineHeight: 1.5 }}>
            <div style={{ color: '#FFFFFF', fontWeight: 600 }}>{x.label}</div>
            <div style={{ color: x.due ? '#FBBF77' : 'var(--nav-muted)' }}>{x.due ? `By ${day(x.due, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' })} · ` : ''}{x.note}</div>
          </div>
        ))}
      </div>
      <div style={{ marginTop: 12, fontSize: 12, lineHeight: 1.5, color: 'var(--nav-text)' }}>{b.note}</div>
    </section>
  );
}

function Contacts({ s, clientId }: { s: any; clientId: string }) {
  const done = useInvalidate(clientId);
  const lead = s.incident.client_lead;
  const m = useMutation({
    mutationFn: ({ id, status, approved_by }: { id: string; status: string; approved_by?: string }) => patch(`/v1/incident-contacts/${id}`, { status, approved_by }),
    onSuccess: done,
  });
  const closed = s.incident.status === 'closed';
  return (
    <section className="card" style={{ padding: 16 }} aria-label="Who to tell">
      <h2 className="h2" style={{ fontSize: 15 }}>Who to tell</h2>
      <div className="muted" style={{ fontSize: 12, marginTop: 2 }}>Outside parties need {lead ?? 'the client lead'}'s approval before anyone tells them.</div>
      {s.contacts.length === 0 && <p className="muted" style={{ fontSize: 13 }}>No contacts listed.</p>}
      {s.contacts.map((c: any) => {
        const st = CONTACT[c.status];
        const needsApproval = c.outside && !c.approved_by;
        return (
          <div key={c.id} style={{ borderTop: '1px solid var(--line2)', padding: '8px 0', marginTop: 3 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10 }}>
              <div>
                <div style={{ fontSize: 13, fontWeight: 600 }}>{c.party}{c.outside && <span className="muted" style={{ fontWeight: 400 }}> · outside</span>}</div>
                <div className="muted" style={{ fontSize: 11 }}>{c.when}{c.approved_by ? ` · approved by ${c.approved_by}` : ''}</div>
              </div>
              <Chip tone={st.tone}>{st.label}</Chip>
            </div>
            {!closed && c.status !== 'notified' && c.status !== 'not_needed' && (
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 6 }}>
                {needsApproval && <button className="btn2" disabled={m.isPending || !lead} onClick={() => m.mutate({ id: c.id, status: 'approved', approved_by: lead })}>Record {lead ? lead.split(' (')[0] : 'lead'}'s approval</button>}
                <button className="btn2" disabled={m.isPending || needsApproval} title={needsApproval ? 'Needs the client lead’s approval first' : undefined} onClick={() => m.mutate({ id: c.id, status: 'notified' })}>Mark told</button>
                <button className="btn2" disabled={m.isPending} onClick={() => m.mutate({ id: c.id, status: 'not_needed' })}>Not needed</button>
              </div>
            )}
          </div>
        );
      })}
      <MutationError error={m.error} />
    </section>
  );
}

function StatusActions({ s, clientId }: { s: any; clientId: string }) {
  const done = useInvalidate(clientId);
  const m = useMutation({ mutationFn: (status: string) => patch(`/v1/incidents/${s.incident.id}`, { status }), onSuccess: done });
  const st = s.incident.status;
  if (st === 'closed') return null;
  return (
    <section className="card" style={{ padding: 16 }} aria-label="Incident status">
      <h2 className="h2" style={{ fontSize: 15 }}>Status</h2>
      <div className="actions" style={{ marginTop: 8 }}>
        {st === 'open' && <button className="btn2" disabled={m.isPending} onClick={() => m.mutate('contained')}>Mark contained</button>}
        <button className="btn2" disabled={m.isPending} onClick={() => { if (confirm('Close this incident? The log becomes read-only.')) m.mutate('closed'); }}>Close incident</button>
      </div>
      <MutationError error={m.error} />
    </section>
  );
}

function OpenIncident({ clientId, data, onDone }: { clientId: string; data: any; onDone: (id?: string) => void }) {
  const qc = useQueryClient();
  const [title, setTitle] = useState('');
  const [severity, setSeverity] = useState('medium');
  const [playbook, setPlaybook] = useState(data.playbooks[0]?.key ?? 'general');
  const [lead, setLead] = useState(data.client_lead_default?.split(',')[0] ?? '');
  const [note, setNote] = useState('');
  const m = useMutation({
    mutationFn: () => post<any>(`/v1/clients/${clientId}/incidents`, { title, severity, playbook, client_lead: lead || undefined, note: note || undefined }),
    onSuccess: (out) => { qc.invalidateQueries({ queryKey: ['incidents', clientId] }); qc.invalidateQueries({ queryKey: ['home'] }); onDone(out.incident.id); },
  });
  return (
    <section className="card pad" aria-label="Open an incident">
      <h2 className="h2">Open an incident</h2>
      <form onSubmit={(e) => { e.preventDefault(); m.mutate(); }} style={{ display: 'grid', gap: 12, gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', marginTop: 12 }}>
        <label className="field" style={{ gridColumn: '1 / -1' }}>What happened<input className="input" required minLength={3} value={title} onChange={(e) => setTitle(e.target.value)} /></label>
        <label className="field">Severity
          <select className="input" value={severity} onChange={(e) => setSeverity(e.target.value)}>
            {['critical', 'high', 'medium', 'low'].map((x) => <option key={x} value={x}>{x[0].toUpperCase() + x.slice(1)}</option>)}
          </select>
        </label>
        <label className="field">Playbook
          <select className="input" value={playbook} onChange={(e) => setPlaybook(e.target.value)}>
            {data.playbooks.map((p: any) => <option key={p.key} value={p.key}>{p.name}</option>)}
          </select>
        </label>
        <label className="field">Client lead (approves outside contacts)<input className="input" value={lead} onChange={(e) => setLead(e.target.value)} /></label>
        <label className="field" style={{ gridColumn: '1 / -1' }}>First note (optional)<textarea className="input" rows={2} value={note} onChange={(e) => setNote(e.target.value)} /></label>
        <div className="actions" style={{ gridColumn: '1 / -1' }}>
          <button type="button" className="btn2" onClick={() => onDone()}>Cancel</button>
          <button type="submit" className="btn" disabled={m.isPending}>{m.isPending ? 'Opening…' : 'Open incident'}</button>
        </div>
      </form>
      <MutationError error={m.error} />
      <div style={{ marginTop: 6 }}><Chip tone={SEV[severity]}>Severity {severity}</Chip></div>
    </section>
  );
}
