import Anthropic from '@anthropic-ai/sdk';
import { zodOutputFormat } from '@anthropic-ai/sdk/helpers/zod';
import { z } from 'zod';
import { config } from '../config.js';
import type { Db } from '../db.js';
import { AiBlocked, MODELS, rejectBannedWords, rejectModelPrices, validateCitations } from './ai.js';

/**
 * Service desk AI (spec 6 · 10-11, 7.3). Rules decide, AI explains, people approve.
 *  - Security and records routing is decided by code (keyword rules), never by the model.
 *  - Sort (claude-haiku-5-5) only suggests a category.
 *  - Draft (claude-sonnet-5-5) writes a reply and technician steps; guardrails and quality are computed by code.
 * AI_MODE=stub returns deterministic output (dev and CI; no API calls).
 */

export const SORT_PROMPT = 'desk_sort@5';
export const DRAFT_PROMPT = 'desk_draft@12';

const PRICES: Record<string, [number, number]> = {
  'claude-haiku-5-5': [0.1, 0.5],
  'claude-sonnet-5-5': [2, 10],
};

let client: Anthropic | undefined;
async function getClient(): Promise<Anthropic> {
  if (client) return client;
  if (config.anthropicSecretArn) {
    const { SecretsManagerClient, GetSecretValueCommand } = await import('@aws-sdk/client-secrets-manager');
    const out = await new SecretsManagerClient({}).send(new GetSecretValueCommand({ SecretId: config.anthropicSecretArn }));
    client = new Anthropic({ apiKey: out.SecretString });
  } else {
    client = new Anthropic();
  }
  return client;
}

// ───────────── Rules (code decides) ─────────────

/** Urgent security words: create an incident and skip the AI entirely. */
const SECURITY_RULES: { re: RegExp; playbook: 'phishing' | 'account_compromise' | 'ransomware'; title: string }[] = [
  { re: /\b(entered|typed|gave|put|used)\s+(in\s+)?(my|our|the|a)?\s*password\b|\bpassword\s+(was\s+)?entered\b/i, playbook: 'phishing', title: 'Possible phishing: password entered' },
  { re: /\bclicked\s+(on\s+)?(a|an|the|this|that)?\s*(weird|strange|bad|suspicious|fake)?\s*link\b/i, playbook: 'phishing', title: 'Possible phishing: link clicked' },
  { re: /\bphish/i, playbook: 'phishing', title: 'Possible phishing reported' },
  { re: /\bransom(ware)?\b/i, playbook: 'ransomware', title: 'Possible ransomware' },
  { re: /\b(virus|malware)\b/i, playbook: 'ransomware', title: 'Possible malware' },
  { re: /\bhack(ed|ing)?\b/i, playbook: 'account_compromise', title: 'Possible account compromise: reported hacked' },
  { re: /\blocked\s+out\b/i, playbook: 'account_compromise', title: 'Possible account compromise: locked out' },
];

const RECORDS_RE = /\b(public\s+records?|records?\s+request|public\s+disclosure|disclosure\s+request|foia|rcw\s*42\.56|copies\s+of\s+(all\s+)?(the\s+)?(emails?|records|texts))\b/i;

export type Routing =
  | { kind: 'security'; playbook: 'phishing' | 'account_compromise' | 'ransomware'; incident_title: string; matched: string }
  | { kind: 'records' }
  | { kind: 'support' };

export function routeRequest(text: string): Routing {
  for (const r of SECURITY_RULES) {
    const m = text.match(r.re);
    if (m) return { kind: 'security', playbook: r.playbook, incident_title: r.title, matched: m[0] };
  }
  if (RECORDS_RE.test(text)) return { kind: 'records' };
  return { kind: 'support' };
}

/** Desk redaction: secrets, sign-in codes and contact details removed before anything reaches Claude. Returns a note for staff. */
export function redactForDesk(text: string): { text: string; note: string } {
  const counts = { code: 0, secret: 0, email: 0, phone: 0 };
  let t = text.replace(/(password|passwd|pwd|passcode|secret|token|pin)\s*(is|:|=)\s*\S+/gi, (_m, k) => { counts.secret++; return `${k}: [secret removed]`; });
  t = t.replace(/\b\d{6}\b/g, () => { counts.code++; return '[code removed]'; });
  t = t.replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, () => { counts.email++; return '[email]'; });
  t = t.replace(/\b\d{3}[-.\s)]{0,2}\d{3}[-.\s]?\d{4}\b/g, () => { counts.phone++; return '[phone]'; });
  const parts = [
    counts.code && `${counts.code} sign-in code${counts.code > 1 ? 's' : ''}`,
    counts.secret && `${counts.secret} secret${counts.secret > 1 ? 's' : ''}`,
    counts.email && `${counts.email} email address${counts.email > 1 ? 'es' : ''}`,
    counts.phone && `${counts.phone} phone number${counts.phone > 1 ? 's' : ''}`,
  ].filter(Boolean);
  return { text: t, note: parts.length ? `Redacted before AI: ${parts.join(', ')}.` : 'Nothing needed redacting before AI.' };
}

