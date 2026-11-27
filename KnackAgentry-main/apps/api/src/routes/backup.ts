import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { staffRoute, IdParams, Uuid } from '../lib/route.js';
import { audit } from '../lib/audit.js';
import { notFound, conflict } from '../lib/errors.js';
import type { Ctx, Db } from '../db.js';

const TEST_WINDOW_DAYS = 90;

/** Recovery targets from intake Q10.3 ("How long could you work without email?"). */
const TARGETS: Record<string, { rpo: string; rto: string }> = {
  'Less than a day': { rpo: '24 hours', rto: '1 business day' },
  'A few days': { rpo: '24 hours', rto: '3 business days' },
  'A week or more': { rpo: '48 hours', rto: '5 business days' },
};

type Target = { id: string; system: string; method: string; last_copy_at: string | null; retention: string | null; status: string; last_pass: string | null; last_test: string | null; last_test_item: string | null; last_result: string | null };

export function backupRetentionLabel(retention: string | null): string | null {
  if (retention && /\[confirm\]\s*$/i.test(retention.trim())) return 'Not confirmed';
  return retention;
}

/**
 * Status comes from code: a system never restored is "untested" whatever the stored status says,
 * and a passing test older than 90 days makes it "test_overdue".
 */
export function effectiveStatus(t: Pick<Target, 'status' | 'last_pass'>, now = new Date()): 'protected' | 'partial' | 'missing' | 'untested' | 'test_overdue' {
  if (t.status === 'missing') return 'missing';
  if (!t.last_pass) return 'untested';
  if (now.getTime() - new Date(t.last_pass).getTime() > TEST_WINDOW_DAYS * 86_400_000) return 'test_overdue';
  return t.status === 'partial' ? 'partial' : 'protected';
}

async function staffName(db: Db, ctx: Ctx) {
  return (await db.query(`select name from staff_users where id = $1`, [ctx.userId])).rows[0]?.name ?? ctx.actor;
}

