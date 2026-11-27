import { useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { get, post } from '../lib/api';
import { PortalFrame, PortalGate } from './PortalGate';

/** Client OK for one plan step (secure link, no email code). Records an APR reference. */
export default function StepOk() {
  return <PortalGate kind="ok">{({ token, orgName }) => <StepOkBody token={token} orgName={orgName} />}</PortalGate>;
}

function StepOkBody({ token, orgName }: { token: string; orgName: string }) {
  const q = useQuery({ queryKey: ['portal-ok', token], queryFn: () => get<any>(`/v1/portal/ok/${token}/step`), retry: false });
  const [name, setName] = useState('');
  const [title, setTitle] = useState('');
  const ok = useMutation({ mutationFn: () => post<any>(`/v1/portal/ok/${token}/approve`, { name, title: title || undefined }) });

  if (q.isLoading) return <PortalFrame narrow><p aria-busy="true">Loading…</p></PortalFrame>;
  if (q.error) return <PortalFrame narrow><div className="card pad" role="alert">We could not open this request right now. Please try again in a minute.</div></PortalFrame>;
  const d = q.data;
  const s = d.step;
  const ref = ok.data?.ref ?? (s.ok_state === 'approved' ? s.approval_ref : null);

  return (
    <PortalFrame narrow>
      <div className="card pad" style={{ display: 'grid', gap: 14 }}>
        <div className="muted" style={{ fontSize: 13 }}>{orgName}{d.contact ? ` · for ${d.contact.name}` : ''}</div>
        <h1 className="h2" style={{ fontSize: 24 }}>Your OK for one change</h1>
        <p style={{ margin: 0, fontSize: 15, lineHeight: 1.6 }}>Before KnackHook changes anything in your systems, we ask for your written OK. This is the step we would like to start:</p>
        <section aria-label="The change" style={{ background: 'var(--ground)', borderRadius: 14, padding: 16, display: 'grid', gap: 6 }}>
          <div style={{ fontSize: 17, fontWeight: 700 }}>{s.title}</div>
          <div style={{ fontSize: 14 }}>When: {s.when}{s.effort_hours ? ` · about ${s.effort_hours} hours of work` : ''}</div>
          {s.gaps.length > 0 && <div style={{ fontSize: 14 }}>Why: {s.gaps.map((g: any) => g.title).join('; ')}</div>}
          {s.proof && <div style={{ fontSize: 14 }}>How you will know it is done: {s.proof}</div>}
        </section>
        {ref ? (
          <div role="status" style={{ background: 'var(--ok-soft)', border: '2px solid var(--ok)', borderRadius: 16, padding: 18, display: 'grid', gap: 6 }}>
            <div style={{ fontFamily: 'var(--font-display)', fontSize: 20, fontWeight: 700, color: 'var(--ok-text)' }}>Thank you. Your OK is recorded.</div>
            <div className="mono" style={{ fontSize: 13, color: 'var(--ok-text)' }}>Approval {ref}</div>
            <div style={{ fontSize: 14, color: 'var(--ok-text)' }}>We will tell you before the work starts and when it is done.</div>
          </div>
        ) : (
          <form onSubmit={(e) => { e.preventDefault(); ok.mutate(); }} style={{ display: 'grid', gap: 12 }}>
            <label className="field" style={{ fontSize: 14 }}>Full name
              <input className="input" style={{ height: 48, fontSize: 16 }} autoComplete="name" value={name} onChange={(e) => setName(e.target.value)} required />
            </label>
            <label className="field" style={{ fontSize: 14 }}>Title (optional)
              <input className="input" style={{ height: 48, fontSize: 16 }} autoComplete="organization-title" value={title} onChange={(e) => setTitle(e.target.value)} />
            </label>
            {ok.error && <div className="error" role="alert">{ok.error instanceof Error ? ok.error.message : 'Something went wrong'}</div>}
            <button className="btn" style={{ height: 52, fontSize: 16, justifyContent: 'center' }} disabled={name.trim().length < 2 || ok.isPending}>{ok.isPending ? 'Recording…' : 'I approve this change'}</button>
            <p className="muted" style={{ margin: 0, fontSize: 13, lineHeight: 1.5 }}>Not sure? Reply to the email or call your KnackHook contact; nothing changes until you approve.</p>
          </form>
        )}
      </div>
    </PortalFrame>
  );
}
