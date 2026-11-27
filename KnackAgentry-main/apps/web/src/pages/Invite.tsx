import { useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { get, post, ApiProblem } from '../lib/api';
import { Chip, Empty, ErrorState, Loading, PageHead, Segmented, shortDate, type Tone } from '../components/ui';

/** Screen 2 · Invite and links: create the organization, send it a secure link, track every link shared. */

const TYPES = ['Public agency', 'Special district', 'Nonprofit', 'Business'];
const PURPOSES = [
  { value: 'intake', label: 'Intake form' },
  { value: 'approve', label: 'Proposal approval' },
  { value: 'request', label: 'Request form' },
] as const;
const PURPOSE_LABEL: Record<string, string> = { intake: 'Intake form', approve: 'Proposal approval', step_ok: 'Step OK', request: 'Request form' };
const EXPIRY = [14, 30, 60] as const;
const STATUS: Record<string, { label: string; tone: Tone }> = {
  sent: { label: 'Sent', tone: 'neutral' },
  opened: { label: 'Opened', tone: 'info' },
  in_progress: { label: 'In progress', tone: 'info' },
  submitted: { label: 'Submitted', tone: 'ok' },
  awaiting_decision: { label: 'Awaiting decision', tone: 'warn' },
  active: { label: 'Active', tone: 'ok' },
  expired: { label: 'Expired', tone: 'bad' },
  revoked: { label: 'Revoked', tone: 'bad' },
};
const FILTERS = ['all', 'sent', 'opened', 'in_progress', 'submitted', 'awaiting_decision', 'active', 'expired', 'revoked'] as const;
const FLOW = [
  ['Email from KnackHook LLC', 'with the link and what to expect (about 30 minutes).'],
  ['Opens the link', 'enters the email code; no account or password needed.'],
  ['Fills 15 sections', 'answers save as they go; Not sure is always allowed.'],
  ['Reviews and submits', 'gets a reference number and a copy by email.'],
  ['Lands in KnackAgentry', 'stage moves to Intake review; staff see it on Home.'],
];

type Created = { url: string; orgName: string; email?: string; emailed: boolean; purpose: string; expiry: number | null; opts: Opts };
type Opts = { reminders: boolean; email_code: boolean; copy_account_manager: boolean };

const when = (d: string | null | undefined) => (d ? new Date(d).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : '');

function activity(l: any): string {
  switch (l.status) {
    case 'submitted': return `Submitted ${shortDate(l.submitted_at ?? l.last_activity_at)}${l.purpose === 'intake' ? ` · ${l.answered} of 47` : ''}`;
    case 'in_progress': return `${l.progress}% answered · last active ${when(l.last_activity_at)}`;
    case 'opened': return `Opened ${when(l.opened_at)}`;
    case 'sent': return `Sent ${shortDate(l.created_at)} · not opened`;
    case 'awaiting_decision': return `Opened ${when(l.opened_at ?? l.last_activity_at)}`;
    case 'active': return l.last_activity_at ? `Permanent · last used ${when(l.last_activity_at)}` : 'Permanent · not used yet';
    case 'expired': return l.opened_at ? `Last opened ${shortDate(l.last_activity_at ?? l.opened_at)}` : 'Never opened';
    case 'revoked': return `Revoked ${shortDate(l.revoked_at)}`;
    default: return '';
  }
}

function expiry(l: any): string {
  if (l.status === 'submitted') return 'Used';
  if (!l.expires_at) return 'No expiry';
  const d = new Date(l.expires_at);
  return d < new Date() ? `Expired ${shortDate(d)}` : shortDate(d);
}

function openHref(l: any): { to: string; label: string } {
  if (l.purpose === 'intake') return { to: `/clients/${l.organization_id}/intake`, label: l.status === 'submitted' ? 'Review' : 'Preview' };
  if (l.purpose === 'approve') return { to: `/clients/${l.organization_id}/proposal`, label: 'Proposal' };
  if (l.purpose === 'step_ok') return { to: `/clients/${l.organization_id}/plan`, label: 'Plan' };
  return { to: '/desk', label: 'Desk' };
}

export default function Invite(_props: { clientId?: string }) {
  const qc = useQueryClient();
  const [mode, setMode] = useState<'new' | 'existing'>('new');
  const [f, setF] = useState({ name: '', staff_count: '', domain: '', state: 'WA', contact_name: '', contact_email: '' });
  const [type, setType] = useState('Special district');
  const [orgId, setOrgId] = useState('');
  const [purpose, setPurpose] = useState<'intake' | 'approve' | 'request'>('intake');
  const [days, setDays] = useState<number>(30);
  const [opts, setOpts] = useState<Opts>({ reminders: true, email_code: true, copy_account_manager: false });
  // email_code is decided by purpose (spec 8.4): intake and approval always ask for it
  const [created, setCreated] = useState<Created | null>(null);
  const [copied, setCopied] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [filter, setFilter] = useState<(typeof FILTERS)[number]>('all');
  const [limit, setLimit] = useState(50);

  const clients = useQuery({ queryKey: ['clients'], queryFn: () => get<{ items: any[] }>('/v1/clients') });
  const links = useQuery({
    queryKey: ['links', filter, limit],
    queryFn: () => get<any>(`/v1/links?limit=${limit}${filter === 'all' ? '' : `&status=${filter}`}`),
    refetchInterval: 15_000, // status and progress update without reload
  });

  const refresh = () => {
    qc.invalidateQueries({ queryKey: ['links'] });
    qc.invalidateQueries({ queryKey: ['clients'] });
    qc.invalidateQueries({ queryKey: ['home'] });
  };

  const create = useMutation({
    mutationFn: async () => {
      let id = orgId;
      let name = clients.data?.items.find((c) => c.id === orgId)?.name ?? '';
      let contactId: string | undefined;
      let email: string | undefined;
      if (mode === 'new') {
        const r = await post<any>('/v1/organizations', {
          name: f.name.trim(), type, staff_count: f.staff_count ? Number(f.staff_count) : undefined,
          domain: f.domain.trim(), state: f.state.trim().toUpperCase(), contact_name: f.contact_name.trim(), contact_email: f.contact_email.trim(),
        });
        id = r.org.id; name = r.org.name; contactId = r.contact.id; email = r.contact.email;
        // If the link step fails, retrying uses the organization just created instead of creating it twice
        setOrgId(id); setMode('existing');
      }
      if (!id) throw new Error('Choose a client');
      const out = await post<any>(`/v1/organizations/${id}/links`, {
        purpose, contact_id: contactId, expiry_days: days, reminders: opts.reminders, email_code: opts.email_code,
        copy_account_manager: opts.copy_account_manager, send_email: true,
      });
      return { url: out.url, orgName: name, email, emailed: !!out.link.contact_id, purpose, expiry: purpose === 'request' ? null : days, opts };
    },
    onSuccess: (c) => { setCreated(c); setCopied(false); setErr(null); refresh(); },
    onError: (e) => {
      if (e instanceof ApiProblem && e.fields?.length) setErr(e.fields.map((x) => `${x.path.replace('body.', '').replace('/', '')}: ${x.message}`).join(' · '));
      else setErr(e instanceof Error ? e.message : 'Could not create the link');
      refresh();
    },
  });

  const act = useMutation({
    mutationFn: async ({ id, kind }: { id: string; kind: 'revoke' | 'resend'; l: any }) => post<any>(`/v1/links/${id}/${kind}`),
    onSuccess: (out, v) => {
      if (v.kind === 'resend') {
        setCreated({ url: out.url, orgName: v.l.org_name, email: v.l.contact_email, emailed: !!out.link.contact_id, purpose: v.l.purpose, expiry: null, opts: out.link.settings ?? opts });
        setCopied(false);
      }
      refresh();
    },
  });

  const submit = (e: FormEvent) => { e.preventDefault(); setErr(null); create.mutate(); };
  const copy = async () => {
    if (!created) return;
    try { await navigator.clipboard.writeText(created.url); setCopied(true); } catch { setCopied(false); }
  };
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement>) => setF({ ...f, [k]: e.target.value });

  return (
    <>
      <PageHead
        eyebrow="Workspace · secure links for clients · every link is single-purpose, expiring and logged"
        title="Invite an organization and share its intake link"
        lede="Create the organization, generate its secure link and send it. The client opens the step-by-step intake form from that link; on submit the answers land in the staff Intake review. The same screen tracks every link you have shared."
        actions={<Link className="btn2" to="/home">Back to Home</Link>}
      />

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 380px), 1fr))', gap: 18, alignItems: 'start' }}>
        <form className="card" style={{ padding: 20 }} onSubmit={submit} aria-label="Create a secure link">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
            <h2 className="h2">1 · Organization and contact</h2>
            <Segmented label="Organization" value={mode} onChange={setMode} options={[{ value: 'new', label: 'New organization' }, { value: 'existing', label: 'Existing client' }]} />
          </div>
          {mode === 'new' ? (
            <>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: 12, marginTop: 14 }}>
                <label className="field">Organization name<input className="input" required minLength={2} value={f.name} onChange={set('name')} autoComplete="organization" /></label>
                <label className="field">Approx. staff<input className="input" type="number" min={1} inputMode="numeric" value={f.staff_count} onChange={set('staff_count')} /></label>
                <label className="field">Main website or email domain<input className="input" placeholder="example.org" value={f.domain} onChange={set('domain')} /></label>
                <label className="field">State (2 letters)<input className="input" required maxLength={2} minLength={2} value={f.state} onChange={set('state')} /></label>
                <label className="field">Contact name<input className="input" required minLength={2} value={f.contact_name} onChange={set('contact_name')} autoComplete="name" /></label>
                <label className="field">Contact email<input className="input" type="email" required value={f.contact_email} onChange={set('contact_email')} autoComplete="email" /></label>
              </div>
              <fieldset style={{ border: 0, padding: 0, margin: '14px 0 0' }}>
                <legend style={{ fontSize: 13, fontWeight: 600, padding: 0 }}>Organization type</legend>
                <Pills value={type} options={TYPES.map((t) => ({ value: t, label: t }))} onChange={setType} />
              </fieldset>
            </>
          ) : (
            <label className="field" style={{ marginTop: 14 }}>Client
              <select className="input" required value={orgId} onChange={(e) => setOrgId(e.target.value)}>
                <option value="">Choose a client</option>
                {clients.data?.items.map((c) => <option key={c.id} value={c.id}>{c.name} · {c.stage_label}</option>)}
              </select>
              <span className="muted" style={{ fontWeight: 400, fontSize: 12 }}>The link goes to the client's main contact (approver first).</span>
            </label>
          )}

          <h2 className="h2" style={{ marginTop: 22 }}>2 · Link settings</h2>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: 14, marginTop: 12 }}>
            <fieldset style={{ border: 0, padding: 0, margin: 0 }}>
              <legend style={{ fontSize: 13, fontWeight: 600, padding: 0 }}>Purpose</legend>
              <Pills value={purpose} options={PURPOSES as any} onChange={(v) => setPurpose(v as any)} />
            </fieldset>
            <fieldset style={{ border: 0, padding: 0, margin: 0 }} disabled={purpose === 'request'}>
              <legend style={{ fontSize: 13, fontWeight: 600, padding: 0 }}>Expires after</legend>
              <Pills value={String(days)} options={EXPIRY.map((d) => ({ value: String(d), label: `${d} days` }))} onChange={(v) => setDays(Number(v))} />
              {purpose === 'request' && <div className="muted" style={{ fontSize: 12, marginTop: 6 }}>Request form links stay active until revoked.</div>}
            </fieldset>
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 4, marginTop: 14 }}>
            <Check checked={opts.reminders} onChange={(v) => setOpts({ ...opts, reminders: v })}>Email reminders on day 3 and day 7 if not finished</Check>
            <Check checked={purpose !== 'request'} onChange={() => {}} disabled>
              {purpose !== 'request' ? 'Ask for a 6-digit email code when the link is opened (always on for intake and approval)' : 'Request form links open without a code'}
            </Check>
            <Check checked={purpose === 'intake'} onChange={() => {}} disabled>Ask for scan consent inside the form (section 4)</Check>
            <Check checked={opts.copy_account_manager} onChange={(v) => setOpts({ ...opts, copy_account_manager: v })}>Copy the account manager on every email</Check>
          </div>
          {err && <div className="error" role="alert" style={{ marginTop: 12 }}>{err}</div>}
          <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: 18 }}>
            <button className="btn" disabled={create.isPending}>{create.isPending ? 'Creating…' : created ? 'Create a new link' : 'Create secure link'}</button>
          </div>
        </form>

        <section style={{ display: 'flex', flexDirection: 'column', gap: 14 }} aria-label="Link result">
          <div aria-live="polite">
            {created ? (
              <div style={{ background: 'var(--ok-soft)', border: '2px solid var(--ok)', borderRadius: 20, padding: 20 }}>
                <div style={{ fontFamily: 'var(--font-display)', fontSize: 19, fontWeight: 700, color: 'var(--ok-text)' }}>Secure link ready for {created.orgName}</div>
                <div style={{ display: 'flex', gap: 8, marginTop: 12, alignItems: 'center' }}>
                  <input className="input mono" readOnly value={created.url} aria-label="Secure link" onFocus={(e) => e.target.select()} style={{ flex: 1, minWidth: 0, fontSize: 13 }} />
                  <button type="button" className="btn2" onClick={copy}>{copied ? 'Copied ✓' : 'Copy'}</button>
                </div>
                <div style={{ fontSize: 12, color: 'var(--ok-text)', marginTop: 8, lineHeight: 1.5 }}>
                  {created.expiry ? `Expires in ${created.expiry} days` : created.purpose === 'request' ? 'No expiry' : 'Same expiry as before'}
                  {created.purpose !== 'request' ? ' · email code required' : ''}
                  {created.opts.reminders ? ' · reminders day 3 and 7' : ''}. Shown now only; Resend makes a new link and revokes this one.
                </div>
                <div style={{ display: 'flex', gap: 8, marginTop: 14, flexWrap: 'wrap' }}>
                  <button type="button" className="btn btn-ok" disabled={created.emailed} aria-disabled={created.emailed}>
                    {created.emailed ? `Emailed to ${created.email ?? 'the contact'} ✓` : 'No contact email on file'}
                  </button>
                  <a className="btn2" href={created.url} target="_blank" rel="noopener noreferrer">Open as the client →</a>
                </div>
              </div>
            ) : (
              <div className="empty" style={{ borderWidth: 2, borderRadius: 20, lineHeight: 1.5 }}>
                Fill in the organization and press <b>Create secure link</b>. The link appears here once; it is stored only as a hash.
              </div>
            )}
          </div>
          <div className="dark">
            <h2 className="h2" style={{ fontSize: 16 }}>What the client gets</h2>
            <ol style={{ listStyle: 'none', margin: 0, padding: 0 }}>
              {FLOW.map(([t, d], i) => (
                <li key={t} style={{ display: 'flex', gap: 10, marginTop: 10, fontSize: 13, lineHeight: 1.45 }}>
                  <span aria-hidden style={{ width: 22, height: 22, flex: 'none', borderRadius: 999, background: 'var(--accent)', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', fontSize: 11, fontWeight: 700 }}>{i + 1}</span>
                  <span><b>{t}</b> <span style={{ color: 'var(--nav-text)' }}>{d}</span></span>
                </li>
              ))}
            </ol>
          </div>
        </section>
      </div>

      <section aria-label="Shared links" className="card" style={{ overflow: 'hidden' }}>
        <div style={{ padding: '14px 20px', borderBottom: '1px solid var(--line2)', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
          <h2 className="h2">Shared links</h2>
          <span className="muted" style={{ fontSize: 12 }}>Opens, progress and submits update live (every 15 seconds)</span>
        </div>
        <div style={{ padding: '12px 20px 0' }}>
          <Segmented
            label="Filter by status"
            value={filter}
            onChange={(v) => { setFilter(v); setLimit(50); }}
            options={FILTERS.map((s) => {
              const n = s === 'all' ? Object.values(links.data?.counts ?? {}).reduce((a: number, b: any) => a + Number(b), 0) : links.data?.counts?.[s] ?? 0;
              return { value: s, label: `${s === 'all' ? 'All' : STATUS[s].label}${links.data ? ` · ${n}` : ''}` };
            })}
          />
        </div>
        {act.error && <div className="error" role="alert" style={{ margin: '12px 20px 0' }}>{act.error instanceof Error ? act.error.message : 'Could not update the link'}</div>}
        <div style={{ padding: 12 }}>
          {links.isLoading ? <Loading rows={3} /> : links.error ? <ErrorState error={links.error} /> : !links.data.items.length ? (
            <Empty>{filter === 'all' ? 'No links shared yet. Create one above; it shows here with its status and progress.' : `No ${STATUS[filter].label.toLowerCase()} links.`}</Empty>
          ) : (
            <div className="table">
              <table>
                <thead>
                  <tr><th scope="col">Organization · contact</th><th scope="col">Purpose</th><th scope="col">Status</th><th scope="col">Progress</th><th scope="col">Expires</th><th scope="col">Actions</th></tr>
                </thead>
                <tbody>
                  {links.data.items.map((l: any) => {
                    const s = STATUS[l.status] ?? { label: l.status, tone: 'neutral' as Tone };
                    const open = openHref(l);
                    const pct = l.status === 'revoked' ? 0 : Math.max(0, Math.min(100, Number(l.progress) || 0));
                    const done = l.status === 'submitted' || l.status === 'active';
                    const canRevoke = !['revoked', 'expired', 'submitted'].includes(l.status);
                    const canResend = !['revoked', 'submitted'].includes(l.status);
                    const busy = act.isPending && act.variables?.id === l.id;
                    return (
                      <tr key={l.id}>
                        <td>
                          <div style={{ fontSize: 14, fontWeight: 600 }}>{l.org_name}</div>
                          <div className="muted" style={{ fontSize: 12 }}>{l.contact_name ?? 'No contact'}{l.contact_email ? ` · ${l.contact_email}` : ''}</div>
                        </td>
                        <td>{PURPOSE_LABEL[l.purpose] ?? l.purpose}</td>
                        <td><Chip tone={s.tone}>{s.label}</Chip></td>
                        <td style={{ minWidth: 170 }}>
                          <div role="progressbar" aria-label={`${l.org_name} progress`} aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100}
                            style={{ height: 6, borderRadius: 999, background: 'var(--line2)', overflow: 'hidden', marginTop: 6 }}>
                            <span style={{ display: 'block', height: '100%', width: `${pct}%`, background: done ? 'var(--ok)' : 'var(--accent)' }} />
                          </div>
                          <div className="muted" style={{ fontSize: 11, marginTop: 3 }}>{activity(l)}</div>
                        </td>
                        <td style={{ fontSize: 12 }}>{expiry(l)}</td>
                        <td>
                          <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap', alignItems: 'center' }}>
                            <Link to={open.to} style={{ fontWeight: 600, padding: '10px 6px' }}>{open.label}</Link>
                            {canRevoke && (
                              <button type="button" disabled={busy} style={linkBtn('var(--danger)')}
                                onClick={() => { if (confirm(`Revoke this ${PURPOSE_LABEL[l.purpose]?.toLowerCase()} link for ${l.org_name}? The client will see a friendly page with your contact.`)) act.mutate({ id: l.id, kind: 'revoke', l }); }}>
                                Revoke
                              </button>
                            )}
                            {canResend && (
                              <button type="button" disabled={busy} style={linkBtn('var(--accent)')}
                                onClick={() => { if (confirm(`Send ${l.org_name} a new link? The current link stops working.`)) act.mutate({ id: l.id, kind: 'resend', l }); }}>
                                Resend
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
          {links.data?.next_cursor && (
            <div style={{ display: 'flex', justifyContent: 'center', marginTop: 12 }}>
              <button type="button" className="btn2" onClick={() => setLimit(limit + 50)} disabled={links.isFetching}>Show more links</button>
            </div>
          )}
        </div>
      </section>
      <p className="muted" style={{ margin: 0, fontSize: 12 }}>Organizations marked (sample) are fictional. Links use 256-bit random tokens; only a hash is stored.</p>
    </>
  );
}

const linkBtn = (color: string): React.CSSProperties => ({
  background: 'none', border: 0, padding: '10px 6px', minHeight: 44, font: 'inherit', fontWeight: 600, color, cursor: 'pointer',
});

/** Single-choice pill group (radio semantics via aria-pressed buttons, as in the design). */
function Pills({ value, options, onChange }: { value: string; options: readonly { value: string; label: string }[]; onChange: (v: string) => void }) {
  return (
    <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 6 }}>
      {options.map((o) => {
        const on = o.value === value;
        return (
          <button key={o.value} type="button" aria-pressed={on} onClick={() => onChange(o.value)}
            style={{
              minHeight: 44, padding: '0 14px', borderRadius: 999, fontSize: 13, fontFamily: 'inherit', cursor: 'pointer',
              background: on ? 'var(--accent)' : 'var(--surface)', color: on ? '#FFFFFF' : 'var(--neutral-text)',
              border: `1px solid ${on ? 'var(--accent)' : 'var(--empty-border)'}`, fontWeight: on ? 600 : 400,
            }}>
            {o.label}
          </button>
        );
      })}
    </div>
  );
}

function Check({ checked, onChange, disabled, children }: { checked: boolean; onChange: (v: boolean) => void; disabled?: boolean; children: React.ReactNode }) {
  return (
    <label style={{ display: 'flex', gap: 10, alignItems: 'center', fontSize: 13, minHeight: 36, cursor: disabled ? 'default' : 'pointer', color: disabled ? 'var(--muted)' : 'var(--ink)' }}>
      <input type="checkbox" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} style={{ width: 20, height: 20, accentColor: 'var(--accent)', flex: 'none' }} />
      {children}
    </label>
  );
}
