import type { Db } from '../db.js';
import { coverage } from './rules.js';

/**
 * Package engine (spec 7.4). Deterministic code: picks the base license from headcount and triggers,
 * then adds tools only where a gap needs them. Every price comes from price_table with its checked date;
 * nothing here holds a money figure. A null price shows as "[SOURCE NEEDED]" and fails the price check.
 */

export type TierKey = '1-9' | '10-49' | '50-300' | '300+' | 'gov';
export const TIERS: { key: TierKey; label: string }[] = [
  { key: '1-9', label: '1 to 9' },
  { key: '10-49', label: '10 to 49' },
  { key: '50-300', label: '50 to 300' },
  { key: '300+', label: '300+ · E3 / E5' },
  { key: 'gov', label: 'Government cloud' },
];
export const BUSINESS_CAP = 300; // Business family cap; the engine uses the stricter reading (all Business plans combined)
export const BACKUP_GB_PER_USER = 30; // quantity estimate for Microsoft 365 Backup, shown as an estimate
export const PRICE_MAX_AGE_DAYS = 30;

export type PriceRow = { sku: string; name: string; price: number | null; unit: string; vendor: string; checked_on: string; source: string };
export type EngineGap = { id: string; code: string; title: string; area: string; severity: string; status: string; priority: number; remediation_task_id: string | null };
export type EngineResult = { requirement_id: string; result: 'covered' | 'partial' | 'missed' | 'not_applicable'; remediation_task_id: string | null };
export type OptionKey = 'A' | 'B' | 'C';

export function priceVendor(sku: string, storedVendor: string): string {
  return sku.startsWith('KH-') ? 'KnackHook' : storedVendor;
}

export type StackItem = {
  need: string;
  tool: string;
  note: string;
  gaps: string[];
  kind: 'line' | 'included' | 'quote' | 'no_cost';
  sku?: string;
};
export type EngineLine = { sku: string; qty: number; gaps_closed: string[]; note: string; sort: number };
export type EngineOption = {
  key: OptionKey;
  title: string;
  what: string;
  recommended: boolean;
  timeline: string;
  gap_codes: string[];
  gaps_closed: number;
  coverage_after: number;
  lines: EngineLine[];
  stack: StackItem[];
};
export type EngineOut = {
  tier: TierKey;
  tier_note: string;
  base: { sku: string; label: string };
  staff: number;
  open_gaps: number;
  coverage_now: number;
  options: EngineOption[];
};

export function isGovCloud(triggers: Record<string, boolean>) {
  // Government cloud only when a contract or data type requires it (CJIS, IRS 1075 or an explicit flag)
  return !!(triggers.gcc || triggers.cji || triggers.fti);
}

export function sizeTier(staff: number, triggers: Record<string, boolean>): { tier: TierKey; base: string; note: string } {
  if (isGovCloud(triggers)) {
    return { tier: 'gov', base: triggers.cji ? 'SKU-GCC-G5' : 'SKU-GCC-G3', note: 'A contract or data type requires government cloud; quote from the reseller.' };
  }
  if (staff > BUSINESS_CAP) {
    return {
      tier: '300+',
      base: triggers.phi ? 'SKU-M365E5' : 'SKU-M365E3',
      note: `Business plans stop at ${BUSINESS_CAP} users across the Business family (stricter reading); every user moves to ${triggers.phi ? 'E5 for advanced detection and eDiscovery' : 'E3'}.`,
    };
  }
  if (staff >= 50) return { tier: '50-300', base: 'SKU-M365BP', note: 'Business Premium; protection add-ons only where gaps need them.' };
  if (staff >= 10) return { tier: '10-49', base: 'SKU-M365BP', note: 'Business Premium; F3 only for frontline staff with no desk device (none recorded).' };
  return { tier: '1-9', base: 'SKU-M365BP', note: 'Business Premium. Budget fallback is Business Standard plus security defaults, which leaves no device management or endpoint protection.' };
}

