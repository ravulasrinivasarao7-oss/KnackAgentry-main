import { afterAll, describe, expect, it } from 'vitest';
import { closePool, withTx, type Ctx } from '../src/db.js';
import { checkGuard, transition } from '../src/lib/lifecycle.js';
import { ORG, STAFF } from '../seeds/sample-ids.js';

/** Each stage gate has passing and failing fixtures (spec 13). Every test rolls back. */
const admin: Ctx = { actor: 'test', userId: STAFF[0].id, role: 'admin' };

class Rollback extends Error {}
async function inTx(fn: Parameters<typeof withTx>[1]) {
  try {
    await withTx(admin, async (db) => {
      await fn(db);
      throw new Rollback();
    });
  } catch (e) {
    if (!(e instanceof Rollback)) throw e;
  }
}

afterAll(closePool);

describe('stage gates', () => {
  it('invited -> intake fails while questions are unanswered (Maple: partial form)', async () => {
    await inTx(async (db) => {
      const why = await checkGuard(db, ORG.maple, 'invited', 'intake', {});
      expect(why).toMatch(/must be answered/);
    });
  });

  it('analysis -> proposal fails while AI items are pending, passes when all decided (Lakeview)', async () => {
    await inTx(async (db) => {
      expect(await checkGuard(db, ORG.lakeview, 'analysis', 'proposal', {})).toMatch(/AI items/);
      await db.query(`update gap_items set decision = 'accepted' where organization_id = $1`, [ORG.lakeview]);
      expect(await checkGuard(db, ORG.lakeview, 'analysis', 'proposal', {})).toBeNull();
    });
  });

  it('proposal -> analysis needs a reason', async () => {
    await inTx(async (db) => {
      expect(await checkGuard(db, ORG.pine, 'proposal', 'analysis', {})).toMatch(/reason/);
      expect(await checkGuard(db, ORG.pine, 'proposal', 'analysis', { reason: 'Re-check MFA evidence' })).toBeNull();
    });
  });

  it('plan -> supported needs six hand-off checks', async () => {
    await inTx(async (db) => {
      await db.query(`update handoff_checks set passed = false where organization_id = $1`, [ORG.ridge]);
      expect(await checkGuard(db, ORG.ridge, 'plan', 'supported', {})).toMatch(/Hand-off checks/);
    });
  });

  it('rejects moves that are not in the stage machine and writes audit on success', async () => {
    await inTx(async (db) => {
      await expect(transition(db, admin, ORG.lakeview, 'supported')).rejects.toThrow(/Cannot move/);
      await db.query(`update gap_items set decision = 'accepted' where organization_id = $1`, [ORG.lakeview]);
      await transition(db, admin, ORG.lakeview, 'proposal');
      const a = await db.query(`select count(*)::int as n from audit_log where entity_id = $1 and action = 'stage.transition'`, [ORG.lakeview]);
      const o = await db.query(`select count(*)::int as n from outbox_events where type = 'org.stage_changed' and payload->>'orgId' = $1`, [ORG.lakeview]);
      expect(a.rows[0].n).toBeGreaterThan(0);
      expect(o.rows[0].n).toBeGreaterThan(0);
    });
  });
});
