import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { get, post } from '../lib/api';
import { Chip, Empty, ErrorState, Loading, PageHead, shortDate, type Tone } from '../components/ui';
import { DarkTile, MutationError, StepDot, dateTime } from '../components/care/common';
import '../components/care/care.css';

/** Screen 13 · Backup and recovery: prove that data can come back. */

const STATUS: Record<string, { label: string; tone: Tone }> = {
  protected: { label: 'Protected', tone: 'ok' },
  partial: { label: 'Partial', tone: 'warn' },
  test_overdue: { label: 'Test overdue', tone: 'warn' },
  untested: { label: 'Untested', tone: 'bad' },
  missing: { label: 'Not backed up', tone: 'bad' },
};

const GUIDE = [
  ['Pick what to restore', 'Choose the system and name the file, mailbox or site.'],
  ['Check holds', 'If the client has data under a records request or legal hold, the restore goes to a new location only.'],
  ['Choose destination', 'Original location or an alternate location (new folder or download).'],
  ['Approve and log', 'Record the result and time taken. Every restore counts as a restore test.'],
];

export default function Backup({ clientId }: { clientId: string }) {
  const q = useQuery({ queryKey: ['backup', clientId], queryFn: () => get<any>(`/v1/clients/${clientId}/backup`) });
  const [wizard, setWizard] = useState<null | { targetId: string; test: boolean }>(null);

  if (q.isLoading) return <Loading rows={4} />;
  if (q.error) return <ErrorState error={q.error} />;
  const d = q.data;
  const overdue = d.targets.find((t: any) => t.effective_status === 'untested' || t.effective_status === 'test_overdue');

  return (
    <>
      <PageHead
        eyebrow={`${d.org.name}${d.last_copy_at ? ` · last copy ${dateTime(d.last_copy_at)}` : ''}`}
        title={d.total ? `Backup and recovery: ${d.proven} of ${d.total} systems proven` : 'Backup and recovery'}
        lede="What is backed up, how far back it goes, and when a restore was last proven. A backup that has never been restored counts as untested. Restores never overwrite data under a records hold."
        actions={d.targets.length ? (
          <>
            <button className="btn2" onClick={() => setWizard({ targetId: (overdue ?? d.targets[0]).id, test: true })}>Run restore test</button>
            <button className="btn" onClick={() => setWizard({ targetId: '', test: false })}>Restore something</button>
          </>
        ) : undefined}
      />

      <section className="card" style={{ overflow: 'hidden' }} aria-label="Backup coverage">
        {d.targets.length === 0 ? (
          <div style={{ padding: 18 }}><Empty>No backup coverage recorded for this client yet. Systems appear here once the technician records them during onboarding.</Empty></div>
        ) : (
          <div className="table">
            <table>
              <thead><tr><th>System</th><th>Protected by</th><th>Goes back</th><th>Last copy</th><th>Last restore test</th><th>Status</th></tr></thead>
              <tbody>
                {d.targets.map((t: any) => {
                  const s = STATUS[t.effective_status] ?? STATUS.untested;
                  const late = t.effective_status === 'test_overdue' || t.effective_status === 'untested';
                  return (
                    <tr key={t.id}>
                      <td style={{ fontWeight: 600, fontSize: 14 }}>{t.system}</td>
                      <td>{t.method}</td>
                      <td>{t.retention ?? <span className="muted">Not recorded</span>}</td>
                      <td>{t.last_copy_at ? dateTime(t.last_copy_at) : <span className="muted">None</span>}</td>
                      <td style={{ color: late ? 'var(--danger)' : undefined }}>
                        {t.last_test ? `${shortDate(t.last_test)} · ${t.last_test_item}${t.last_result !== 'pass' ? ` (${t.last_result})` : ''}` : 'Never restored'}
                        {t.effective_status === 'test_overdue' && <div style={{ fontSize: 12 }}>Over {d.test_window_days} days ago</div>}
                      </td>
                      <td><Chip tone={s.tone}>{s.label}</Chip></td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <div className="care-split">
        <section className="dark" aria-label="3-2-1 check and targets">
          <h2 className="h2" style={{ fontSize: 16 }}>3-2-1 check and targets</h2>
          <div className="care-tiles" style={{ marginTop: 12 }}>
            {d.rule321.map((r: any) => (
              <DarkTile key={r.t} style={{ borderTop: `4px solid ${r.met ? 'var(--ok)' : 'var(--danger)'}`, borderRadius: 14, padding: 12 }}>
                <div style={{ fontFamily: 'var(--font-display)', fontSize: 28, fontWeight: 700 }}>{r.n}</div>
                <div style={{ fontSize: 13, fontWeight: 600 }}>{r.t} · {r.met ? 'Met' : 'Not met'}</div>
                <div style={{ fontSize: 11, color: 'var(--nav-text)', marginTop: 4, lineHeight: 1.45 }}>{r.d}</div>
              </DarkTile>
            ))}
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: 10, marginTop: 12 }}>
            <Target label="Data loss allowed" value={d.recovery.rpo ?? 'Not set'} />
            <Target label="Back up and running in" value={d.recovery.rto ?? 'Not set'} />
            <Target label={`Restore tests, last ${d.test_window_days} days`} value={d.recovery.tested_in_window} />
            <Target label="Next drill" value={d.recovery.next_drill ?? 'None due'} />
          </div>
          <div style={{ fontSize: 11, color: 'var(--nav-muted)', marginTop: 10 }}>
            {d.recovery.source ? `Recovery targets from ${d.recovery.source}.` : 'Recovery targets appear once intake question Q10.3 (how long could you work without email) is answered.'}
          </div>
        </section>

        <section className="card pad" aria-label="Restore">
          <h2 className="h2">Restore a file, mailbox or site</h2>
          {wizard ? (
            <RestoreWizard key={wizard.targetId + wizard.test} clientId={clientId} data={d} initialTarget={wizard.targetId} test={wizard.test} onClose={() => setWizard(null)} />
          ) : (
            <>
              {GUIDE.map(([t, desc], i) => (
                <div key={t} style={{ display: 'flex', gap: 12, alignItems: 'flex-start', marginTop: 12 }}>
                  <StepDot state="todo" n={i + 1} size={28} />
                  <div style={{ flex: 1, border: '1px solid var(--line)', borderRadius: 12, padding: '10px 12px', background: 'var(--table-head)' }}>
                    <div style={{ fontSize: 14, fontWeight: 600 }}>{t}</div>
                    <div className="muted" style={{ fontSize: 12, marginTop: 2, lineHeight: 1.45 }}>{desc}</div>
                  </div>
                </div>
              ))}
              {d.holds.length > 0 && <p style={{ fontSize: 13, marginBottom: 0 }}><Chip tone="warn">{d.holds.length} active hold{d.holds.length === 1 ? '' : 's'}</Chip> Restores for this client go to an alternate location.</p>}
              {d.targets.length > 0 && <button className="btn" style={{ marginTop: 14 }} onClick={() => setWizard({ targetId: '', test: false })}>Start a restore</button>}
            </>
          )}
        </section>
      </div>

      <section className="card" style={{ overflow: 'hidden' }} aria-label="Restore test history">
        <div style={{ padding: '14px 18px' }}><h2 className="h2">Restore test history</h2></div>
        {d.history.length === 0 ? (
          <div style={{ padding: '0 18px 18px' }}><Empty>No restores logged yet. Every restore, test or real, is recorded here with who ran it and how long it took.</Empty></div>
        ) : (
          <div className="table">
            <table>
              <thead><tr><th>When</th><th>System</th><th>Item</th><th>Result</th><th>Minutes</th><th>By</th><th>Notes</th></tr></thead>
              <tbody>
                {d.history.map((h: any) => (
                  <tr key={h.id}>
                    <td style={{ whiteSpace: 'nowrap' }}>{dateTime(h.tested_at)}</td>
                    <td>{h.system}</td>
                    <td>{h.item}</td>
                    <td><Chip tone={h.result === 'pass' ? 'ok' : h.result === 'fail' ? 'bad' : 'info'}>{h.result === 'pass' ? 'Pass' : h.result === 'fail' ? 'Fail' : 'In progress'}</Chip></td>
                    <td>{h.minutes ?? ''}</td>
                    <td>{h.by_name}</td>
                    <td className="muted" style={{ fontSize: 12 }}>{h.notes}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
      <p className="muted" style={{ margin: 0, fontSize: 12 }}>Confirm restore-point limits in Microsoft documentation. Prices for Microsoft 365 Backup are in the Library price table. Vendor-managed systems are tracked, not backed up by KnackHook.</p>
    </>
  );
}

function Target({ label, value }: { label: string; value: string }) {
  return (
    <DarkTile>
      <div style={{ fontSize: 11, color: 'var(--nav-muted)' }}>{label}</div>
      <div style={{ fontSize: 14, fontWeight: 600, marginTop: 2 }}>{value}</div>
    </DarkTile>
  );
}

function RestoreWizard({ clientId, data, initialTarget, test, onClose }: { clientId: string; data: any; initialTarget: string; test: boolean; onClose: () => void }) {
  const qc = useQueryClient();
  const held = data.holds.length > 0;
  const [step, setStep] = useState(1);
  const [targetId, setTargetId] = useState(initialTarget);
  const [item, setItem] = useState('');
  const [destination, setDestination] = useState<'original' | 'alternate'>(held || test ? 'alternate' : 'original');
  const [reason, setReason] = useState(test ? 'Scheduled restore test' : '');
  const [result, setResult] = useState<'pass' | 'fail'>('pass');
  const [minutes, setMinutes] = useState('');
  const m = useMutation({
    mutationFn: () => post(`/v1/clients/${clientId}/restores`, { target_id: targetId, item, destination, reason: reason || undefined, result, minutes: minutes ? Number(minutes) : undefined }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['backup', clientId] }); qc.invalidateQueries({ queryKey: ['home'] }); setStep(5); },
  });
  const target = data.targets.find((t: any) => t.id === targetId);
  const steps = ['Pick what to restore', 'Check holds', 'Choose destination', 'Approve and log'];

  if (step === 5) {
    return (
      <div role="status" style={{ marginTop: 12 }}>
        <Chip tone="ok">Logged</Chip>
        <p style={{ fontSize: 14 }}>Restore of {item} from {target?.system} logged as a restore test ({result}). It now shows in the history below.</p>
        <button className="btn2" onClick={onClose}>Done</button>
      </div>
    );
  }

  return (
    <form onSubmit={(e) => { e.preventDefault(); if (step < 4) setStep(step + 1); else m.mutate(); }}>
      <ol style={{ listStyle: 'none', padding: 0, margin: '12px 0 0', display: 'flex', gap: 8, flexWrap: 'wrap' }} aria-label="Restore steps">
        {steps.map((s, i) => (
          <li key={s} style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, fontWeight: step === i + 1 ? 700 : 500 }} aria-current={step === i + 1 ? 'step' : undefined}>
            <StepDot state={i + 1 < step ? 'done' : i + 1 === step ? 'current' : 'todo'} n={i + 1} />{s}
          </li>
        ))}
      </ol>

      <div style={{ marginTop: 14, display: 'grid', gap: 12 }}>
        {step === 1 && (
          <>
            <label className="field">System
              <select className="input" required value={targetId} onChange={(e) => setTargetId(e.target.value)}>
                <option value="">Choose a system</option>
                {data.targets.filter((t: any) => t.effective_status !== 'missing').map((t: any) => <option key={t.id} value={t.id}>{t.system} ({STATUS[t.effective_status]?.label})</option>)}
              </select>
            </label>
            <label className="field">File, mailbox or site
              <input className="input" required value={item} onChange={(e) => setItem(e.target.value)} placeholder="For example: Board minutes folder, March 2026" maxLength={300} />
            </label>
          </>
        )}
        {step === 2 && (
          held ? (
            <div className="error" style={{ background: 'var(--warn-soft)', color: 'var(--warn-text)' }}>
              <strong>{data.holds.length} active hold{data.holds.length === 1 ? '' : 's'} for this client.</strong> Restores never overwrite held data, so this restore goes to an alternate location.
              <ul style={{ margin: '8px 0 0', paddingLeft: 18 }}>
                {data.holds.map((h: any) => <li key={h.id}>{h.request_ref ? `${h.request_ref}: ` : ''}{h.scope}</li>)}
              </ul>
            </div>
          ) : (
            <p style={{ fontSize: 14, margin: 0 }}><Chip tone="ok">No active holds</Chip> Nothing for this client is under a records request or legal hold. Any destination is allowed.</p>
          )
        )}
        {step === 3 && (
          <fieldset style={{ border: 0, padding: 0, margin: 0, display: 'grid', gap: 8 }}>
            <legend style={{ fontSize: 13, fontWeight: 600, marginBottom: 6 }}>Destination</legend>
            <label className="care-pill" style={{ minHeight: 44, fontSize: 14 }}>
              <input type="radio" name="dest" value="alternate" checked={destination === 'alternate'} onChange={() => setDestination('alternate')} />
              Alternate location (new folder or download)
            </label>
            <label className="care-pill" style={{ minHeight: 44, fontSize: 14, opacity: held ? 0.6 : 1 }}>
              <input type="radio" name="dest" value="original" disabled={held} checked={destination === 'original'} onChange={() => setDestination('original')} />
              Original location (overwrites current copy){held ? ': blocked by active hold' : ''}
            </label>
          </fieldset>
        )}
        {step === 4 && (
          <>
            <div style={{ fontSize: 13, lineHeight: 1.6 }}>
              <div><strong>System:</strong> {target?.system}</div>
              <div><strong>Item:</strong> {item}</div>
              <div><strong>Destination:</strong> {destination === 'original' ? 'Original location' : 'Alternate location'}</div>
            </div>
            <label className="field">Reason
              <input className="input" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} placeholder="Why this restore is being run" />
            </label>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))', gap: 12 }}>
              <label className="field">Result
                <select className="input" value={result} onChange={(e) => setResult(e.target.value as 'pass' | 'fail')}>
                  <option value="pass">Pass: data came back</option>
                  <option value="fail">Fail</option>
                </select>
              </label>
              <label className="field">Minutes taken
                <input className="input" type="number" min={0} max={10000} value={minutes} onChange={(e) => setMinutes(e.target.value)} />
              </label>
            </div>
          </>
        )}
      </div>
      <MutationError error={m.error} />
      <div className="actions" style={{ marginTop: 14 }}>
        <button type="button" className="btn2" onClick={step === 1 ? onClose : () => setStep(step - 1)}>{step === 1 ? 'Cancel' : 'Back'}</button>
        <button type="submit" className="btn" disabled={m.isPending || (step === 1 && (!targetId || !item.trim()))}>
          {step < 4 ? 'Next' : m.isPending ? 'Logging…' : 'Approve and log restore'}
        </button>
      </div>
    </form>
  );
}
