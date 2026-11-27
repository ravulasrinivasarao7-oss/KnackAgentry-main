import { describe, expect, it } from 'vitest';
import { answerResult, coverage, toRequirementResult } from '../src/lib/rules.js';
import { AiBlocked, computeConfidence, redact, rejectBannedWords, rejectModelPrices, validateCitations } from '../src/lib/ai.js';
import { isAllowedTransition, landingScreen } from '@kh/shared';

const OPTS = [{ label: 'Everyone', result: 'ok' }, { label: 'Some people', result: 'partial' }, { label: 'No one', result: 'gap' }];

describe('standards engine (spec 7.2)', () => {
  it('maps answers to results; Not sure counts as partial', () => {
    expect(answerResult(OPTS, ['Everyone'])).toBe('ok');
    expect(answerResult(OPTS, ['No one'])).toBe('gap');
    expect(answerResult(OPTS, ['Not sure'])).toBe('partial');
    expect(answerResult(OPTS, [])).toBe('none');
  });
  it('worst answer wins for a requirement', () => {
    expect(toRequirementResult(['ok', 'gap'])).toBe('missed');
    expect(toRequirementResult(['ok', 'partial'])).toBe('partial');
    expect(toRequirementResult(['ok', 'info'])).toBe('covered');
  });
  it('coverage = (covered + half of partial) / requirements in scope', () => {
    expect(coverage(['covered', 'covered', 'partial', 'missed'])).toBe(62.5);
    expect(coverage(['covered', 'not_applicable'])).toBe(100);
  });
});

describe('AI accuracy controls (spec 7.3)', () => {
  it('rejects unknown evidence IDs', () => {
    expect(() => validateCitations(['ev_q5_1', 'ev_made_up'], new Set(['ev_q5_1']))).toThrow(AiBlocked);
    expect(() => validateCitations([], new Set(['ev_q5_1']))).toThrow(AiBlocked);
    expect(() => validateCitations(['ev_q5_1'], new Set(['ev_q5_1']))).not.toThrow();
  });
  it('rejects model-written prices', () => {
    expect(() => rejectModelPrices('Business Premium costs $22 per user')).toThrow(AiBlocked);
    expect(() => rejectModelPrices('Turn on MFA for all staff')).not.toThrow();
  });
  it('rejects banned client words', () => {
    expect(() => rejectBannedWords('We guarantee you will never lose data')).toThrow(AiBlocked);
  });
  it('confidence comes from evidence sources, scan above client-said', () => {
    expect(computeConfidence(['scan'])).toBeGreaterThan(computeConfidence(['said']));
    expect(computeConfidence(['scan', 'document'])).toBeGreaterThan(computeConfidence(['scan']));
  });
  it('redacts emails, phones and secrets before Claude', () => {
    const r = redact({ t: 'mail jo@x.org or 509-555-0100, password: hunter2' });
    expect(r.t).not.toMatch(/jo@x\.org|555-0100|hunter2/);
  });
});

describe('stage machine (spec 8.2)', () => {
  it('allows only listed moves', () => {
    expect(isAllowedTransition('invited', 'intake')).toBe(true);
    expect(isAllowedTransition('proposal', 'analysis')).toBe(true);
    expect(isAllowedTransition('intake', 'supported')).toBe(false);
    expect(isAllowedTransition('plan', 'declined')).toBe(true);
  });
  it('opens a client on its current stage', () => {
    expect(landingScreen('analysis')).toBe('gaps');
    expect(landingScreen('supported')).toBe('overview');
  });
});
