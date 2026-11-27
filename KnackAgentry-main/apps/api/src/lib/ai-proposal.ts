import Anthropic from '@anthropic-ai/sdk';
import { zodOutputFormat } from '@anthropic-ai/sdk/helpers/zod';
import { z } from 'zod';
import { config } from '../config.js';
import type { Db } from '../db.js';
import { AiBlocked, MODELS, redact, rejectBannedWords, rejectModelPrices, validateCitations } from './ai.js';

/**
 * Proposal narrative (spec 7.3: claude-opus-5-5, option summaries and package rationale referencing gap and SKU codes).
 * Code decides options, gaps closed, coverage and prices; Claude only writes the words.
 * AI_MODE=stub returns deterministic text built from the engine output.
 */
export const NARRATIVE_PROMPT_VERSION = 'proposal-narrative@1';

export type Narrative = {
  intro: string;
  options: Record<string, string>;
  cited: Record<string, string[]>;
  source: 'stub' | 'claude' | 'edited';
  model?: string;
  prompt_version: string;
  blocked?: string;
};

type NarrativeInput = {
  orgId: string;
  orgType: string;
  staff: number;
  gaps: { code: string; title: string; area: string; severity: string }[];
  options: { key: string; title: string; gap_codes: string[]; skus: string[]; timeline: string }[];
};

const NarrativeSchema = z.object({
  intro: z.string(),
  options: z.array(z.object({ key: z.enum(['A', 'B', 'C']), summary: z.string(), cited_ids: z.array(z.string()) })),
});

const SYSTEM = `You write short proposal summaries for small public agencies and nonprofits with no IT staff, for an office manager or board.
The package engine has already chosen the options, which gaps each closes, the coverage and every price: do not change or restate them as numbers.
For each option write two or three plain sentences on what it fixes and why it matters. Cite the gap codes (G-..) and SKU codes you rely on in cited_ids. Never invent codes.
Never write prices, dollar amounts or percentages. Do not give legal advice. Never use the words "guarantee", "never lose data" or "fully compliant".`;

export function stubNarrative(input: NarrativeInput): Narrative {
  const titles = new Map(input.gaps.map((g) => [g.code, g.title]));
  const areas = new Set(input.gaps.map((g) => g.area));
  const options: Record<string, string> = {};
  const cited: Record<string, string[]> = {};
  for (const o of input.options) {
    const first = o.gap_codes.slice(0, 3).map((c) => `${c} (${titles.get(c) ?? ''})`).join(', ');
    const more = o.gap_codes.length > 3 ? ` and ${o.gap_codes.length - 3} more` : '';
    options[o.key] = `${o.title} closes ${o.gap_codes.length} of ${input.gaps.length} gaps, starting with ${first}${more}. Work runs over ${o.timeline}.`;
    cited[o.key] = [...o.gap_codes];
  }
  return {
    intro: `We found ${input.gaps.length} gaps across ${areas.size} areas. Each option below lists the gaps it closes; nothing starts until you approve.`,
    options,
    cited,
    source: 'stub',
    prompt_version: NARRATIVE_PROMPT_VERSION,
  };
}

/** Banned words, model-written prices and unknown codes block the AI text; the stub text is used instead. */
export function validateNarrative(n: Pick<Narrative, 'intro' | 'options' | 'cited'>, known: Set<string>) {
  rejectBannedWords(n.intro);
  rejectModelPrices(n.intro);
  for (const [k, text] of Object.entries(n.options)) {
    rejectBannedWords(text);
    rejectModelPrices(text);
    validateCitations(n.cited[k] ?? [], known);
  }
}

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

export async function proposalNarrative(db: Db, input: NarrativeInput): Promise<Narrative> {
  const stub = stubNarrative(input);
  if (config.aiMode === 'stub') {
    await logRun(db, input.orgId, 'stub', 0, 0, false);
    return stub;
  }
  const known = new Set([...input.gaps.map((g) => g.code), ...input.options.flatMap((o) => o.skus)]);
  const c = await getClient();
  let lastErr: unknown;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const res = await c.messages.parse({
        model: MODELS.narrative,
        max_tokens: 4000,
        system: [{ type: 'text', text: SYSTEM, cache_control: { type: 'ephemeral' } }],
        messages: [{ role: 'user', content: JSON.stringify(redact({ org_type: input.orgType, staff: input.staff, gaps: input.gaps, options: input.options })) }],
        output_config: { format: zodOutputFormat(NarrativeSchema) },
      });
      if (res.stop_reason === 'refusal' || !res.parsed_output) throw new AiBlocked('No structured output');
      const out = res.parsed_output;
      const n = {
        intro: out.intro,
        options: Object.fromEntries(out.options.map((o) => [o.key, o.summary])),
        cited: Object.fromEntries(out.options.map((o) => [o.key, o.cited_ids])),
      };
      for (const o of input.options) if (!n.options[o.key]) throw new AiBlocked(`No summary for option ${o.key}`);
      validateNarrative(n, known);
      await logRun(db, input.orgId, res.model, res.usage.input_tokens, res.usage.output_tokens, false);
      return { ...n, source: 'claude', model: res.model, prompt_version: NARRATIVE_PROMPT_VERSION };
    } catch (e) {
      lastErr = e;
    }
  }
  const reason = lastErr instanceof AiBlocked ? lastErr.reason : 'AI call failed after one retry';
  await logRun(db, input.orgId, MODELS.narrative, 0, 0, true, reason);
  return { ...stub, blocked: reason };
}

const PRICES: Record<string, [number, number]> = { 'claude-opus-5-5': [4, 20] };
async function logRun(db: Db, orgId: string, model: string, inTok: number, outTok: number, blocked: boolean, reason?: string) {
  const p = PRICES[model] ?? [0, 0];
  await db.query(
    `insert into ai_runs (organization_id, task, model, prompt_version, input_tokens, output_tokens, cost_usd, blocked, block_reason) values ($1,'proposal_narrative',$2,$3,$4,$5,$6,$7,$8)`,
    [orgId, model, NARRATIVE_PROMPT_VERSION, inTok, outTok, (inTok * p[0] + outTok * p[1]) / 1_000_000, blocked, reason ?? null],
  );
}
