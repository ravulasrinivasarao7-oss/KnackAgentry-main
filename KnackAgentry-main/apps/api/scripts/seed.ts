import { readdirSync, readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { getPool, closePool, withTx, type Ctx } from '../src/db.js';
import { runAnalysis } from '../src/lib/rules.js';
import { ORG, STAFF, SAMPLE_ORGS } from '../seeds/sample-ids.js';
import { isVerifiedContact } from '../src/lib/contacts.js';
import { shouldSeedSampleData } from '../src/lib/seed-policy.js';

/**
 * Seeds:
 *  1. Library (always; versioned reference data from seeds/library/*.json)
 *  2. Sample data (dev/staging only; skipped when SEED_SAMPLE=false): staff, organizations, contacts, intake answers
 *  3. Rules engine run for every sample org past intake (real analysis, stub AI)
 *  4. Per-screen SQL seeds in seeds/*.sql, in file order
 */
const here = dirname(fileURLToPath(import.meta.url));
const seedDir = join(here, '..', 'seeds');
const pool = await getPool();
// Serialize concurrent starts (several API tasks may boot together)
const lock = await pool.connect();
await lock.query('select pg_advisory_lock(727002)');
const q = (sql: string, p: unknown[] = []) => lock.query(sql, p);
await lock.query(`select set_config('app.role', 'admin', false)`);

// ── 1. Library ──
const lib = JSON.parse(readFileSync(join(seedDir, 'library', 'library.json'), 'utf8'));
const qb = JSON.parse(readFileSync(join(seedDir, 'library', 'question_bank.json'), 'utf8'));
await q(`insert into library_versions (version, note) values ($1,$2) on conflict do nothing`, [lib.version, lib.note]);
for (const s of lib.standards) {
  await q(`insert into standards (id, name, version, always_on, note) values ($1,$2,$3,$4,$5)
           on conflict (id) do update set name=excluded.name, version=excluded.version, always_on=excluded.always_on, note=excluded.note`, [s.id, s.name, s.version, s.always_on, s.note ?? null]);
}
for (const t of lib.triggers) {
  await q(`insert into sector_triggers (key, label, standard_ids, note, sort) values ($1,$2,$3,$4,$5)
           on conflict (key) do update set label=excluded.label, standard_ids=excluded.standard_ids, note=excluded.note, sort=excluded.sort`, [t.key, t.label, t.standard_ids, t.note, t.sort]);
}
for (const t of lib.tasks) {
  await q(`insert into remediation_tasks (id, title, area, effort_hours, owner_role, proof, lane, needs_client_ok, gap_title) values ($1,$2,$3,$4,$5,$6,$7,$8,$9)
           on conflict (id) do update set title=excluded.title, area=excluded.area, effort_hours=excluded.effort_hours, owner_role=excluded.owner_role, proof=excluded.proof, lane=excluded.lane, needs_client_ok=excluded.needs_client_ok, gap_title=excluded.gap_title`,
    [t.id, t.title, t.area, t.effort_hours, t.owner_role, t.proof, t.lane, t.needs_client_ok, t.gap_title]);
}
for (const r of lib.requirements) {
  await q(`insert into requirements (id, standard_id, title, area, question_ids, check_ids, remediation_task_id, severity) values ($1,$2,$3,$4,$5,$6,$7,$8)
           on conflict (id) do update set standard_id=excluded.standard_id, title=excluded.title, area=excluded.area, question_ids=excluded.question_ids, check_ids=excluded.check_ids, remediation_task_id=excluded.remediation_task_id, severity=excluded.severity`,
    [r.id, r.standard_id, r.title, r.area, r.question_ids, r.check_ids ?? [], r.task, r.severity]);
}
for (const p of lib.prices) {
  await q(`insert into price_table (sku, name, price, unit, vendor, checked_on, source) values ($1,$2,$3,$4,$5,$6,$7)
           on conflict (sku) do update set name=excluded.name, price=excluded.price, unit=excluded.unit, vendor=excluded.vendor, checked_on=excluded.checked_on, source=excluded.source`,
    [p.sku, p.name, p.price, p.unit, p.vendor, p.checked_on, p.source]);
}
for (const p of lib.prompts) {
  await q(`insert into prompt_versions (id, task, model) values ($1,$2,$3) on conflict do nothing`, [p.id, p.task, p.model]);
}
for (const x of qb.questions) {
  await q(`insert into question_bank (id, version, section, section_title, sort, text, kind, options, why, rule_ids, is_consent) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
           on conflict (id) do update set version=excluded.version, section=excluded.section, section_title=excluded.section_title, sort=excluded.sort, text=excluded.text, kind=excluded.kind, options=excluded.options, why=excluded.why, rule_ids=excluded.rule_ids, is_consent=excluded.is_consent`,
    [x.id, qb.version, x.section, x.section_title, x.sort, x.text, x.kind, JSON.stringify(x.options), x.why, [x.rule_label], x.is_consent]);
}
console.log(`library ${lib.version}: ${lib.requirements.length} requirements, ${qb.questions.length} questions`);

const seedSampleData = shouldSeedSampleData(process.env.NODE_ENV, process.env.APP_ENV, process.env.SEED_SAMPLE);
if (!seedSampleData) {
  console.log('sample data seeding disabled for this environment');
  lock.release();
  await closePool();
  process.exit(0);
}

// ── 2. Sample data ──
const already = (await q(`select 1 from organizations where id = $1`, [ORG.cedar])).rows.length > 0;
if (already) {
  console.log('sample data already present; run npm run db:reset to start over');
  lock.release();
  await closePool();
  process.exit(0);
}

for (const s of STAFF) {
  await q(`insert into staff_users (id, email, name, role) values ($1,$2,$3,$4) on conflict do nothing`, [s.id, s.email, s.name, s.role]);
}
for (const o of SAMPLE_ORGS) {
  await q(
    `insert into organizations (id, name, type, state, staff_count, domain, stage, triggers, is_sample, monthly_hours, next_recheck_on, created_by)
     values ($1,$2,$3,'WA',$4,$5,$6,$7,$8,$9,$10,$11)`,
    [o.id, o.name, o.type, o.staff, o.domain, o.stage, JSON.stringify(o.triggers), o.sample, o.hours ?? 0, o.recheck ?? null, STAFF[0].id],
  );
  for (const c of o.contacts) {
    await q(`insert into contacts (organization_id, name, email, phone, title, role, can_approve, verified) values ($1,$2,$3,$4,$5,$6,$7,$8)`,
      [o.id, c.name, c.email, c.phone ?? null, c.title, c.role, c.can_approve ?? false, isVerifiedContact(c)]);
  }
  for (const s of STAFF) {
    if (s.assignAll || o.id === s.only) await q(`insert into staff_assignments (staff_user_id, organization_id) values ($1,$2)`, [s.id, o.id]);
  }
  // Intake answers: started for everyone past "invited"; a partial form for orgs still filling it in
  if (o.answers !== 'none') {
    await q(`insert into intake_state (organization_id, question_bank_version, version, current_section, confirmed_at, confirmed_by) values ($1,$2,1,$3,$4,$5)`,
      [o.id, qb.version, o.answers === 'partial' ? 10 : 15, ['analysis', 'proposal', 'approved', 'plan', 'supported'].includes(o.stage) ? new Date() : null, ['analysis', 'proposal', 'approved', 'plan', 'supported'].includes(o.stage) ? STAFF[1].id : null]);
    for (const x of qb.questions) {
      if (o.answers === 'partial' && x.section > 9) continue;
      const value = o.answers === 'good' ? [x.options.find((op: any) => op.result === 'ok')?.label ?? x.sample_answer[0]] : x.sample_answer;
      await q(`insert into intake_answers (organization_id, question_id, value, source, updated_by) values ($1,$2,$3,$4,'client')`,
        [o.id, x.id, JSON.stringify(value), x.sample_source]);
    }
    if (o.answers !== 'partial' && o.domain) {
      await q(`insert into scan_consents (organization_id, domain, consented_by) values ($1,$2,$3)`, [o.id, o.domain, o.contacts[0]?.name ?? 'client']);
    }
    if (o.stage !== 'invited' && o.answers !== 'partial') {
      await q(`insert into intake_submissions (organization_id, question_bank_version, reference, answers) values ($1,$2,next_ref($1,'INT'),'{}')`, [o.id, qb.version]);
    }
  }
}
console.log(`sample: ${SAMPLE_ORGS.length} organizations, ${STAFF.length} staff`);

// ── 3. Real analysis runs for orgs past intake ──
const sys: Ctx = { actor: 'system:seed', userId: STAFF[0].id, role: 'admin' };
for (const o of SAMPLE_ORGS.filter((o) => ['analysis', 'proposal', 'approved', 'plan', 'supported'].includes(o.stage))) {
  await withTx(sys, async (db) => {
    await runAnalysis(db, sys, o.id);
    if (o.stage !== 'analysis') {
      await db.query(`update gap_items set decision = 'accepted', decided_by = $2, decided_at = now() where organization_id = $1 and not blocked`, [o.id, STAFF[1].id]);
    } else {
      // Leave 5 AI items to review on the analysis-stage client (Home: "Review 5 AI items")
      await db.query(
        `update gap_items set decision = 'accepted', decided_by = $2, decided_at = now()
         where id in (select gi.id from gap_items gi join gaps g on g.id = gi.gap_id where gi.organization_id = $1 order by g.priority offset 5)`,
        [o.id, STAFF[1].id],
      );
    }
  });
}

// ── 4. Per-screen SQL seeds ──
for (const f of readdirSync(seedDir).filter((f) => f.endsWith('.sql')).sort()) {
  await q(readFileSync(join(seedDir, f), 'utf8'));
  console.log(`seeded ${f}`);
}
lock.release();
await closePool();
