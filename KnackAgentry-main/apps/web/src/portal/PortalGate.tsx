import { useState, type ReactNode } from 'react';
import { useParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { get, post, ApiProblem } from '../lib/api';
import { portalLinkMessages, type SavedAnswersState } from './link-messaging';

/**
 * Client-facing secure-link wrapper (spec 8.4). No side menu, no account.
 * Shows the friendly page for revoked/expired links and asks for the 6-digit email code where required.
 * Children render only once the link is valid and verified.
 */
export function PortalGate({ kind, children }: { kind: 'intake' | 'approve' | 'ok' | 'request'; children: (a: { token: string; orgName: string }) => ReactNode }) {
  const { token = '' } = useParams();
  const qc = useQueryClient();
  const status = useQuery({ queryKey: ['portal', kind, token], queryFn: () => get<any>(`/v1/portal/${kind}/${token}`), retry: false });

  if (status.isLoading) return <PortalFrame><p aria-busy="true">Opening your secure link…</p></PortalFrame>;
  if (status.error) return <PortalFrame><p role="alert">We could not open this link right now. Please try again in a minute.</p></PortalFrame>;
  const s = status.data;
  if (!s.ok) return <Friendly reason={s.reason} answersState={s.answers_state} contact={s.contact} />;
  if (s.needs_code && !s.verified) return <CodeStep kind={kind} token={token} orgName={s.org_name} onDone={() => qc.invalidateQueries({ queryKey: ['portal', kind, token] })} />;
  return <>{children({ token, orgName: s.org_name })}</>;
}

export function PortalFrame({ children, narrow }: { children: ReactNode; narrow?: boolean }) {
  return (
    <div style={{ minHeight: '100vh', background: 'var(--ground)' }}>
      <header style={{ background: 'var(--nav)', color: '#fff', padding: '14px 20px', fontFamily: 'var(--font-display)', fontWeight: 700, fontSize: 17 }}>
        KnackAgentry <span style={{ fontFamily: 'var(--font-body)', fontWeight: 500, fontSize: 13, color: 'var(--nav-text)' }}>by KnackHook</span>
      </header>
      <main id="main" style={{ maxWidth: narrow ? 480 : 1180, margin: '0 auto', padding: '24px 16px 48px' }}>{children}</main>
    </div>
  );
}

function Friendly({ reason, answersState, contact }: {
  reason: string;
  answersState?: SavedAnswersState;
  contact?: { email?: string; phone?: string };
}) {
  const { heading, answers } = portalLinkMessages(reason, answersState);
  return (
    <PortalFrame narrow>
      <div className="card pad" role="alert">
        <h1 className="h2" style={{ fontSize: 22 }}>{heading}</h1>
        <p className="muted" style={{ lineHeight: 1.6 }}>
          {answers}{' '}
          {contact?.email || contact?.phone
            ? <>Ask your KnackHook contact for a new link:{contact.email && <> email <a href={`mailto:${contact.email}`}>{contact.email}</a></>}{contact.phone && <> or call <a href={`tel:${contact.phone.replace(/[^\d+]/g, '')}`}>{contact.phone}</a></>}.</>
            : <>Please contact your organization&apos;s administrator for a new link.</>}
          {!contact?.phone && contact?.email && <> For phone support, contact your organization&apos;s administrator.</>}
        </p>
      </div>
    </PortalFrame>
  );
}

function CodeStep({ kind, token, orgName, onDone }: { kind: string; token: string; orgName: string; onDone: () => void }) {
  const [sent, setSent] = useState<{ sentTo: string; devCode?: string } | null>(null);
  const [code, setCode] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const send = async () => {
    setErr(null); setBusy(true);
    try { setSent(await post(`/v1/portal/${kind}/${token}/code`)); } catch (e) { setErr(e instanceof ApiProblem ? e.message : 'Could not send the code'); }
    setBusy(false);
  };
  const verify = async (e: React.FormEvent) => {
    e.preventDefault(); setErr(null); setBusy(true);
    try { await post(`/v1/portal/${kind}/${token}/verify`, { code }); onDone(); } catch (e) { setErr(e instanceof ApiProblem ? e.message : 'Could not check the code'); }
    setBusy(false);
  };
  return (
    <PortalFrame narrow>
      <div className="card pad" style={{ display: 'grid', gap: 14 }}>
        <h1 className="h2" style={{ fontSize: 22 }}>{orgName}</h1>
        <p className="muted" style={{ margin: 0, lineHeight: 1.6 }}>To keep your answers private, we email a 6-digit code to the contact on file before opening this link.</p>
        {!sent ? (
          <button className="btn" onClick={send} disabled={busy}>Email me a code</button>
        ) : (
          <form onSubmit={verify} style={{ display: 'grid', gap: 10 }}>
            <p style={{ margin: 0, fontSize: 14 }} aria-live="polite">We sent a code to {sent.sentTo}. It works for 10 minutes.</p>
            {sent.devCode && <p className="mono" style={{ margin: 0, fontSize: 12 }}>Dev mode code: {sent.devCode}</p>}
            <label className="field">6-digit code
              <input className="input" inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} required />
            </label>
            <button className="btn" disabled={busy || code.length !== 6}>Open</button>
            <button type="button" className="btn2" onClick={send} disabled={busy}>Send a new code</button>
          </form>
        )}
        {err && <div className="error" role="alert">{err}</div>}
      </div>
    </PortalFrame>
  );
}