/** Screen 13 · Backup and recovery. Coverage, 3-2-1 check, recovery targets, guided restore that checks holds. */
export default async function backup(app: FastifyInstance) {
  staffRoute(app, 'GET', '/clients/:id/backup', 'client.read', { params: IdParams }, async ({ db, params }) => {
    const org = (await db.query(`select id, name from organizations where id = $1`, [params.id])).rows[0];
    if (!org) throw notFound('Client');

    const rows: Target[] = (await db.query(
      `select b.id, b.system, b.method, b.last_copy_at, b.retention, b.status,
              (select max(t.tested_at) from restore_tests t where t.target_id = b.id and t.result = 'pass') as last_pass,
              lt.tested_at as last_test, lt.item as last_test_item, lt.result as last_result
       from backup_targets b
       left join lateral (select tested_at, item, result from restore_tests t where t.target_id = b.id order by tested_at desc limit 1) lt on true
       where b.organization_id = $1 order by b.system`,
      [params.id],
    )).rows;
    const now = new Date();
    const targets = rows.map((t) => ({ ...t, retention: backupRetentionLabel(t.retention), effective_status: effectiveStatus(t, now) }));
    const live = targets.filter((t) => t.status !== 'missing');
    const proven = targets.filter((t) => t.effective_status === 'protected' || t.effective_status === 'partial');

    // 3-2-1: live data + each distinct backup method; storage kinds; one copy kept apart
    const methods = [...new Set(live.map((t) => t.method.toLowerCase()))];
    const copies = live.length ? 1 + methods.length : 0;
    const kinds = new Set(live.map((t) => (/microsoft|365|onedrive/i.test(t.method) ? 'microsoft' : 'other')));
    const storageKinds = kinds.size;
    const apart = live.filter((t) => /export|offline|immutable|locked|air.?gap|separate/i.test(t.method));
    const rule321 = [
      { n: copies, t: 'Copies', met: copies >= 3, d: copies ? `Live data plus ${methods.length} backup method${methods.length === 1 ? '' : 's'}.` : 'No backups recorded.' },
      { n: storageKinds, t: 'Kinds of storage', met: storageKinds >= 2, d: kinds.has('other') ? 'Microsoft cloud plus other storage.' : 'Microsoft cloud only.' },
      { n: apart.length ? 1 : 0, t: 'Copy kept apart', met: apart.length > 0, d: apart.length ? `${apart.map((a) => a.system).join(', ')} kept apart.` : 'No separate or locked copy recorded.' },
    ];

    const q103 = (await db.query(`select value from intake_answers where organization_id = $1 and question_id = 'Q10.3'`, [params.id])).rows[0]?.value;
    const answer = Array.isArray(q103) ? q103[0] : typeof q103 === 'string' ? q103 : null;
    const tgt = answer ? TARGETS[answer] : undefined;
    const overdue = targets.filter((t) => t.effective_status === 'untested' || t.effective_status === 'test_overdue');
    const recovery = {
      source: answer ? `Intake Q10.3: "${answer}"` : null,
      rpo: tgt?.rpo ?? null,
      rto: tgt?.rto ?? null,
      tested_in_window: `${proven.length} of ${live.length} systems`,
      next_drill: overdue[0]?.system ?? null,
    };

    const history = (await db.query(
      `select t.id, t.item, t.result, t.minutes, t.notes, t.by_name, t.tested_at, b.system
       from restore_tests t join backup_targets b on b.id = t.target_id
       where t.organization_id = $1 order by t.tested_at desc limit 50`,
      [params.id],
    )).rows;
    const holds = (await db.query(
      `select h.id, h.scope, h.people, h.placed_at, r.ref as request_ref
       from holds h left join records_requests r on r.id = h.records_request_id
       where h.organization_id = $1 and h.active order by h.placed_at`,
      [params.id],
    )).rows;
    const lastCopy = targets.map((t) => t.last_copy_at).filter(Boolean).sort().pop() ?? null;

    return { org: { id: org.id, name: org.name }, targets, proven: proven.length, total: live.length, last_copy_at: lastCopy, rule321, recovery, history, holds, test_window_days: TEST_WINDOW_DAYS };
  });

  /** Guided restore. Restores never overwrite held data; every restore is logged as a restore test. */
  staffRoute(app, 'POST', '/clients/:id/restores', 'backup.write', {
    params: IdParams,
    body: z.object({
      target_id: Uuid,
      item: z.string().trim().min(1).max(300),
      destination: z.enum(['original', 'alternate']),
      reason: z.string().trim().max(500).optional(),
      result: z.enum(['pass', 'fail']).default('pass'),
      minutes: z.number().int().min(0).max(10_000).optional(),
    }),
  }, async ({ db, ctx, params, body, reply }) => {
    const target = (await db.query(`select * from backup_targets where id = $1 and organization_id = $2`, [body.target_id, params.id])).rows[0];
    if (!target) throw notFound('Backup target');
    const holds = (await db.query(`select id from holds where organization_id = $1 and active`, [params.id])).rows;
    if (holds.length && body.destination === 'original') {
      throw conflict('hold_active', 'Restores never overwrite held data; restore to an alternate location');
    }
    const by = await staffName(db, ctx);
    const notes = [`Destination: ${body.destination === 'original' ? 'original location' : 'alternate location'}`, body.reason ? `Reason: ${body.reason}` : null, holds.length ? `${holds.length} active hold${holds.length === 1 ? '' : 's'} checked` : 'No active holds'].filter(Boolean).join('. ');
    const test = (await db.query(
      `insert into restore_tests (organization_id, target_id, item, result, minutes, notes, by_name) values ($1,$2,$3,$4,$5,$6,$7) returning *`,
      [params.id, target.id, body.item, body.result, body.minutes ?? null, notes, by],
    )).rows[0];
    await audit(db, ctx, params.id, 'backup.restore', 'restore_test', test.id, null, { target: target.system, item: body.item, destination: body.destination, result: body.result, holds: holds.length });
    reply.code(201);
    return test;
  });
}