/** Which library task each package need comes from. Tasks not listed are delivered as part of KnackHook setup. */
const NEEDS: Record<string, { need: string; tool: (base: string) => string; note: string; kind: StackItem['kind']; sku?: 'base' | 'SKU-M365BKP' }> = {
  'T-MFA-01': { need: 'Identity and MFA', tool: (b) => `Entra ID (in ${b})`, note: 'Two-step sign-in, conditional access', kind: 'included' },
  'T-ADM-01': { need: 'Admin separation', tool: (b) => `Entra ID roles (in ${b})`, note: 'Separate admin accounts, break-glass holders', kind: 'included' },
  'T-ACC-01': { need: 'Agency accounts', tool: (b) => b, note: 'One agency account per person', kind: 'line', sku: 'base' },
  'T-ACC-02': { need: 'Agency accounts', tool: (b) => b, note: 'Tenant and domain owned by the agency', kind: 'line', sku: 'base' },
  'T-DEV-01': { need: 'Devices', tool: (b) => `Intune (in ${b})`, note: 'Inventory, encryption, updates', kind: 'included' },
  'T-MON-01': { need: 'Security alerts', tool: (b) => `Defender (in ${b}); CISA scanning`, note: 'Alerts routed to KnackHook', kind: 'included' },
  'T-SHR-01': { need: 'Sharing controls', tool: (b) => `SharePoint policy (in ${b})`, note: 'Limit anyone-with-the-link', kind: 'included' },
  'T-BKP-01': { need: 'Backup', tool: () => 'Microsoft 365 Backup', note: `Mail, OneDrive, SharePoint (estimate ${BACKUP_GB_PER_USER} GB per user)`, kind: 'line', sku: 'SKU-M365BKP' },
  'T-REC-01': { need: 'Records', tool: (b) => `Purview retention (in ${b})`, note: 'CORE retention labels', kind: 'included' },
  'T-REC-02': { need: 'Records', tool: (b) => `SharePoint and Purview (in ${b})`, note: 'Agency files with labels', kind: 'included' },
  'T-REC-03': { need: 'Records', tool: () => 'Records officer and request log', note: 'Request log in KnackAgentry', kind: 'no_cost' },
  'T-PWM-01': { need: 'Password manager', tool: () => 'Business password manager', note: 'Admin and vendor logins', kind: 'quote' },
  'T-TRN-01': { need: 'Training', tool: () => 'Training and phishing tests', note: 'Completion records', kind: 'quote' },
  'T-NET-01': { need: 'Network', tool: () => 'Business firewall', note: 'Remote access and guest Wi-Fi', kind: 'quote' },
  'T-POL-01': { need: 'Staff IT rules', tool: () => 'KnackHook policy template', note: 'Signed in KnackAgentry', kind: 'no_cost' },
  'T-IR-01': { need: 'Incident plan', tool: () => 'Incident plan and tabletop', note: 'Breach notice steps', kind: 'no_cost' },
  'T-VEN-01': { need: 'Vendors', tool: () => 'Vendor register', note: 'Security and records terms', kind: 'no_cost' },
};

const OPTION_DEF: Record<OptionKey, { title: string; what: string; timeline: string; setupSku: string; includes: (g: EngineGap) => boolean }> = {
  A: { title: 'Foundation', what: 'One agency account each, two-step sign-in, admin access and accounts in the agency’s name.', timeline: '30 days', setupSku: 'KH-SETUP-A', includes: (g) => ['Identity', 'Accounts'].includes(g.area) },
  B: { title: 'Records and Recovery', what: 'Everything in A, plus backup, devices, records steps and staff IT rules.', timeline: '90 days', setupSku: 'KH-SETUP-B', includes: (g) => !['Network', 'Vendors'].includes(g.area) },
  C: { title: 'Managed', what: 'Everything in B, plus network and vendors, ongoing support, monthly checks and a quarterly re-check.', timeline: '90 days, then ongoing', setupSku: 'KH-SETUP-C', includes: () => true },
};

/** Gaps an option closes (open or partial gaps of the run, by option rule). Used by the proposal and the plan. */
export function optionGaps(key: OptionKey, gaps: EngineGap[]): EngineGap[] {
  const open = gaps.filter((g) => g.status !== 'closed').sort((a, b) => a.priority - b.priority);
  let picked = open.filter(OPTION_DEF[key].includes);
  if (key === 'A' && picked.length === 0) picked = open.slice(0, Math.min(3, open.length)); // no identity gaps: start with the top risks
  return picked;
}

export function coverageAfter(results: EngineResult[], closedTasks: Set<string>): number {
  return coverage(results.map((r) => (r.result !== 'not_applicable' && r.remediation_task_id && closedTasks.has(r.remediation_task_id) ? 'covered' : r.result)));
}

