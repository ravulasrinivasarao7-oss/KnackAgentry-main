import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { get, post, ApiProblem } from '../lib/api';
import { PortalFrame, PortalGate } from './PortalGate';

/**
 * Screen 11 · Client request form (phone link, 390 px design; works at 320 px with 48 px controls).
 * Permanent per-client link, no login and no email code. Urgent security words open an incident on the server.
 */
export default function RequestForm() {
  return (
    <PortalGate kind="request">
      {({ token, orgName }) => <Form token={token} orgName={orgName} />}
    </PortalGate>
  );
}

const URGENCY = [
  { value: 'normal', label: 'A little: I can keep working' },
  { value: 'high', label: 'A lot: a deadline is at risk' },
  { value: 'urgent', label: 'I can’t work at all' },
] as const;

const field: React.CSSProperties = { minHeight: 48, fontSize: 16, fontWeight: 400 };
const labelStyle: React.CSSProperties = { fontSize: 14 };

function Form({ token, orgName }: { token: string; orgName: string }) {
  // Same query PortalGate already loaded: provides a verified support phone when configured.
  const status = useQuery({ queryKey: ['portal', 'request', token], queryFn: () => get<any>(`/v1/portal/request/${token}`), retry: false });
  const phone: string | undefined = status.data?.contact?.phone;
  const tel = phone?.replace(/[^\d+]/g, '');

  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [description, setDescription] = useState('');
  const [urgency, setUrgency] = useState<'normal' | 'high' | 'urgent'>('normal');
  const [shot, setShot] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [fieldErr, setFieldErr] = useState<Record<string, string>>({});
  const [done, setDone] = useState<{ ref: string; escalated: boolean; expected_reply: string; phone?: string } | null>(null);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErr(null); setFieldErr({}); setBusy(true);
    try {
      setDone(await post(`/v1/portal/request/${token}`, { name, email, description, urgency, screenshot_name: shot?.name }));
    } catch (x) {
      if (x instanceof ApiProblem && x.fields?.length) setFieldErr(Object.fromEntries(x.fields.map((f) => [f.path.replace(/^\//, ''), f.message])));
      setErr(x instanceof ApiProblem ? x.message : "We could not send your request. Please try again, or contact your organization's administrator.");
    }
    setBusy(false);
  };

  const hacked = (
    <div role="note" style={{ display: 'flex', gap: 10, alignItems: 'flex-start', background: 'var(--danger-soft)', border: '1px solid var(--danger)', borderRadius: 14, padding: '12px 14px', fontSize: 14, lineHeight: 1.5, color: 'var(--danger)' }}>
      <svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true" style={{ flex: 'none', marginTop: 2 }}><circle cx="9" cy="9" r="7.5" fill="none" stroke="currentColor" strokeWidth="1.6" /><path d="M9 5v5M9 12.5v.5" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" /></svg>
      <span><strong>Think you’ve been hacked?</strong> Don’t wait for email: {phone ? <>call <a href={`tel:${tel}`} style={{ color: 'inherit', fontWeight: 700, textDecoration: 'underline' }}>{phone}</a></> : "contact your organization's administrator"} now.</span>
    </div>
  );

  return (
    <PortalFrame narrow>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
        <header>
          <div style={{ fontSize: 12, color: 'var(--muted)', fontWeight: 600, letterSpacing: '.5px', textTransform: 'uppercase' }}>{orgName} · IT help</div>
          <h1 style={{ margin: '8px 0 6px', fontFamily: 'var(--font-display)', fontSize: 26, lineHeight: 1.15 }}>{done ? 'Request received' : 'Tell us what’s going on'}</h1>
          {!done && <p style={{ margin: 0, fontSize: 15, color: 'var(--muted)', lineHeight: 1.5 }}>A KnackHook technician reads every request. You’ll get a reply by email.</p>}
        </header>

        {done ? (
          <section aria-live="polite" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
            <div aria-hidden style={{ width: 56, height: 56, borderRadius: 999, background: done.escalated ? 'var(--danger)' : 'var(--ok)', color: '#fff', fontSize: 28, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>{done.escalated ? '!' : '✓'}</div>
            {done.escalated && (
              <div role="alert" style={{ background: 'var(--danger-soft)', border: '1px solid var(--danger)', borderRadius: 14, padding: 14, color: 'var(--danger)', fontSize: 15, lineHeight: 1.5 }}>
                <strong>This looks like it could be a security problem.</strong> Please {done.phone ? <>call <a href={`tel:${done.phone.replace(/[^\d+]/g, '')}`} style={{ color: 'inherit', fontWeight: 700, textDecoration: 'underline' }}>{done.phone}</a></> : "contact your organization's administrator"} now. Don’t use the affected account, and don’t turn off your computer.
              </div>
            )}
            <p style={{ margin: 0, fontSize: 15, lineHeight: 1.55, color: 'var(--neutral-text)' }}>
              Reference <b className="mono">{done.ref}</b>. {done.expected_reply} We’ll reply by email.
            </p>
            <button type="button" className="btn2" style={{ height: 48, justifyContent: 'center' }} onClick={() => { setDone(null); setDescription(''); setShot(null); setUrgency('normal'); }}>Send another request</button>
          </section>
        ) : (
          <form onSubmit={submit} noValidate style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
            {hacked}
            <label className="field" style={labelStyle}>Your name
              <input className="input" style={field} type="text" autoComplete="name" required value={name} onChange={(e) => setName(e.target.value)} aria-invalid={!!fieldErr.name} aria-describedby={fieldErr.name ? 'e-name' : undefined} />
              {fieldErr.name && <span id="e-name" style={{ color: 'var(--danger)', fontWeight: 500, fontSize: 13 }}>{fieldErr.name}</span>}
            </label>
            <label className="field" style={labelStyle}>Work email
              <input className="input" style={field} type="email" autoComplete="email" inputMode="email" required value={email} onChange={(e) => setEmail(e.target.value)} aria-invalid={!!fieldErr.email} aria-describedby={fieldErr.email ? 'e-email' : undefined} />
              {fieldErr.email && <span id="e-email" style={{ color: 'var(--danger)', fontWeight: 500, fontSize: 13 }}>{fieldErr.email}</span>}
            </label>
            <label className="field" style={labelStyle}>What’s going on?
              <textarea className="input" style={{ ...field, resize: 'vertical' }} rows={5} required placeholder="What were you trying to do, and what happened instead?" value={description} onChange={(e) => setDescription(e.target.value)} aria-describedby="no-pw" aria-invalid={!!fieldErr.description} />
              <span id="no-pw" style={{ fontSize: 13, fontWeight: 500, color: 'var(--muted)' }}>Never include passwords or sign-in codes. We’ll never ask for them.</span>
              {fieldErr.description && <span style={{ color: 'var(--danger)', fontWeight: 500, fontSize: 13 }}>{fieldErr.description}</span>}
            </label>
            <fieldset style={{ border: 0, margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: 8, minWidth: 0 }}>
              <legend style={{ fontSize: 14, fontWeight: 600, marginBottom: 8 }}>How much is it slowing you down?</legend>
              {URGENCY.map((u) => {
                const on = urgency === u.value;
                return (
                  <label key={u.value} style={{ display: 'flex', alignItems: 'center', gap: 10, minHeight: 48, padding: '0 14px', borderRadius: 12, background: on ? 'var(--accent-soft)' : 'var(--surface)', border: on ? '2px solid var(--accent)' : '1px solid var(--empty-border)', fontSize: 15, fontWeight: on ? 600 : 400, cursor: 'pointer' }}>
                    <input type="radio" name="urgency" value={u.value} checked={on} onChange={() => setUrgency(u.value)} style={{ width: 18, height: 18, flex: 'none' }} />
                    {u.label}
                  </label>
                );
              })}
            </fieldset>
            <div>
              <label style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 8, minHeight: 48, border: '1px dashed var(--neutral-text)', borderRadius: 12, fontSize: 14, fontWeight: 600, color: 'var(--neutral-text)', background: 'var(--surface)', cursor: 'pointer', padding: '0 12px', textAlign: 'center', position: 'relative' }}>
                <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><path d="M8 3v10M3 8h10" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" /></svg>
                {shot ? `Screenshot: ${shot.name}` : 'Add a screenshot (optional)'}
                <input type="file" accept="image/*" className="sr-only"
                  onChange={(e) => {
                    const f = e.target.files?.[0] ?? null;
                    if (f && f.size > 10 * 1024 * 1024) { setErr('That screenshot is over 10 MB. Please pick a smaller one.'); return; }
                    setShot(f);
                  }} />
              </label>
              {shot && <button type="button" className="btn2" style={{ marginTop: 8, height: 44 }} onClick={() => setShot(null)}>Remove screenshot</button>}
            </div>
            {err && <div className="error" role="alert">{err}</div>}
            <button className="btn" type="submit" disabled={busy} style={{ height: 52, borderRadius: 14, fontSize: 16, justifyContent: 'center' }}>{busy ? 'Sending…' : 'Send request'}</button>
            <p style={{ margin: 0, fontSize: 12, color: 'var(--muted)', lineHeight: 1.5, textAlign: 'center' }}>If {orgName} is a public agency, your request may be a public record.</p>
          </form>
        )}
      </div>
    </PortalFrame>
  );
}
