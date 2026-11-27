import Anthropic from '@anthropic-ai/sdk';
import { zodOutputFormat } from '@anthropic-ai/sdk/helpers/zod';
import { z } from 'zod';
import { BANNED_CLIENT_WORDS } from '@kh/shared';
import { config } from '../config.js';
import type { Db } from '../db.js';

/**
 * AI service (spec 7.3). Rules decide, AI explains, people approve.
 * Claude never sets status, severity, price or dates: those come from code.
 */
export const MODELS = {
  sort: 'claude-haiku-5-5',        // request sort, records review tags
  explain: 'claude-sonnet-5-5',    // gap explanations, document reading, desk drafts
  narrative: 'claude-opus-5-5',    // proposal narratives, package fit
} as const;

const PRICES: Record<string, [number, number]> = {
  'claude-haiku-5-5': [0.1, 0.5],
  'claude-sonnet-5-5': [2, 10],
  'claude-opus-5-5': [4, 20],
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

export class AiBlocked extends Error {
  constructor(public reason: string) { super(reason); }
}

/** Reject unknown evidence/requirement/SKU IDs (spec 7.3: validator rejects unknown IDs). */
export function validateCitations(cited: string[], known: Set<string>) {
  const unknown = cited.filter((id) => !known.has(id));
  if (unknown.length) throw new AiBlocked(`Unknown IDs cited: ${unknown.join(', ')}`);
  if (cited.length === 0) throw new AiBlocked('No evidence cited');
}

/** Prices are filled by code from price_table; any model-written money figure is rejected. */
export function rejectModelPrices(text: string) {
  if (/\$\s?\d|\d+(\.\d+)?\s?(USD|dollars)/i.test(text)) throw new AiBlocked('Model-written price in text');
}

export function rejectBannedWords(text: string) {
  const hit = BANNED_CLIENT_WORDS.find((w) => text.toLowerCase().includes(w));
  if (hit) throw new AiBlocked(`Banned phrase: "${hit}"`);
}

/** Confidence is computed from evidence sources, not self-rated (spec 7.3). */
export function computeConfidence(kinds: ('scan' | 'document' | 'said')[]): number {
  if (!kinds.length) return 0.3;
  const w = { scan: 1, document: 0.85, said: 0.55 } as const;
  const best = Math.max(...kinds.map((k) => w[k]));
  const bonus = Math.min(0.1, (kinds.length - 1) * 0.04);
  return Math.round(Math.min(0.98, best * 0.9 + bonus) * 100) / 100;
}

/** Remove secrets and unneeded personal data before anything reaches Claude (spec 12). */
export function redact<T>(input: T): T {
  const scrub = (s: string) =>
    s
      .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '[email]')
      .replace(/\(?\b\d{3}\)?[-.\s]?\d{3}[-.\s]?\d{4}\b/g, '[phone]')
      .replace(/(password|passwd|pwd|secret|token)\s*[:=]\s*\S+/gi, '$1: [redacted]');
  const walk = (v: unknown): unknown => {
    if (typeof v === 'string') return scrub(v);
    if (Array.isArray(v)) return v.map(walk);
    if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x)]));
    return v;
  };
  return walk(input) as T;
}

export const GAP_PROMPT_VERSION = 'gap_explain@7';

export const GapExplanationSchema = z.object({
  items: z.array(
    z.object({
      gap_code: z.string(),
      explanation: z.string(),
      fix: z.string(),
      effort: z.string(),
      owner: z.string(),
      cited_ids: z.array(z.string()),
    }),
  ),
});
export type GapExplanation = z.infer<typeof GapExplanationSchema>;

const RULES_AND_LIBRARY = `You explain IT security gaps to small public agencies and nonprofits with no IT staff.
Write plainly, for an office manager. The rules engine has already decided status, severity, scope and price: do not change or restate them as numbers.
Every claim must cite the IDs given in the input (evidence ev_*, requirement IDs). Never invent IDs. Never write prices or dollar amounts.
Do not give legal advice. Never use the words "guarantee", "never lose data" or "fully compliant".`;

