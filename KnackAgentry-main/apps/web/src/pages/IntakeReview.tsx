import { useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { get, patch, post, ApiProblem } from '../lib/api';
import { Chip, Empty, ErrorState, Loading, PageHead, RuleChip, Segmented, shortDate, type Tone } from '../components/ui';

/**
 * Screen 4 · Intake review (staff). Every answer with its status (rules), source and rule IDs;
 * staff correct answers, confirm document-proposed answers, switch sector triggers, then run gap analysis.
 */

const STATUS: Record<string, { label: string; tone: Tone }> = {
  gap: { label: 'Gap', tone: 'bad' },
  partial: { label: 'Partial', tone: 'warn' },
  ok: { label: 'In place', tone: 'ok' },
  info: { label: 'Noted', tone: 'info' },
  none: { label: 'Not answered', tone: 'neutral' },
};
const SOURCE: Record<string, { label: string; kind: 'scan' | 'document' | 'said' }> = {
  scan: { label: 'Verified by scan', kind: 'scan' },
  document: { label: 'Read from a document', kind: 'document' },
  said: { label: 'Client said so', kind: 'said' },
};

export default function IntakeReview({ clientId }: { clientId: string }) {
  const qc = useQueryClient();
  const nav = useNavigate();
  const key = ['intake', clientId];
  const q = useQuery({ queryKey: key, queryFn: () => get<any>(`/v1/clients/${clientId}/intake`) });
  const [view, setView] = useState<'staff' | 'client'>('staff');
  const [sec, setSec] = useState(0);
  const [err, setErr] = useState<string | null>(null);

  const onErr = (e: unknown) => setErr(e instanceof ApiProblem ? (e.status === 403 ? 'You do not have permission to change the intake.' : e.message) : 'Something went wrong. Try again.');
  const edit = useMutation({
    mutationFn: (body: any) => patch<any>(`/v1/clients/${clientId}/intake`, body),
    onSuccess: (d) => { setErr(null); qc.setQueryData(key, d); qc.invalidateQueries({ queryKey: ['home'] }); },
    onError: onErr,
  });
  const trig = useMutation({
    mutationFn: (triggers: Record<string, boolean>) => patch<any>(`/v1/clients/${clientId}`, { triggers }),
    onSuccess: () => { setErr(null); qc.invalidateQueries({ queryKey: key }); qc.invalidateQueries({ queryKey: ['client', clientId] }); },
    onError: onErr,
  });
  const run = useMutation({
    mutationFn: () => post<any>(`/v1/clients/${clientId}/analysis`),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['client', clientId] });
      qc.invalidateQueries({ queryKey: ['clients'] });
      qc.invalidateQueries({ queryKey: ['home'] });
      nav(`/clients/${clientId}/gaps`);
    },
    onError: onErr,
  });

  if (q.isLoading) return <Loading rows={4} />;
  if (q.error) return <ErrorState error={q.error} />;
  const d = q.data;
  const staff = view === 'staff';
  const S = d.sections[Math.min(sec, d.sections.length - 1)];
  const started = d.totals.answered > 0;
  const busy = edit.isPending || trig.isPending;

  const eyebrow = [
    d.org.name,
    d.submission ? `submitted by the client ${shortDate(d.submission.submitted_at)} · ${d.submission.reference}` : started ? 'client is still filling in the form' : 'form not started',
    `${d.documents.length} document${d.documents.length === 1 ? '' : 's'}`,
    `${d.scans} scan${d.scans === 1 ? '' : 's'}`,
  ].join(' · ');

  const pick = (qq: any, t: string) => {
    if (!staff || !d.editable || busy) return;
    const cur: string[] = qq.value;
    let next: string[];
    if (t === 'Not sure') next = ['Not sure'];
    else if (qq.kind === 'multi') { const b = cur.filter((x) => x !== 'Not sure'); next = b.includes(t) ? b.filter((x) => x !== t) : [...b, t]; }
    else next = [t];
    edit.mutate({ action: 'answer', question_id: qq.id, value: next });
  };

  return (
    <>
      <PageHead
        eyebrow={eyebrow}
        title="Intake review: how IT works today"
        lede="The client fills the step-by-step form; staff review every answer here. Click a section to open it, change an answer to see gaps update, and switch to Client view to see exactly what the client saw."
        actions={
          <>
            <Segmented label="View" value={view} onChange={setView} options={[{ value: 'staff', label: 'Staff view' }, { value: 'client', label: 'Client view' }]} />
            <Link className="btn2" to={`/links`}>Links for this client</Link>
            {d.submission && !d.confirmed_at && d.editable && (
              <button className="btn2" type="button" disabled={busy || d.totals.proposed_pending > 0} onClick={() => edit.mutate({ action: 'confirm_intake' })}
                title={d.totals.proposed_pending ? 'Confirm the document-proposed answers first' : undefined}>
                Confirm intake answers
              </button>
            )}
            <button className="btn" type="button" disabled={!d.can_run_analysis || run.isPending} aria-describedby="run-why" onClick={() => run.mutate()}>
              {run.isPending ? 'Running…' : 'Run gap analysis'}
            </button>
          </>
        }
      />
      {!d.can_run_analysis && (
        <div id="run-why" className={d.org.stage === 'intake' ? 'muted' : 'sr-only'} style={{ fontSize: 13, marginTop: -8 }}>
          Run gap analysis is available when: {d.run_blockers.join('; ')}.
        </div>
      )}
      {err && <div className="error" role="alert">{err}</div>}

      <section aria-label="Sector triggers" className="card" style={{ padding: '16px 20px' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10 }}>
          <h2 className="h2" style={{ fontSize: 16 }}>Sector triggers decide which standards apply</h2>
          <span className="muted" style={{ fontSize: 12 }}>Click to change · {d.triggers.filter((t: any) => t.on).length} of {d.triggers.length} switched on · gap analysis follows</span>
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(min(100%, 220px), 1fr))', gap: 8, marginTop: 12 }}>
          {d.triggers.map((t: any) => {
            const names = t.standards.map((s: any) => s.name).join(' · ');
            return (
              <button key={t.key} type="button" aria-pressed={t.on} disabled={!d.editable || trig.isPending}
                onClick={() => trig.mutate({ ...d.org.triggers, [t.key]: !t.on })}
                style={{ textAlign: 'left', fontFamily: 'inherit', cursor: d.editable ? 'pointer' : 'default', border: `1px solid ${t.on ? 'var(--rule-border)' : 'var(--line)'}`, borderRadius: 12, padding: '10px 12px', background: t.on ? 'var(--surface)' : 'var(--table-head)', minHeight: 44 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, alignItems: 'center' }}>
                  <span style={{ fontSize: 13, fontWeight: 600, color: 'var(--ink)' }}>{t.label}</span>
                  <Chip tone={t.on ? 'info' : 'neutral'}>{t.on ? 'Yes' : 'No'}</Chip>
                </div>
                <div className="mono" style={{ fontSize: 11, color: t.on ? 'var(--accent-text)' : 'var(--muted)', marginTop: 4 }}>
                  {names ? (t.on ? `+ ${names}` : `${names} not in scope`) : t.note}
                </div>
              </button>
            );
          })}
        </div>
      </section>

      {!staff && (
        <div style={{ background: 'var(--accent-soft)', borderRadius: 14, padding: '12px 16px', fontSize: 13, color: 'var(--accent-text)' }}>
          Client view: this is what the client saw at the secure link (no sources, rules or gap labels). Answers still waiting for a person to confirm are hidden here, as they are from the client.
        </div>
      )}
      {!started && (
        <Empty>The client has not answered any questions yet. Answers appear here as the client's form saves; you can also upload a document to propose answers.</Empty>
      )}

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 18, alignItems: 'flex-start' }}>
        <nav aria-label="Sections" className="card" style={{ padding: 8, flex: '1 1 230px', maxWidth: 'min(100%, 300px)', minWidth: 0 }}>
          <ol style={{ listStyle: 'none', margin: 0, padding: 0 }}>
            {d.sections.map((s: any, i: number) => {
              const cur = i === sec;
              const label = s.gaps ? `${s.gaps} gap${s.gaps > 1 ? 's' : ''}` : s.partial ? `${s.partial} partial` : s.answered < s.total ? `${s.total - s.answered} open` : 'OK';
              const tone: Tone = s.gaps ? 'bad' : s.partial ? 'warn' : s.answered < s.total ? 'neutral' : 'ok';
              return (
                <li key={s.n}>
                  <button type="button" onClick={() => setSec(i)} aria-current={cur ? 'true' : undefined}
                    style={{ width: '100%', display: 'flex', alignItems: 'center', gap: 8, padding: 8, minHeight: 44, borderRadius: 10, background: cur ? 'var(--accent-soft)' : 'transparent', border: 0, cursor: 'pointer', fontFamily: 'inherit', textAlign: 'left' }}>
                    <span aria-hidden style={{ width: 24, height: 24, flex: 'none', borderRadius: 7, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', fontSize: 11, fontWeight: 700, background: cur ? 'var(--accent)' : 'var(--ok-soft)', color: cur ? '#FFFFFF' : 'var(--ok-text)' }}>{s.n}</span>
                    <span style={{ fontSize: 13, fontWeight: 600, flex: 1, minWidth: 0, color: 'var(--ink)' }}>{s.title}</span>
                    {staff && <Chip tone={tone}>{label}</Chip>}
                  </button>
                </li>
              );
            })}
          </ol>
        </nav>

        <section aria-label="Section detail" className="card" style={{ overflow: 'hidden', flex: '999 1 420px', minWidth: 0 }}>
          <div style={{ padding: '16px 20px', borderBottom: '1px solid var(--line2)', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
            <div>
              <div className="muted" style={{ fontSize: 12, fontWeight: 600, textTransform: 'uppercase', letterSpacing: '.6px' }}>Section {S.n} of {d.sections.length}</div>
              <h2 className="h2" style={{ fontSize: 21, marginTop: 2 }}>{S.title}</h2>
              <div className="muted" style={{ fontSize: 13, marginTop: 2 }}>{S.intro}</div>
            </div>
            {staff && (
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }} aria-live="polite">
                <Chip tone="bad">{S.gaps} gaps</Chip><Chip tone="warn">{S.partial} partial</Chip><Chip tone="ok">{S.ok} in place</Chip>
              </div>
            )}
          </div>
          {S.questions.map((qq: any) => {
            const shown: string[] = !staff && qq.pending ? [] : qq.value;
            const st = STATUS[!staff && qq.pending ? 'none' : qq.result] ?? STATUS.none;
            const canEdit = staff && d.editable;
            return (
              <div key={qq.id} style={{ padding: '14px 20px', borderTop: '1px solid var(--line2)', display: 'flex', flexWrap: 'wrap', gap: 14 }}>
                <div style={{ flex: '999 1 300px', minWidth: 0 }}>
                  <div style={{ fontSize: 15, fontWeight: 600 }} id={`q-${qq.id}`}>
                    <span className="mono muted" style={{ fontSize: 11, marginRight: 6 }}>{qq.id.slice(1)}</span>{qq.text}
                    {qq.kind === 'multi' && <span className="muted" style={{ fontWeight: 400, fontSize: 12 }}>  (choose all that apply)</span>}
                  </div>
                  <div role="group" aria-labelledby={`q-${qq.id}`} style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 8 }}>
                    {qq.options.map((t: string) => {
                      const on = shown.includes(t);
                      return canEdit ? (
                        <button key={t} type="button" aria-pressed={on} disabled={busy} onClick={() => pick(qq, t)} style={pill(on, qq.pending && on)}>{t}</button>
                      ) : (
                        <span key={t} style={{ ...pill(on, false), cursor: 'default' }} aria-label={on ? `${t} (selected)` : t}>{t}</span>
                      );
                    })}
                  </div>
                  {qq.why && <div className="muted" style={{ fontSize: 12, marginTop: 8, lineHeight: 1.5 }}>Why we ask: {qq.why}</div>}
                  {staff && qq.pending && (
                    <div style={{ marginTop: 10, background: 'var(--accent-soft)', borderRadius: 12, padding: '8px 12px', display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap', fontSize: 13, color: 'var(--accent-text)' }}>
                      <span>Proposed by AI from <span className="mono">{qq.evidence_code}</span>{qq.evidence_label ? ` (${qq.evidence_label})` : ''}. It stays proposed until a person confirms or changes it.</span>
                      {d.editable && <button type="button" className="btn2" style={{ height: 36 }} disabled={busy} onClick={() => edit.mutate({ action: 'confirm_answer', question_id: qq.id })}>Confirm</button>}
                    </div>
                  )}
                </div>
                {staff && (
                  <div style={{ fontSize: 12, borderLeft: '1px solid var(--line2)', paddingLeft: 12, flex: '1 1 160px', display: 'grid', gap: 6, alignContent: 'start' }}>
                    <Chip tone={st.tone}>{qq.pending ? `${st.label} · proposed` : st.label}</Chip>
                    {qq.source ? (
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                        <span className={`ev-sq ev-${SOURCE[qq.source]?.kind ?? 'said'}`} aria-hidden />
                        <span className="muted">{SOURCE[qq.source]?.label ?? qq.source}{qq.confirmed_by && !qq.pending && qq.proposed ? ' · confirmed' : ''}</span>
                      </div>
                    ) : <span className="muted">No answer yet</span>}
                    <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>{qq.rule_ids.map((r: string) => <RuleChip key={r} id={r} />)}</div>
                  </div>
                )}
              </div>
            );
          })}
          <div style={{ padding: '12px 20px', borderTop: '1px solid var(--line2)', display: 'flex', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap', background: 'var(--table-head)' }}>
            <button type="button" className="btn2" disabled={sec === 0} onClick={() => setSec(Math.max(0, sec - 1))}>← Previous section</button>
            <button type="button" className="btn" disabled={sec >= d.sections.length - 1} onClick={() => setSec(Math.min(d.sections.length - 1, sec + 1))}>Next section →</button>
          </div>
        </section>

        {staff && <Aside d={d} clientId={clientId} onData={(x) => qc.setQueryData(key, x)} />}
      </div>
      <p className="muted" style={{ margin: 0, fontSize: 12 }}>Organizations marked (sample) are fictional. Rule IDs starting KH- are KnackHook practice, not law.</p>
    </>
  );
}

function pill(on: boolean, proposed: boolean): React.CSSProperties {
  return {
    minHeight: 36, padding: '6px 14px', borderRadius: 999, fontSize: 13, display: 'inline-flex', alignItems: 'center', fontFamily: 'inherit', cursor: 'pointer',
    background: on ? (proposed ? 'var(--accent-soft)' : 'var(--accent)') : 'var(--surface)',
    color: on ? (proposed ? 'var(--accent-text)' : '#FFFFFF') : 'var(--neutral-text)',
    border: on ? `1px ${proposed ? 'dashed' : 'solid'} var(--accent)` : '1px solid var(--empty-border)',
    fontWeight: on ? 600 : 400,
  };
}

function Aside({ d, clientId, onData }: { d: any; clientId: string; onData: (x: any) => void }) {
  const [label, setLabel] = useState('');
  const [page, setPage] = useState('');
  const [open, setOpen] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const up = useMutation({
    mutationFn: () => post<any>(`/v1/clients/${clientId}/evidence`, { kind: 'document', label: label.trim(), page: page ? Number(page) : undefined }),
    onSuccess: (r) => {
      onData(r.intake);
      setMsg(r.proposed.length
        ? `AI proposed ${r.proposed.length} answer${r.proposed.length > 1 ? 's' : ''} (${r.proposed.map((p: any) => p.question_id).join(', ')}). They stay proposed until you confirm them.`
        : 'Document recorded. No open questions to propose answers for.');
      setLabel(''); setPage(''); setOpen(false);
    },
    onError: (e) => setMsg(e instanceof ApiProblem ? e.message : 'Could not record the document'),
  });
  const t = d.totals;
  const srcTotal = Math.max(1, t.by_source.scan + t.by_source.document + t.by_source.said);
  const w = (n: number) => `${(n / srcTotal) * 100}%`;
  const submit = (e: FormEvent) => { e.preventDefault(); setMsg(null); up.mutate(); };

  return (
    <aside style={{ display: 'flex', flexDirection: 'column', gap: 14, flex: '1 1 260px', maxWidth: 'min(100%, 340px)', minWidth: 0 }}>
      <section className="card" style={{ padding: 16 }} aria-label="Intake status">
        <h2 className="h2" style={{ fontSize: 15 }}>Intake status</h2>
        <div aria-live="polite">
          <div style={{ fontFamily: 'var(--font-display)', fontSize: 26, fontWeight: 700, marginTop: 6 }}>{t.answered} / {t.total}</div>
          <div className="muted" style={{ fontSize: 12, lineHeight: 1.45 }}>
            questions answered · {t.gaps} answers flagged as gaps, {t.partial} partial{t.proposed_pending ? ` · ${t.proposed_pending} proposed answers to confirm` : ''}. Gap analysis groups them into gaps by fix.
          </div>
        </div>
        {t.answered > 0 && (
          <div style={{ display: 'flex', height: 10, borderRadius: 999, overflow: 'hidden', marginTop: 12 }} role="img"
            aria-label={`${t.by_source.scan} verified by scan, ${t.by_source.document} from documents, ${t.by_source.said} client said so`}>
            <span style={{ width: w(t.by_source.scan), background: 'var(--ok)' }} />
            <span style={{ width: w(t.by_source.document), background: 'var(--accent)' }} />
            <span style={{ width: w(t.by_source.said), background: 'var(--warn)' }} />
          </div>
        )}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 5, marginTop: 10, fontSize: 12 }}>
          <div><span className="ev-sq ev-scan" style={{ marginRight: 6 }} />Verified by scan · {t.by_source.scan}</div>
          <div><span className="ev-sq ev-document" style={{ marginRight: 6 }} />Read from a document · {t.by_source.document}</div>
          <div><span className="ev-sq ev-said" style={{ marginRight: 6 }} />Client said so (re-checked in Plan) · {t.by_source.said}</div>
        </div>
        <div style={{ marginTop: 12, fontSize: 12, display: 'grid', gap: 4 }}>
          <div>{d.submission ? <Chip tone="ok">Submitted {shortDate(d.submission.submitted_at)}</Chip> : <Chip tone="neutral">Not submitted</Chip>}</div>
          <div>{d.confirmed_at ? <Chip tone="ok">Confirmed by {d.confirmed_by_name ?? 'staff'} {shortDate(d.confirmed_at)}</Chip> : <Chip tone="warn">Not confirmed by staff</Chip>}</div>
        </div>
      </section>

      <section className="card" style={{ padding: 16 }} aria-label="Documents">
        <h2 className="h2" style={{ fontSize: 15 }}>Documents</h2>
        {d.documents.length === 0 && <p className="muted" style={{ fontSize: 12, margin: '6px 0 0' }}>No documents yet. Upload one and AI proposes answers for a person to confirm.</p>}
        {d.documents.map((doc: any) => (
          <div key={doc.code} style={{ borderTop: '1px solid var(--line2)', padding: '8px 0', marginTop: 6 }}>
            <div style={{ fontSize: 13, fontWeight: 600 }}>{doc.label}</div>
            <div className="muted" style={{ fontSize: 11 }}>
              <span className="mono">{doc.code}</span>{doc.page ? ` · page ${doc.page}` : ''} · {doc.proposed} answers proposed · {doc.confirmed} confirmed
            </div>
          </div>
        ))}
        {d.editable && (open ? (
          <form onSubmit={submit} style={{ display: 'grid', gap: 8, marginTop: 8 }}>
            <label className="field">Document name<input className="input" required minLength={2} maxLength={200} value={label} onChange={(e) => setLabel(e.target.value)} placeholder="Staff handbook 2019.pdf" /></label>
            <label className="field">Page (optional)<input className="input" type="number" min={1} inputMode="numeric" value={page} onChange={(e) => setPage(e.target.value)} /></label>
            <div style={{ display: 'flex', gap: 8 }}>
              <button className="btn" disabled={up.isPending}>{up.isPending ? 'Reading…' : 'Add and read'}</button>
              <button type="button" className="btn2" onClick={() => setOpen(false)}>Cancel</button>
            </div>
          </form>
        ) : (
          <button type="button" className="btn2" style={{ marginTop: 8, width: '100%', justifyContent: 'center' }} onClick={() => setOpen(true)}>Upload document</button>
        ))}
        {msg && <p role="status" style={{ fontSize: 12, margin: '8px 0 0', color: 'var(--accent-text)' }}>{msg}</p>}
      </section>

      {d.consent ? (
        <section style={{ background: 'var(--ok-soft)', borderRadius: 16, padding: '14px 16px', fontSize: 12, lineHeight: 1.5, color: 'var(--ok-text)' }} aria-label="Scan consent">
          <b>Scan consent</b><br />Given {shortDate(d.consent.consented_at)} by {d.consent.consented_by} for <span className="mono">{d.consent.domain}</span>. Passive public checks only.
        </section>
      ) : (
        <section style={{ background: 'var(--warn-soft)', borderRadius: 16, padding: '14px 16px', fontSize: 12, lineHeight: 1.5, color: 'var(--warn-text)' }} aria-label="Scan consent">
          <b>Scan consent not given yet</b><br />The client agrees in section 4 of the form (question 4.3). No checks run without it.
        </section>
      )}
    </aside>
  );
}
