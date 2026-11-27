import { useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { get, post, ApiProblem } from '../lib/api';
import { PortalFrame, PortalGate } from './PortalGate';
import { ClientOptionPicker, NextSteps } from '../components/analysis/shared';

/** Screen 7 · Client portal: the approver reads, picks an option and approves or sends to the board. */
export default function Approve() {
  return <PortalGate kind="approve">{({ token, orgName }) => <ApproveBody token={token} orgName={orgName} />}</PortalGate>;
}

const big = { height: 48, fontSize: 16 } as const;

function ApproveBody({ token, orgName }: { token: string; orgName: string }) {
  const q = useQuery({ queryKey: ['portal-approve', token], queryFn: () => get<any>(`/v1/portal/approve/${token}/proposal`), retry: false });
  const [pick, setPick] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [title, setTitle] = useState('');
  const [auth, setAuth] = useState(false);
  const [tried, setTried] = useState(false);
  const [done, setDone] = useState<{ kind: 'approved' | 'board'; ref: string; option: string } | null>(null);

  const approve = useMutation({
    mutationFn: () => post<any>(`/v1/portal/approve/${token}/approve`, { option: chosen, name, title, authority: auth }),
    onSuccess: (r) => setDone({ kind: 'approved', ref: r.ref, option: r.option }),
  });
  const board = useMutation({
    mutationFn: () => post<any>(`/v1/portal/approve/${token}/board`, { option: chosen, name, title: title || undefined }),
    onSuccess: (r) => setDone({ kind: 'board', ref: r.ref, option: r.option }),
  });

  if (q.isLoading) return <PortalFrame><p aria-busy="true">Loading your proposal…</p></PortalFrame>;
  if (q.error) {
    const msg = q.error instanceof ApiProblem && q.error.status === 410 ? q.error.message : 'We could not open this proposal right now. Please try again in a minute.';
    return <PortalFrame narrow><div className="card pad" role="alert">{msg}</div></PortalFrame>;
  }
  const d = q.data;
  const chosen = pick ?? d.proposal.selected_option ?? d.options.find((o: any) => o.recommended)?.key ?? 'A';
  const approved = done?.kind === 'approved' ? done : d.approval ? { kind: 'approved' as const, ref: d.approval.ref, option: d.approval.option_key } : null;
  const boardDone = !approved && (done?.kind === 'board' ? done : null);
  const err = (approve.error || board.error) as unknown;
  const missing = name.trim().length < 2 || title.trim().length < 2;

  const onApprove = () => {
    setTried(true);
    if (!auth || missing) return;
    approve.mutate();
  };

  return (
    <PortalFrame>
      <section className="dark" style={{ padding: '28px 24px' }} aria-label="Your IT Health Check">
        <div style={{ fontSize: 14, color: 'var(--nav-text)' }}>{orgName}{d.contact ? ` · secure link for ${d.contact.name}${d.contact.title ? `, ${d.contact.title}` : ''}` : ''}</div>
        <h1 style={{ margin: '10px 0 0', fontFamily: 'var(--font-display)', fontSize: 'clamp(28px, 5vw, 40px)', letterSpacing: -0.6, lineHeight: 1.1 }}>Your IT Health Check is ready</h1>
        <p style={{ margin: '12px 0 0', fontSize: 17, color: 'var(--nav-text)', maxWidth: 720, lineHeight: 1.55 }}>
          We found {d.gaps} gap{d.gaps === 1 ? '' : 's'} across {d.areas} area{d.areas === 1 ? '' : 's'}. Pick the option that fits your budget. Nothing starts until you approve, and every change to your systems needs your written OK.
        </p>
        <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', marginTop: 22 }}>
          <a href="#options" style={{ ...big, padding: '0 20px', borderRadius: 12, background: '#fff', color: 'var(--nav)', fontWeight: 600, display: 'inline-flex', alignItems: 'center' }}>See your options ↓</a>
          {d.contact_email && <a href={`mailto:${d.contact_email}?subject=${encodeURIComponent(`${orgName} Health Check call`)}`} style={{ ...big, padding: '0 20px', borderRadius: 12, border: '1px solid #2C3E5C', color: '#fff', fontWeight: 600, display: 'inline-flex', alignItems: 'center' }}>Book a 30-minute review call</a>}
        </div>
      </section>

      <section id="options" aria-label="Choose an option" style={{ marginTop: 28 }}>
        <h2 className="h2" style={{ fontSize: 24, marginBottom: 14 }}>Choose an option</h2>
        <ClientOptionPicker options={d.options} totalGaps={d.gaps} value={chosen} onChange={(k) => !approved && setPick(k)} careRate={d.care_rate} />
        {d.proposal.intro && <p style={{ margin: '14px 0 0', fontSize: 15, lineHeight: 1.6 }}>{d.proposal.intro}</p>}
        <p style={{ margin: '8px 0 0', fontSize: 15, lineHeight: 1.6 }}><b>Option {chosen}:</b> {d.options.find((o: any) => o.key === chosen)?.summary}</p>
        <p className="muted" style={{ margin: '12px 0 0', fontSize: 13 }}>Microsoft licenses are billed at cost on top of KnackHook fees. The full report is the same document the reviewer signed (proposal version {d.proposal.version}).</p>
      </section>

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 24, alignItems: 'flex-start', marginTop: 28 }}>
        <NextSteps />
        {approved ? (
          <section role="status" style={{ flex: '1 1 380px', maxWidth: 460, background: 'var(--ok-soft)', border: '2px solid var(--ok)', borderRadius: 20, padding: 24, display: 'grid', gap: 10 }}>
            <div style={{ fontFamily: 'var(--font-display)', fontSize: 22, fontWeight: 700, color: 'var(--ok-text)' }}>Option {approved.option} approved</div>
            <div style={{ fontSize: 14, lineHeight: 1.55, color: 'var(--ok-text)' }}>Recorded with your name, title and time. KnackHook sends the signed quote, then we book the kickoff.</div>
            <div className="mono" style={{ fontSize: 13, color: 'var(--ok-text)' }}>Approval {approved.ref} · copy emailed to you</div>
          </section>
        ) : boardDone ? (
          <section role="status" style={{ flex: '1 1 380px', maxWidth: 460, background: 'var(--ok-soft)', border: '2px solid var(--ok)', borderRadius: 20, padding: 24, display: 'grid', gap: 10 }}>
            <div style={{ fontFamily: 'var(--font-display)', fontSize: 22, fontWeight: 700, color: 'var(--ok-text)' }}>Sent for board approval</div>
            <div style={{ fontSize: 14, lineHeight: 1.55, color: 'var(--ok-text)' }}>We are emailing a quote PDF for your board agenda. When the board approves, open this link again to record it.</div>
            <div className="mono" style={{ fontSize: 13, color: 'var(--ok-text)' }}>Quote {boardDone.ref} · Option {boardDone.option}</div>
          </section>
        ) : (
          <form aria-label="Approve" onSubmit={(e) => { e.preventDefault(); onApprove(); }}
            style={{ flex: '1 1 380px', maxWidth: 460, background: 'var(--surface)', border: '2px solid var(--accent)', borderRadius: 20, padding: 24, display: 'flex', flexDirection: 'column', gap: 14 }}>
            <h2 className="h2" style={{ fontSize: 20 }}>Approve Option {chosen}</h2>
            {d.board && <p style={{ margin: 0, fontSize: 13 }} className="muted">Board quote {d.board.ref} was prepared for Option {d.board.option_key}. Record the board’s decision here.</p>}
            <label className="field" style={{ fontSize: 14 }}>Full name
              <input className="input" style={big} autoComplete="name" value={name} onChange={(e) => setName(e.target.value)} required />
            </label>
            <label className="field" style={{ fontSize: 14 }}>Title
              <input className="input" style={big} autoComplete="organization-title" value={title} onChange={(e) => setTitle(e.target.value)} required />
            </label>
            <label style={{ display: 'flex', gap: 10, alignItems: 'flex-start', fontSize: 14, lineHeight: 1.5, minHeight: 44 }}>
              <input type="checkbox" checked={auth} onChange={() => setAuth(!auth)} style={{ width: 22, height: 22, margin: 0, flex: 'none' }} />
              I am authorized to approve this for my agency, or I will send it for board approval first.
            </label>
            <div style={{ fontSize: 13, color: 'var(--warn-text)', background: 'var(--warn-soft)', borderRadius: 12, padding: '12px 14px', lineHeight: 1.5 }}>
              Over your purchasing limit? Choose “Send for board approval” and we’ll prepare the quote for your agenda.
            </div>
            <div aria-live="polite" style={{ fontSize: 13, color: 'var(--danger)', fontWeight: 600 }}>
              {tried && !auth ? 'Tick the authority box first, or send it for board approval.' : tried && missing ? 'Enter your full name and title.' : ''}
            </div>
            {err ? <div className="error" role="alert">{err instanceof Error ? err.message : 'Something went wrong'}</div> : null}
            <button type="submit" className="btn" style={{ height: 52, fontSize: 16, justifyContent: 'center', background: auth ? undefined : '#94A3B8' }} aria-disabled={!auth} disabled={approve.isPending}>
              {approve.isPending ? 'Recording…' : `Approve Option ${chosen}`}
            </button>
            <button type="button" className="btn2" style={{ ...big, justifyContent: 'center' }} disabled={board.isPending || name.trim().length < 2}
              onClick={() => board.mutate()}>Send for board approval</button>
          </form>
        )}
      </div>
    </PortalFrame>
  );
}