// ───────────── Sort (Haiku) ─────────────

export const CATEGORIES = ['Access', 'Joiner', 'Leaver', 'Device', 'Email', 'Password', 'Advice', 'General'] as const;
export type Category = (typeof CATEGORIES)[number];
const SortSchema = z.object({ category: z.enum(CATEGORIES) });

const CATEGORY_WORDS: [Category, RegExp][] = [
  ['Leaver', /\b(leaving|last day|offboard|resign|retir)/i],
  ['Joiner', /\b(new hire|starts? (on )?(mon|tue|wed|thu|fri|next)|starting|onboard|new (staff|employee|firefighter|operator|clerk))/i],
  ['Password', /\b(forgot|reset).{0,20}password|password.{0,20}(reset|expired)/i],
  ['Access', /\b(access|permission|mailbox|shared (folder|drive|inbox)|can'?t (open|see)|sharepoint|teams? site)/i],
  ['Email', /\b(outlook|email|e-mail|inbox|spam)\b/i],
  ['Device', /\b(printer|laptop|computer|pc|tablet|phone|wifi|wi-fi|monitor|screen|slow|keyboard|scanner)\b/i],
  ['Advice', /\b(which|should we|recommend|buy|best way|advice)\b/i],
];

export async function sortRequest(db: Db, orgId: string, redacted: string): Promise<Category> {
  if (config.aiMode === 'stub') {
    await logRun(db, orgId, 'desk_sort', 'stub', SORT_PROMPT, 0, 0, false);
    return CATEGORY_WORDS.find(([, re]) => re.test(redacted))?.[0] ?? 'General';
  }
  try {
    const c = await getClient();
    const res = await c.messages.parse({
      model: MODELS.sort,
      max_tokens: 200,
      system: 'Sort an IT help request from a small public agency into one category. Reply with the category only.',
      messages: [{ role: 'user', content: redacted }],
      output_config: { format: zodOutputFormat(SortSchema) },
    });
    await logRun(db, orgId, 'desk_sort', res.model, SORT_PROMPT, res.usage.input_tokens, res.usage.output_tokens, false);
    return res.parsed_output?.category ?? 'General';
  } catch (e) {
    await logRun(db, orgId, 'desk_sort', MODELS.sort, SORT_PROMPT, 0, 0, true, String(e));
    return 'General';
  }
}

// ───────────── Draft (Sonnet) ─────────────

const DraftSchema = z.object({
  reply: z.string(),
  steps: z.array(z.object({ text: z.string(), rule_ids: z.array(z.string()) })),
});
type DraftOut = z.infer<typeof DraftSchema>;

export type Guardrail = { label: string; note: string; status: 'pass' | 'warn' | 'fail' };
export type Draft = {
  reply: string;
  steps: { n: number; text: string; rule_ids: string[] }[];
  guardrails: Guardrail[];
  quality: number;            // 1-5, computed from guardrails (not self-rated)
  redaction_note: string;
  prompt_version: string;
  blocked?: string;
};

export type DraftInput = {
  orgId: string;
  redacted: string;
  redactionNote: string;
  category: Category;
  approverTitle: string | null;
  activeHolds: number;
  knownRuleIds: Set<string>;
};

const DRAFT_SYSTEM = `You draft replies for KnackHook technicians answering IT help requests from small public agencies and nonprofits.
Write a short, plain reply to the requester and 2-4 technician steps. Every step must cite rule IDs from the list given; never invent IDs.
Changes to accounts, mail flow or data need the client approver's written OK: when the request touches those, step 1 asks the approver.
Never ask for passwords or codes. Never write prices. Never use the words "guarantee", "never lose data" or "fully compliant".`;

function stubDraft(input: DraftInput): DraftOut {
  const ok = input.approverTitle ? `the ${input.approverTitle.toLowerCase()}` : 'your approver';
  switch (input.category) {
    case 'Access':
      return {
        reply: `Thanks for letting us know. Access changes need a written OK from ${ok}, so we have asked them to confirm. Once confirmed, the access should appear within about an hour.`,
        steps: [
          { text: `Confirm with ${ok} that the requester should have this access.`, rule_ids: ['KH-APR-001'] },
          { text: 'Grant the access in the admin centre; do not share a password.', rule_ids: ['CIS-5.4'] },
          { text: 'Log the change in the access review record.', rule_ids: ['CIS-6.3'] },
        ],
      };
    case 'Joiner':
      return {
        reply: `Thanks. We will set up the new account once ${ok} confirms the start date and role. The new starter will be asked to set up MFA at first sign-in.`,
        steps: [
          { text: `Confirm role, start date and groups with ${ok}.`, rule_ids: ['KH-APR-001'] },
          { text: 'Create the account with the right license; require MFA at first sign-in.', rule_ids: ['CIS-6.3', 'CIS-5.1'] },
          { text: 'Enroll the device and send the IT rules for signature.', rule_ids: ['CIS-1.1'] },
        ],
      };
    case 'Leaver':
      return {
        reply: `Thanks for the notice. We will check for records holds first, then plan the account and device steps with ${ok}.`,
        steps: [
          { text: 'Check open records requests and holds before changing anything.', rule_ids: ['RCW-42.56.520'] },
          { text: `Agree the sign-in block time and mailbox handling with ${ok}.`, rule_ids: ['KH-APR-001'] },
          { text: 'Disable the account and keep mail per the retention schedule.', rule_ids: ['CIS-5.2', 'WA-RET-001'] },
        ],
      };
    case 'Password':
      return {
        reply: 'We can help with that. A technician will call you to confirm who you are before resetting anything. Please do not send passwords or codes by email.',
        steps: [
          { text: 'Call the requester on the number on file to confirm identity.', rule_ids: ['KH-ACCT-001'] },
          { text: 'Reset the password and re-register MFA with the user present.', rule_ids: ['CIS-6.3'] },
        ],
      };
    case 'Device':
      return {
        reply: 'Thanks for the details. A technician will check the device remotely first and contact you if we need to visit.',
        steps: [
          { text: 'Check the device status and last check-in in Intune.', rule_ids: ['CIS-1.1'] },
          { text: 'Apply pending updates or restart the service; record the fix.', rule_ids: ['CIS-7.3'] },
        ],
      };
    case 'Email':
      return {
        reply: 'Thanks for reporting this. A technician will look at your mailbox settings and reply with what we find.',
        steps: [
          { text: 'Check mailbox rules, forwarding and delivery trace.', rule_ids: ['CIS-6.3'] },
          { text: 'Fix the setting and confirm with the requester.', rule_ids: ['CIS-3.3'] },
        ],
      };
    case 'Advice':
      return {
        reply: 'Good question. A technician will reply with a recommendation that fits your current setup and standards.',
        steps: [
          { text: 'Check current devices and licenses on the Operations screen.', rule_ids: ['CIS-1.1'] },
          { text: 'Reply with a recommendation; any purchase needs the approver.', rule_ids: ['KH-APR-001'] },
        ],
      };
    default:
      return {
        reply: 'Thanks for getting in touch. A technician has your request and will reply by email.',
        steps: [{ text: 'Read the request, reproduce the problem and record what you find.', rule_ids: ['CSF-DE.CM-01'] }],
      };
  }
}

const NEEDS_APPROVER: Category[] = ['Access', 'Joiner', 'Leaver'];
const SECRET_RE = /(password|passcode|code)\s*(is|:|=)\s*\S+|\b\d{6}\b/i;
const PROMISE_RE = /\b(within (about )?(an|one|\d+) (hour|minute|day)s?|today|right away|immediately)\b/i;

/** Guardrails and quality are computed by code from the draft (spec 7.3: not self-rated). */
export function checkDraft(d: DraftOut, input: DraftInput): { guardrails: Guardrail[]; quality: number } {
  const g: Guardrail[] = [];
  if (NEEDS_APPROVER.includes(input.category)) {
    const first = d.steps[0];
    const asks = !!first && (first.rule_ids.includes('KH-APR-001') || /approv|confirm with/i.test(first.text));
    g.push({ label: 'Approval rule respected', note: asks ? 'Step 1 asks the approver first' : 'Step 1 does not ask the approver', status: asks ? 'pass' : 'fail' });
  } else {
    g.push({ label: 'Approval rule respected', note: 'No access, mail flow or data change', status: 'pass' });
  }
  const all = `${d.reply} ${d.steps.map((s) => s.text).join(' ')}`;
  g.push({ label: 'No secrets in draft', note: SECRET_RE.test(all) ? 'Draft contains a secret or code' : input.redactionNote.startsWith('Redacted') ? input.redactionNote.replace('Redacted before AI: ', 'Removed before AI: ') : 'None found', status: SECRET_RE.test(all) ? 'fail' : 'pass' });
  const cited = d.steps.filter((s) => s.rule_ids.length && s.rule_ids.every((id) => input.knownRuleIds.has(id))).length;
  g.push({ label: 'Every step cites a rule', note: `${cited} of ${d.steps.length}`, status: cited === d.steps.length && d.steps.length > 0 ? 'pass' : 'fail' });
  g.push({ label: 'Records hold check', note: input.activeHolds ? `${input.activeHolds} active hold${input.activeHolds > 1 ? 's' : ''} at this client: check before deleting anything` : 'No active hold at this client', status: input.activeHolds ? 'warn' : 'pass' });
  const promise = d.reply.match(PROMISE_RE);
  g.push({ label: 'Promise check', note: promise ? `"${promise[0]}": timing phrase, confirm it is realistic` : 'No timing promises', status: promise ? 'warn' : 'pass' });
  const fails = g.filter((x) => x.status === 'fail').length;
  const warns = g.filter((x) => x.status === 'warn').length;
  const quality = Math.max(1, Math.min(5, 5 - fails * 2 - warns * 0.5));
  return { guardrails: g, quality };
}

/** Draft a reply. One retry, then blocked and shown to staff without AI text. */
export async function draftReply(db: Db, input: DraftInput): Promise<Draft> {
  let out: DraftOut | undefined;
  if (config.aiMode === 'stub') {
    out = stubDraft(input);
    await logRun(db, input.orgId, 'desk_draft', 'stub', DRAFT_PROMPT, 0, 0, false);
  } else {
    const c = await getClient();
    let lastErr: unknown;
    for (let attempt = 0; attempt < 2 && !out; attempt++) {
      try {
        const res = await c.messages.parse({
          model: MODELS.explain,
          max_tokens: 4000,
          system: [{ type: 'text', text: DRAFT_SYSTEM, cache_control: { type: 'ephemeral' } }],
          messages: [{ role: 'user', content: JSON.stringify({ request: input.redacted, category: input.category, approver: input.approverTitle, rule_ids: [...input.knownRuleIds] }) }],
          output_config: { format: zodOutputFormat(DraftSchema) },
        });
        if (res.stop_reason === 'refusal' || !res.parsed_output) throw new AiBlocked('No structured output');
        await logRun(db, input.orgId, 'desk_draft', res.model, DRAFT_PROMPT, res.usage.input_tokens, res.usage.output_tokens, false);
        out = res.parsed_output;
      } catch (e) {
        lastErr = e;
      }
    }
    if (!out) {
      await logRun(db, input.orgId, 'desk_draft', MODELS.explain, DRAFT_PROMPT, 0, 0, true, String(lastErr));
      return blocked(input, 'AI call failed after one retry');
    }
  }

  try {
    validateCitations(out.steps.flatMap((s) => s.rule_ids), input.knownRuleIds);
    rejectModelPrices(`${out.reply} ${out.steps.map((s) => s.text).join(' ')}`);
    rejectBannedWords(`${out.reply} ${out.steps.map((s) => s.text).join(' ')}`);
  } catch (e) {
    const reason = e instanceof AiBlocked ? e.reason : 'Validation failed';
    await logRun(db, input.orgId, 'desk_draft', 'validator', DRAFT_PROMPT, 0, 0, true, reason);
    return blocked(input, reason);
  }
  const { guardrails, quality } = checkDraft(out, input);
  return {
    reply: out.reply,
    steps: out.steps.map((s, i) => ({ n: i + 1, text: s.text, rule_ids: s.rule_ids })),
    guardrails,
    quality,
    redaction_note: input.redactionNote,
    prompt_version: DRAFT_PROMPT,
  };
}

function blocked(input: DraftInput, reason: string): Draft {
  return { reply: '', steps: [], guardrails: [{ label: 'Draft blocked', note: reason, status: 'fail' }], quality: 0, redaction_note: input.redactionNote, prompt_version: DRAFT_PROMPT, blocked: reason };
}

async function logRun(db: Db, orgId: string | null, task: string, model: string, promptVersion: string, inTok: number, outTok: number, isBlocked: boolean, reason?: string) {
  const p = PRICES[model] ?? [0, 0];
  const cost = (inTok * p[0] + outTok * p[1]) / 1_000_000;
  await db.query(
    `insert into ai_runs (organization_id, task, model, prompt_version, input_tokens, output_tokens, cost_usd, blocked, block_reason) values ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
    [orgId, task, model, promptVersion, inTok, outTok, cost, isBlocked, reason ?? null],
  );
}
