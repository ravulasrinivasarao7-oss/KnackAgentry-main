import type { Db } from '../db.js';
import { answerResult } from './rules.js';
import { badRequest } from './errors.js';

/** Intake helpers shared by the client form (screen 3) and staff review (screen 4). */

export const NOT_SURE = 'Not sure';
export const CONSENT_YES = 'Yes, I agree';

/** Short intro under each section title (from the question bank design). */
export const SECTION_INTRO: Record<number, string> = {
  1: 'A few basics so we apply the right rules.',
  2: 'Who decides and who helps with IT today.',
  3: 'How your email and Office accounts are set up.',
  4: 'Your web address and email setup. We also check public records about your domain.',
  5: 'How people prove who they are.',
  6: 'Laptops, phones, tablets and printers.',
  7: 'Your office internet and how people connect from outside.',
  8: 'Where files live and who can see them.',
  9: 'Public records and how long you keep them.',
  10: 'Getting data back after a mistake or an attack.',
  11: 'Day-to-day protection.',
  12: 'What happens when something goes wrong.',
  13: 'Other companies that hold your data.',
  14: 'Written rules and staff training.',
  15: 'So our proposal fits what you can do.',
};

export type Question = {
  id: string; version: string; section: number; section_title: string; sort: number; text: string;
  kind: 'single' | 'multi' | 'text' | 'number'; options: { label: string; result: string }[]; why: string | null; rule_ids: string[]; is_consent: boolean;
};

/** Questions of the latest question bank version, in form order. */
export async function loadQuestions(db: Db, version?: string): Promise<Question[]> {
  const v = version ?? (await db.query(`select version from question_bank order by version desc limit 1`)).rows[0]?.version;
  const { rows } = await db.query(`select * from question_bank where version = $1 order by section, sort`, [v]);
  return rows;
}

/** Options shown to the client: the bank's options plus Not sure (always allowed). */
export function optionLabels(q: Question): string[] {
  const l = q.options.map((o) => o.label);
  return l.includes(NOT_SURE) ? l : [...l, NOT_SURE];
}

/** Normalise a stored value (string | string[] | 'not_sure' | null) to the string[] the UI uses. */
export function toArray(v: unknown): string[] {
  if (v == null) return [];
  if (Array.isArray(v)) return v.map(String);
  if (v === 'not_sure') return [NOT_SURE];
  return [String(v)];
}

/** Validate a client/staff answer against the question; empty array clears it. */
export function validateAnswer(q: Question | undefined, qid: string, value: string[]): string[] {
  if (!q) throw badRequest('unknown_question', `Unknown question ${qid}`);
  const allowed = optionLabels(q);
  const vals = [...new Set(value)];
  for (const v of vals) if (!allowed.includes(v)) throw badRequest('invalid_answer', `"${v}" is not an option for ${qid}`);
  if (vals.includes(NOT_SURE) && vals.length > 1) return [NOT_SURE];
  if (q.kind === 'single' && vals.length > 1) throw badRequest('invalid_answer', `${qid} takes one answer`);
  return vals;
}

/** Rules (not AI) decide the answer status shown to staff. */
export function statusOf(q: Question, value: unknown): 'gap' | 'partial' | 'in_place' | 'noted' | null {
  const r = answerResult(q.options, toArray(value));
  return r === 'gap' ? 'gap' : r === 'partial' ? 'partial' : r === 'ok' ? 'in_place' : r === 'info' ? 'noted' : null;
}

/**
 * Document reading (spec 7.3: AI proposes, a person confirms).
 * Deterministic proposer used in AI_MODE=stub and until document text extraction exists:
 * proposes up to two answers for questions that are still unanswered or "Not sure", choosing the
 * bank option marked as in place (or the first option). Never overwrites a client's real answer.
 */
export function proposeFromDocument(questions: Question[], answers: Map<string, { value: unknown }>, max = 2) {
  const out: { question: Question; value: string[] }[] = [];
  for (const q of questions) {
    if (q.is_consent) continue; // consent is only ever given by the client
    const cur = toArray(answers.get(q.id)?.value);
    if (cur.length && !(cur.length === 1 && cur[0] === NOT_SURE)) continue;
    const pick = q.options.find((o) => o.result === 'ok') ?? q.options.find((o) => o.label !== NOT_SURE);
    if (!pick) continue;
    out.push({ question: q, value: [pick.label] });
    if (out.length >= max) break;
  }
  return out;
}
