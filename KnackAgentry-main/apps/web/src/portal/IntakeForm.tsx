import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { get, post, patch, ApiProblem } from '../lib/api';
import { ErrorState } from '../components/ui';
import { PortalFrame, PortalGate } from './PortalGate';

/**
 * Screen 3 · Client intake form on the secure link (spec 6 · 3).
 * Welcome → 15 sections (answers save as they go, with a version check) → review → submitted.
 * Two windows editing at once: the server rejects a stale version (409); we load the latest answers,
 * keep this window's unsaved choices on top, and save again, so no answer is lost.
 */

type Q = { id: string; text: string; kind: 'single' | 'multi'; options: string[]; why: string | null; is_consent: boolean };
type Section = { n: number; title: string; intro: string; questions: Q[] };
type FormData = {
  org_name: string; domain: string | null; contact_name: string | null; version: number; current_section: number; total: number;
  sections: Section[]; answers: Record<string, string[]>; submitted: boolean; submission: { reference: string; submitted_at: string } | null;
};
type Step = 'welcome' | number | 'review' | 'done';
type Answers = Record<string, string[]>;

const NOT_SURE = 'Not sure';
const CONSENT_YES = 'Yes, I agree';

const AFTER = [
  { t: 'You answer the questions', d: 'This form. About 30 minutes.' },
  { t: 'We run passive public checks', d: 'Only on domains you agree to; nothing is changed.' },
  { t: 'A KnackHook reviewer checks every finding', d: 'Within 5 business days. A person signs everything we send.' },
  { t: 'You get three options to choose from', d: 'With costs. Nothing changes until you approve in writing.' },
];

export default function IntakeForm() {
  return <PortalGate kind="intake">{({ token, orgName }) => <Intake token={token} orgName={orgName} />}</PortalGate>;
}

function Intake({ token, orgName }: { token: string; orgName: string }) {
  const q = useQuery({
    queryKey: ['intake-form', token],
    queryFn: () => get<FormData>(`/v1/portal/intake/${token}/form`),
    staleTime: Infinity,
    refetchOnWindowFocus: false,
    retry: false,
  });
  if (q.isLoading) return <PortalFrame><p aria-busy="true" aria-live="polite">Loading your questions…</p></PortalFrame>;
  if (q.error) return <PortalFrame><ErrorState error={q.error} /></PortalFrame>;
  return <Form token={token} orgName={q.data!.org_name ?? orgName} data={q.data!} />;
}

function useWide(min = 860) {
  const get = () => (typeof window === 'undefined' ? true : window.matchMedia(`(min-width: ${min}px)`).matches);
  const [wide, setWide] = useState(get);
  useEffect(() => {
    const m = window.matchMedia(`(min-width: ${min}px)`);
    const on = () => setWide(m.matches);
    m.addEventListener('change', on);
    return () => m.removeEventListener('change', on);
  }, [min]);
  return wide;
}