type GapInput = {
  orgId: string;
  gaps: { code: string; title: string; requirement_ids: string[]; evidence: { code: string; kind: 'scan' | 'document' | 'said'; label: string }[]; task?: { title: string; owner_role: string; effort_hours: number } }[];
};

/**
 * Explain gaps. One retry, then the item is blocked and shown to staff.
 * AI_MODE=stub returns deterministic text from the inputs (dev and CI; no API calls).
 */
export async function explainGaps(db: Db, input: GapInput, promptVersion = GAP_PROMPT_VERSION): Promise<(GapExplanation['items'][number] & { blocked?: string })[]> {
  const known = new Set(input.gaps.flatMap((g) => [...g.requirement_ids, ...g.evidence.map((e) => e.code)]));

  let items: GapExplanation['items'];
  if (config.aiMode === 'stub') {
    items = input.gaps.map((g) => ({
      gap_code: g.code,
      explanation: `${g.title}. This affects ${g.requirement_ids.length} requirement${g.requirement_ids.length === 1 ? '' : 's'} across the standards in scope, based on ${g.evidence.map((e) => e.label.toLowerCase()).join(' and ') || 'the intake answers'}.`,
      fix: g.task ? `${g.task.title}.` : 'Agree the fix with the technician.',
      effort: g.task ? `${g.task.effort_hours} hours` : 'To confirm',
      owner: g.task?.owner_role ?? 'technician',
      cited_ids: [...g.requirement_ids.slice(0, 2), ...g.evidence.map((e) => e.code)],
    }));
    await logRun(db, input.orgId, 'gap_explain', 'stub', promptVersion, 0, 0, false);
  } else {
    const c = await getClient();
    let lastErr: unknown;
    items = [];
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const res = await c.messages.parse({
          model: MODELS.explain,
          max_tokens: 16000,
          system: [{ type: 'text', text: RULES_AND_LIBRARY, cache_control: { type: 'ephemeral' } }],
          messages: [{ role: 'user', content: JSON.stringify(redact(input.gaps)) }],
          output_config: { format: zodOutputFormat(GapExplanationSchema) },
        });
        if (res.stop_reason === 'refusal' || !res.parsed_output) throw new AiBlocked('No structured output');
        await logRun(db, input.orgId, 'gap_explain', res.model, promptVersion, res.usage.input_tokens, res.usage.output_tokens, false);
        items = res.parsed_output.items;
        lastErr = undefined;
        break;
      } catch (e) {
        lastErr = e;
      }
    }
    if (lastErr) {
      await logRun(db, input.orgId, 'gap_explain', MODELS.explain, promptVersion, 0, 0, true, String(lastErr));
      return input.gaps.map((g) => ({ gap_code: g.code, explanation: '', fix: '', effort: '', owner: '', cited_ids: [], blocked: 'AI call failed after one retry' }));
    }
  }

  // Validate each item; invalid ones are blocked, never shown as AI content
  return items.map((it) => {
    try {
      validateCitations(it.cited_ids, known);
      rejectModelPrices(`${it.explanation} ${it.fix}`);
      rejectBannedWords(`${it.explanation} ${it.fix}`);
      return it;
    } catch (e) {
      return { ...it, blocked: e instanceof AiBlocked ? e.reason : 'Validation failed' };
    }
  });
}

async function logRun(db: Db, orgId: string | null, task: string, model: string, promptVersion: string, inTok: number, outTok: number, blocked: boolean, reason?: string) {
  const p = PRICES[model] ?? [0, 0];
  const cost = (inTok * p[0] + outTok * p[1]) / 1_000_000;
  await db.query(
    `insert into ai_runs (organization_id, task, model, prompt_version, input_tokens, output_tokens, cost_usd, blocked, block_reason) values ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
    [orgId, task, model, promptVersion, inTok, outTok, cost, blocked, reason ?? null],
  );
}