export function buildOptions(input: { staff: number; triggers: Record<string, boolean>; gaps: EngineGap[]; results: EngineResult[]; prices: Map<string, PriceRow> }): EngineOut {
  const staff = Math.max(1, input.staff);
  const t = sizeTier(staff, input.triggers);
  const baseName = input.prices.get(t.base)?.name ?? t.base;
  const open = input.gaps.filter((g) => g.status !== 'closed');

  const options = (['A', 'B', 'C'] as OptionKey[]).map((key) => {
    const def = OPTION_DEF[key];
    const gs = optionGaps(key, input.gaps);
    const codes = gs.map((g) => g.code);
    const byTask = (pred: (task: string) => boolean) => gs.filter((g) => g.remediation_task_id && pred(g.remediation_task_id)).map((g) => g.code);

    // Stack: one row per need, merged across gaps that share it
    const stack: StackItem[] = [];
    for (const g of gs) {
      const n = g.remediation_task_id ? NEEDS[g.remediation_task_id] : undefined;
      const sku = n?.sku === 'base' ? t.base : n?.sku;
      const row: StackItem = n
        ? { need: n.need, tool: n.tool(baseName), note: n.note, gaps: [g.code], kind: n.kind, sku }
        : { need: g.area, tool: 'KnackHook setup work', note: g.title, gaps: [g.code], kind: 'no_cost' };
      const same = stack.find((s) => s.need === row.need && s.kind === row.kind);
      if (same) same.gaps.push(g.code);
      else stack.push(row);
    }
    // The base license is always in the package and listed first: every user needs an agency account
    const baseIdx = stack.findIndex((s) => s.sku === t.base);
    const baseRow = baseIdx >= 0 ? stack.splice(baseIdx, 1)[0] : { need: 'Agency accounts', tool: baseName, note: 'Base license for every user', gaps: [], kind: 'line' as const, sku: t.base };
    stack.unshift(baseRow);
    if (key === 'C') stack.push({ need: 'Managed care', tool: 'Monthly checks, service desk, quarterly re-check', note: 'KnackHook service; keeps gaps closed', gaps: codes, kind: 'line', sku: 'KH-MANAGED' });

    const includedCodes = stack.filter((s) => s.kind === 'included' || (s.kind === 'line' && s.sku === t.base)).flatMap((s) => s.gaps);
    const lines: EngineLine[] = [
      { sku: t.base, qty: staff, gaps_closed: includedCodes, note: t.note, sort: 1 },
    ];
    const bkp = byTask((x) => x === 'T-BKP-01');
    if (bkp.length) lines.push({ sku: 'SKU-M365BKP', qty: staff * BACKUP_GB_PER_USER, gaps_closed: bkp, note: `Estimate: ${BACKUP_GB_PER_USER} GB per user`, sort: 2 });
    const setupCodes = stack.filter((s) => s.kind === 'no_cost' || s.kind === 'quote').flatMap((s) => s.gaps);
    lines.push({ sku: def.setupSku, qty: 1, gaps_closed: setupCodes, note: 'KnackHook setup and project work', sort: 3 });
    if (key === 'C') lines.push({ sku: 'KH-MANAGED', qty: staff, gaps_closed: codes, note: 'Keeps all gaps closed', sort: 4 });

    const closedTasks = new Set(gs.map((g) => g.remediation_task_id).filter(Boolean) as string[]);
    return {
      key,
      title: def.title,
      what: def.what,
      recommended: key === 'B',
      timeline: def.timeline,
      gap_codes: codes,
      gaps_closed: codes.length,
      coverage_after: coverageAfter(input.results, closedTasks),
      lines,
      stack,
    };
  });

  return {
    tier: t.tier,
    tier_note: t.note,
    base: { sku: t.base, label: baseName },
    staff,
    open_gaps: open.length,
    coverage_now: coverage(input.results.map((r) => r.result)),
    options,
  };
}

export function isKnackHook(sku: string) {
  return sku.startsWith('KH-');
}
export function isMonthly(unit: string) {
  return /month/i.test(unit);
}

/** Totals from lines and current price_table rows. Any null price makes that total null ([SOURCE NEEDED]). */
export function totals(lines: { sku: string; qty: number | string }[], prices: Map<string, PriceRow>) {
  const sum = (pred: (p: PriceRow) => boolean) => {
    let s = 0;
    for (const l of lines) {
      const p = prices.get(l.sku);
      if (!p || !pred(p) || Number(l.qty) === 0) continue;
      if (p.price == null) return null;
      s += Number(p.price) * Number(l.qty);
    }
    return Math.round(s * 100) / 100;
  };
  return {
    ms_monthly: sum((p) => !isKnackHook(p.sku) && isMonthly(p.unit)),
    setup: sum((p) => isKnackHook(p.sku) && /one time/i.test(p.unit)),
    monthly: sum((p) => isKnackHook(p.sku) && isMonthly(p.unit)),
  };
}

// ───────────── Loaders (RLS-scoped db) ─────────────

export async function loadPrices(db: Db): Promise<Map<string, PriceRow>> {
  const { rows } = await db.query(`select sku, name, price, unit, vendor, to_char(checked_on, 'YYYY-MM-DD') as checked_on, source from price_table`);
  return new Map(rows.map((r) => [r.sku, { ...r, vendor: priceVendor(r.sku, r.vendor), price: r.price == null ? null : Number(r.price) }]));
}

export async function loadEngineInput(db: Db, orgId: string, runId: string) {
  const org = (await db.query(`select staff_count, triggers from organizations where id = $1`, [orgId])).rows[0];
  const gaps = (await db.query(
    `select id, code, title, area, severity, status, priority, remediation_task_id from gaps where organization_id = $1 and run_id = $2 order by priority`,
    [orgId, runId],
  )).rows as EngineGap[];
  const results = (await db.query(
    `select rr.requirement_id, rr.result, r.remediation_task_id from requirement_results rr join requirements r on r.id = rr.requirement_id
     where rr.organization_id = $1 and rr.run_id = $2`,
    [orgId, runId],
  )).rows as EngineResult[];
  const prices = await loadPrices(db);
  return { staff: Number(org?.staff_count ?? 1), triggers: (org?.triggers ?? {}) as Record<string, boolean>, gaps, results, prices };
}

export async function runEngine(db: Db, orgId: string, runId: string) {
  const input = await loadEngineInput(db, orgId, runId);
  return { input, out: buildOptions(input) };
}