function Form({ token, orgName, data }: { token: string; orgName: string; data: FormData }) {
  const qc = useQueryClient();
  const base = `/v1/portal/intake/${token}`;
  const sections = data.sections;
  const allQs = sections.flatMap((s) => s.questions);
  const total = allQs.length;

  const [answers, setAnswers] = useState<Answers>(data.answers);
  const [step, setStep] = useState<Step>(data.submitted ? 'done' : 'welcome');
  const [save, setSave] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle');
  const [savedAt, setSavedAt] = useState<Date | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [submitErr, setSubmitErr] = useState<string | null>(null);
  const [submission, setSubmission] = useState(data.submission);

  const version = useRef(data.version);
  const dirty = useRef<Answers>({});
  const saving = useRef(false);
  const again = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const stepRef = useRef<Step>(step);
  stepRef.current = step;
  const heading = useRef<HTMLHeadingElement>(null);
  const wide = useWide();

  const answered = allQs.filter((x) => (answers[x.id] ?? []).length > 0).length;
  const pct = Math.round((answered / Math.max(1, total)) * 100);

  const flush = useCallback(async (retries = 0): Promise<void> => {
    if (saving.current) { again.current = true; return; }
    const batch = dirty.current;
    if (!Object.keys(batch).length) return;
    dirty.current = {};
    saving.current = true;
    setSave('saving');
    const s = stepRef.current;
    try {
      const r = await patch<any>(`${base}/answers`, { version: version.current, answers: batch, current_section: typeof s === 'number' ? s + 1 : undefined });
      version.current = r.version;
      setSave('saved');
      setSavedAt(new Date());
    } catch (e) {
      dirty.current = { ...batch, ...dirty.current };
      if (e instanceof ApiProblem && e.code === 'stale_version' && retries < 3) {
        // Another window saved first: load the latest answers, keep this window's unsaved choices, save again
        const latest = await get<FormData>(`${base}/form`);
        version.current = latest.version;
        setAnswers({ ...latest.answers, ...dirty.current });
        setNotice('Answers saved in another window were loaded. Your latest choices here are kept.');
        saving.current = false;
        return flush(retries + 1);
      }
      if (e instanceof ApiProblem && e.code === 'intake_submitted') {
        dirty.current = {};
        await qc.invalidateQueries({ queryKey: ['intake-form', token] });
        setStep('done');
      } else {
        setSave('error');
      }
    } finally {
      saving.current = false;
    }
    if (again.current) { again.current = false; await flush(); }
  }, [base, qc, token]);

  const flushNow = useCallback(async () => {
    clearTimeout(timer.current);
    for (let i = 0; i < 50 && saving.current; i++) await new Promise((r) => setTimeout(r, 100));
    await flush();
  }, [flush]);

  // Warn before leaving with unsaved answers
  useEffect(() => {
    const h = (e: BeforeUnloadEvent) => { if (Object.keys(dirty.current).length || saving.current) { e.preventDefault(); e.returnValue = ''; } };
    window.addEventListener('beforeunload', h);
    return () => window.removeEventListener('beforeunload', h);
  }, []);

  // Move focus to the new heading when the step changes (keyboard and screen reader users)
  useEffect(() => { heading.current?.focus(); }, [step]);

  const choose = (qq: Q, t: string) => {
    if (step === 'done') return;
    const cur = answers[qq.id] ?? [];
    let next: string[];
    if (t === NOT_SURE) next = cur.length === 1 && cur[0] === NOT_SURE ? [] : [NOT_SURE];
    else if (qq.kind === 'multi') {
      const b = cur.filter((x) => x !== NOT_SURE);
      next = b.includes(t) ? b.filter((x) => x !== t) : [...b, t];
    } else next = [t];
    setAnswers((a) => ({ ...a, [qq.id]: next }));
    dirty.current = { ...dirty.current, [qq.id]: next };
    setSave('idle');
    clearTimeout(timer.current);
    timer.current = setTimeout(() => { void flush(); }, 700);
  };

  const go = async (s: Step) => {
    setNotice(null);
    await flushNow();
    setStep(s);
    window.scrollTo({ top: 0 });
  };

  const consentQ = allQs.find((x) => x.is_consent);
  const consentOk = !consentQ || (answers[consentQ.id] ?? []).includes(CONSENT_YES);
  const missing = total - answered;
  const ready = missing === 0 && confirmed && consentOk;

  const submit = async () => {
    if (!ready) return;
    setSubmitErr(null); setSubmitting(true);
    try {
      await flushNow();
      const r = await post<any>(`${base}/submit`, { confirm: true });
      setSubmission({ reference: r.reference, submitted_at: r.submitted_at });
      setStep('done');
    } catch (e) {
      setSubmitErr(e instanceof ApiProblem ? e.message : 'We could not submit right now. Your answers are saved; please try again.');
    }
    setSubmitting(false);
  };

  const saveText = step === 'done' ? 'submitted · read-only'
    : save === 'saving' ? 'saving…'
    : save === 'error' ? 'not saved yet'
    : savedAt ? `saved ${savedAt.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}`
    : answered ? 'answers saved' : 'not started';

  return (
    <PortalFrame>
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap', alignItems: 'center', marginBottom: 18, fontSize: 13 }}>
        <span style={{ fontWeight: 600 }}>IT Health Check for {orgName}</span>
        <span className="muted" role="status">
          {data.contact_name ? `Secure link for ${data.contact_name} · ` : ''}saves as you go ·{' '}
          <span aria-hidden style={{ color: save === 'error' ? 'var(--danger)' : 'var(--ok)' }}>●</span> {saveText}
          {save === 'error' && <button type="button" className="btn2" style={{ height: 32, marginLeft: 8 }} onClick={() => void flush()}>Try again</button>}
        </span>
      </div>
      {notice && <div role="alert" style={{ background: 'var(--accent-soft)', color: 'var(--accent-text)', borderRadius: 12, padding: '10px 14px', fontSize: 14, marginBottom: 14 }}>{notice}</div>}

      {step === 'welcome' && (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 340px), 1fr))', gap: 28, alignItems: 'start', maxWidth: 1040, margin: '0 auto', paddingTop: 16 }}>
          <section>
            <div className="muted" style={{ fontSize: 14, fontWeight: 600 }}>Step 1 of 4 in your Health Check</div>
            <h1 ref={heading} tabIndex={-1} style={{ fontFamily: 'var(--font-display)', fontSize: 'clamp(28px, 6vw, 40px)', lineHeight: 1.15, margin: '10px 0 14px', letterSpacing: '-0.6px' }}>
              Tell us how IT works at {orgName} today
            </h1>
            <p style={{ fontSize: 17, lineHeight: 1.6, color: 'var(--neutral-text)', margin: 0 }}>
              {sections.length} short sections, about 30 minutes. There are no wrong answers: pick <b>Not sure</b> whenever you don’t know.
              Your answers save automatically, so you can stop and come back with this same link.
            </p>
            {answered > 0 && <p className="muted" style={{ fontSize: 14 }}>{answered} of {total} questions answered so far.</p>}
            <div style={{ display: 'flex', gap: 12, marginTop: 26, flexWrap: 'wrap' }}>
              <button type="button" className="btn" style={{ height: 52, padding: '0 26px', fontSize: 16 }}
                onClick={() => go(answered ? Math.max(0, Math.min(sections.length - 1, firstOpen(sections, answers) ?? data.current_section - 1)) : 0)}>
                {answered ? 'Continue where you left off' : 'Start the questions'}
              </button>
              {answered > 0 && <button type="button" className="btn2" style={{ height: 52 }} onClick={() => go('review')}>Review answers</button>}
            </div>
          </section>
          <section className="card" style={{ padding: 22 }}>
            <h2 className="h2" style={{ fontSize: 17 }}>What happens after you submit</h2>
            <AfterList doneFirst={false} />
          </section>
        </div>
      )}

      {typeof step === 'number' && (() => {
        const S = sections[step];
        const rail = (
          <nav aria-label="Sections" className="card" style={{ padding: 8 }}>
            <ol style={{ listStyle: 'none', margin: 0, padding: 0 }}>
              {sections.map((s, i) => {
                const done = s.questions.every((x) => (answers[x.id] ?? []).length);
                const cur = i === step;
                return (
                  <li key={s.n}>
                    <button type="button" onClick={() => go(i)} aria-current={cur ? 'step' : undefined}
                      style={{ width: '100%', display: 'flex', alignItems: 'center', gap: 8, padding: 8, minHeight: 44, borderRadius: 10, background: cur ? 'var(--accent-soft)' : 'transparent', border: 0, cursor: 'pointer', fontFamily: 'inherit', textAlign: 'left' }}>
                      <span aria-hidden style={{ width: 22, height: 22, flex: 'none', borderRadius: 999, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', fontSize: 11, fontWeight: 700, background: cur ? 'var(--accent)' : done ? 'var(--ok)' : 'var(--neutral-soft)', color: cur || done ? '#FFFFFF' : 'var(--muted)' }}>
                        {done && !cur ? '✓' : i + 1}
                      </span>
                      <span style={{ fontSize: 13, fontWeight: cur ? 700 : 500, color: 'var(--ink)' }}>{s.title}<span className="sr-only">{done ? ', complete' : ''}</span></span>
                    </button>
                  </li>
                );
              })}
            </ol>
            <button type="button" onClick={() => go('review')} style={{ width: '100%', marginTop: 6, minHeight: 44, padding: 10, borderRadius: 10, border: '1px dashed var(--empty-border)', background: 'var(--surface)', fontFamily: 'inherit', fontSize: 13, fontWeight: 600, cursor: 'pointer' }}>
              Review and submit
            </button>
          </nav>
        );
        return (
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 24, alignItems: 'flex-start' }}>
            <div style={{ flex: '1 1 240px', maxWidth: wide ? 260 : 'none', width: wide ? undefined : '100%' }}>
              {wide ? rail : (
                <details className="card" style={{ padding: '4px 8px' }}>
                  <summary style={{ minHeight: 44, display: 'flex', alignItems: 'center', fontSize: 14, fontWeight: 600, cursor: 'pointer' }}>All sections · jump to any</summary>
                  {rail}
                </details>
              )}
            </div>
            <section style={{ flex: '999 1 320px', minWidth: 0 }} aria-labelledby="sec-title">
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 13, color: 'var(--muted)', gap: 8, flexWrap: 'wrap' }}>
                <span>Section {step + 1} of {sections.length}</span>
                <span role="status" aria-live="polite">{answered} of {total} questions answered</span>
              </div>
              <div role="progressbar" aria-label="Questions answered" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100}
                style={{ height: 8, background: 'var(--line)', borderRadius: 999, marginTop: 8, overflow: 'hidden' }}>
                <span style={{ display: 'block', height: '100%', width: `${pct}%`, background: 'var(--accent)' }} />
              </div>
              <h1 id="sec-title" ref={heading} tabIndex={-1} style={{ fontFamily: 'var(--font-display)', fontSize: 30, margin: '20px 0 4px' }}>{S.title}</h1>
              <p className="muted" style={{ margin: '0 0 16px', fontSize: 15 }}>{S.intro}</p>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
                {S.questions.map((qq) => <Question key={qq.id} q={qq} value={answers[qq.id] ?? []} onPick={(t) => choose(qq, t)} domain={data.domain} />)}
              </div>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: 20, gap: 12, flexWrap: 'wrap' }}>
                <button type="button" className="btn2" style={{ height: 48 }} onClick={() => go(step === 0 ? 'welcome' : step - 1)}>← Back</button>
                <span className="muted" style={{ fontSize: 13 }}>Need a break? Close this page. Your link keeps your answers.</span>
                <button type="button" className="btn" style={{ height: 48, padding: '0 24px' }} onClick={() => go(step === sections.length - 1 ? 'review' : step + 1)}>
                  {step === sections.length - 1 ? 'Review answers →' : 'Save and continue →'}
                </button>
              </div>
            </section>
          </div>
        );
      })()}

      {step === 'review' && (
        <div style={{ maxWidth: 960, margin: '0 auto' }}>
          <div className="muted" style={{ fontSize: 14, fontWeight: 600 }}>Last step</div>
          <h1 ref={heading} tabIndex={-1} style={{ fontFamily: 'var(--font-display)', fontSize: 34, margin: '6px 0' }}>Review and submit</h1>
          <p className="muted" style={{ margin: '0 0 18px', fontSize: 15 }}>Check each section. You can still change any answer before you submit.</p>
          <ReviewList sections={sections} answers={answers} onEdit={(i) => go(i)} />
          <label style={{ display: 'flex', gap: 12, alignItems: 'flex-start', marginTop: 18, fontSize: 14, lineHeight: 1.5, cursor: 'pointer' }}>
            <input type="checkbox" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} style={{ width: 22, height: 22, flex: 'none', accentColor: 'var(--ok)', marginTop: 1 }} />
            <span>I answered for {orgName} to the best of my knowledge. KnackHook may run the passive public checks I agreed to in section 4.</span>
          </label>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: 18, gap: 12, flexWrap: 'wrap' }}>
            <button type="button" className="btn2" style={{ height: 48 }} onClick={() => go(sections.length - 1)}>← Back to questions</button>
            <span role="status" style={{ fontSize: 13, fontWeight: 600, color: ready ? 'var(--ok-text)' : 'var(--warn-text)' }}>
              {missing ? `${missing} question${missing > 1 ? 's' : ''} still need an answer (Not sure is fine)`
                : !consentOk ? 'Section 4: agree to the passive public checks to submit, or call us with questions'
                : !confirmed ? 'Tick the confirmation to submit' : 'Ready to submit'}
            </span>
            <button type="button" className="btn btn-ok" style={{ height: 48, padding: '0 26px', fontSize: 15 }} disabled={!ready || submitting} onClick={submit}>
              {submitting ? 'Submitting…' : 'Submit intake'}
            </button>
          </div>
          {submitErr && <div className="error" role="alert" style={{ marginTop: 12 }}>{submitErr}</div>}
        </div>
      )}

      {step === 'done' && <Done heading={heading} submission={submission} sections={sections} answers={answers} />}
    </PortalFrame>
  );
}

function firstOpen(sections: Section[], answers: Answers): number | null {
  const i = sections.findIndex((s) => s.questions.some((x) => !(answers[x.id] ?? []).length));
  return i < 0 ? null : i;
}

function Question({ q, value, onPick, domain }: { q: Q; value: string[]; onPick: (t: string) => void; domain: string | null }) {
  const multi = q.kind === 'multi';
  return (
    <fieldset className="card" style={{ padding: '18px 20px', margin: 0, minWidth: 0 }}>
      <legend style={{ fontSize: 16, fontWeight: 600, float: 'left', width: '100%', padding: 0 }}>
        {q.text}{multi && <span className="muted" style={{ fontWeight: 400, fontSize: 13 }}>  (choose all that apply)</span>}
        {q.is_consent && domain && <span className="muted" style={{ display: 'block', fontWeight: 400, fontSize: 13, marginTop: 4 }}>Domain: <span className="mono">{domain}</span></span>}
      </legend>
      <div style={{ clear: 'both', display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 220px), 1fr))', gap: 8, paddingTop: 12 }}>
        {q.options.map((t) => {
          const on = value.includes(t);
          return (
            <button key={t} type="button" aria-pressed={on} onClick={() => onPick(t)}
              style={{
                minHeight: 48, padding: '10px 14px', borderRadius: 12, fontSize: 14, display: 'flex', alignItems: 'center', gap: 10, textAlign: 'left', cursor: 'pointer', fontFamily: 'inherit',
                background: on ? 'var(--accent-soft)' : 'var(--surface)', border: on ? '2px solid var(--accent)' : '1px solid var(--empty-border)', color: 'var(--ink)', fontWeight: on ? 600 : 400,
              }}>
              <span aria-hidden style={{ width: 18, height: 18, flex: 'none', boxSizing: 'border-box', borderRadius: multi ? 5 : 999, border: on ? '6px solid var(--accent)' : '2px solid #94A3B8' }} />
              {t}
            </button>
          );
        })}
      </div>
      {q.why && <div className="muted" style={{ fontSize: 13, marginTop: 10 }}>Why we ask: {q.why}</div>}
    </fieldset>
  );
}

function ReviewList({ sections, answers, onEdit }: { sections: Section[]; answers: Answers; onEdit?: (i: number) => void }) {
  return (
    <section className="card" style={{ overflow: 'hidden' }} aria-label="Sections">
      <ul style={{ listStyle: 'none', margin: 0, padding: 0 }}>
        {sections.map((s, i) => {
          const n = s.questions.filter((x) => (answers[x.id] ?? []).length).length;
          const full = n === s.questions.length;
          const sum = s.questions.map((x) => (answers[x.id] ?? []).join(', ')).filter(Boolean).slice(0, 2).join(' · ');
          return (
            <li key={s.n} style={{ display: 'flex', gap: 12, padding: '12px 20px', borderTop: i ? '1px solid var(--line2)' : 0, alignItems: 'center', flexWrap: 'wrap' }}>
              <span aria-hidden style={{ width: 26, height: 26, flex: 'none', borderRadius: 999, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', fontSize: 12, fontWeight: 700, background: full ? 'var(--ok)' : 'var(--warn)', color: '#FFFFFF' }}>{full ? '✓' : '!'}</span>
              <div style={{ flex: '1 1 200px', minWidth: 0 }}>
                <div style={{ fontSize: 14, fontWeight: 600 }}>{i + 1}. {s.title}</div>
                <div className="muted" style={{ fontSize: 12 }}>{sum || 'No answers yet'}</div>
              </div>
              <span style={{ fontSize: 13, fontWeight: 600, color: full ? 'var(--ok-text)' : 'var(--warn-text)' }}>{n} of {s.questions.length} answered</span>
              {onEdit && (
                <button type="button" onClick={() => onEdit(i)} style={{ background: 'none', border: 0, color: 'var(--accent)', fontWeight: 600, fontFamily: 'inherit', cursor: 'pointer', fontSize: 13, minHeight: 44, padding: '0 8px' }}>
                  Edit<span className="sr-only"> {s.title}</span>
                </button>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function AfterList({ doneFirst }: { doneFirst: boolean }) {
  return (
    <ol style={{ listStyle: 'none', margin: 0, padding: 0 }}>
      {AFTER.map((a, i) => {
        const done = doneFirst && i === 0;
        const cur = doneFirst ? i === 1 : i === 0;
        return (
          <li key={a.t} style={{ display: 'flex', gap: 12, marginTop: 14 }}>
            <span aria-hidden style={{ width: 28, height: 28, flex: 'none', borderRadius: 999, background: done ? 'var(--ok)' : cur ? 'var(--accent)' : 'var(--neutral-soft)', color: done || cur ? '#FFFFFF' : 'var(--neutral-text)', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', fontSize: 13, fontWeight: 700 }}>
              {done ? '✓' : i + 1}
            </span>
            <div>
              <div style={{ fontSize: 14, fontWeight: 600 }}>{a.t}{done && <span className="sr-only"> (done)</span>}</div>
              <div className="muted" style={{ fontSize: 13, lineHeight: 1.45, marginTop: 2 }}>{a.d}</div>
            </div>
          </li>
        );
      })}
    </ol>
  );
}

function Done({ heading, submission, sections, answers }: { heading: React.RefObject<HTMLHeadingElement | null>; submission: FormData['submission']; sections: Section[]; answers: Answers }): ReactNode {
  const [show, setShow] = useState(false);
  return (
    <div style={{ maxWidth: 760, margin: '0 auto', paddingTop: 24, textAlign: 'center' }}>
      <div aria-hidden style={{ width: 64, height: 64, borderRadius: 999, background: 'var(--ok)', color: '#fff', fontSize: 32, display: 'inline-flex', alignItems: 'center', justifyContent: 'center' }}>✓</div>
      <h1 ref={heading} tabIndex={-1} style={{ fontFamily: 'var(--font-display)', fontSize: 34, margin: '18px 0 8px' }}>Thank you. Your intake is submitted.</h1>
      <p style={{ fontSize: 16, color: 'var(--neutral-text)', lineHeight: 1.6, margin: 0 }}>
        {submission?.reference ? <>Reference <b className="mono">{submission.reference}</b>. </> : null}
        A copy of your answers is on its way to your email. Your link now opens a read-only copy.
      </p>
      <div className="card" style={{ padding: 22, marginTop: 24, textAlign: 'left' }}>
        <h2 className="h2" style={{ fontSize: 17 }}>What happens next</h2>
        <AfterList doneFirst />
      </div>
      <div style={{ marginTop: 20, textAlign: 'left' }}>
        <button type="button" className="btn2" aria-expanded={show} onClick={() => setShow(!show)}>{show ? 'Hide your answers' : 'View your answers (read-only)'}</button>
        {show && (
          <div style={{ marginTop: 12, display: 'grid', gap: 12 }}>
            {sections.map((s) => (
              <section key={s.n} className="card pad" aria-label={s.title}>
                <h2 className="h2" style={{ fontSize: 16 }}>{s.n}. {s.title}</h2>
                <dl style={{ margin: '8px 0 0', display: 'grid', gap: 8 }}>
                  {s.questions.map((x) => (
                    <div key={x.id}>
                      <dt style={{ fontSize: 13, fontWeight: 600 }}>{x.text}</dt>
                      <dd style={{ margin: 0, fontSize: 13 }} className="muted">{(answers[x.id] ?? []).join(', ') || 'No answer'}</dd>
                    </div>
                  ))}
                </dl>
              </section>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
