import Fastify from 'fastify';
import { serializerCompiler, validatorCompiler } from 'fastify-type-provider-zod';
import { afterEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  authenticateStaff: vi.fn(),
  withTx: vi.fn(),
  audit: vi.fn(),
}));

vi.mock('../src/db.js', () => ({
  systemQuery: vi.fn(),
  withTx: mocks.withTx,
}));
vi.mock('../src/plugins/auth.js', () => ({
  authenticateStaff: mocks.authenticateStaff,
  staffCtx: () => ({ actor: 'staff:staff-id', userId: 'staff-id', role: 'admin' }),
  portalCtx: vi.fn(),
}));
vi.mock('../src/lib/audit.js', () => ({ audit: mocks.audit }));

import incidents, { incidentDiscoveryDate } from '../src/routes/incidents.js';

describe('incident discovery date', () => {
  afterEach(() => {
    mocks.authenticateStaff.mockReset();
    mocks.withTx.mockReset();
    mocks.audit.mockReset();
  });

  it('records a UTC discovery date from the same report instant as opened_at', async () => {
    const clientId = '0190a000-0000-7000-8000-000000000001';
    const insertParams: unknown[][] = [];
    const reported = {
      id: 'incident-id',
      organization_id: clientId,
      ref: 'INC-01',
      title: 'Reported issue',
      severity: 'high',
      playbook: 'general',
      status: 'open',
      client_lead: 'Client lead',
      breach: {},
      opened_at: null as Date | null,
      closed_at: null,
    };
    const query = vi.fn(async (sql: string, params: unknown[] = []) => {
      if (sql.startsWith('select id from organizations')) return { rows: [{ id: clientId }] };
      if (sql.startsWith('insert into incidents')) {
        insertParams.push(params);
        reported.breach = JSON.parse(String(params[5]));
        reported.opened_at = params[6] as Date;
        return { rows: [{ id: reported.id, ref: reported.ref }] };
      }
      if (sql.startsWith('select name from staff_users')) return { rows: [{ name: 'Reporter' }] };
      if (sql.includes('from incidents i where i.id = $1')) return { rows: [reported] };
      return { rows: [] };
    });
    mocks.authenticateStaff.mockResolvedValue({ id: 'staff-id', name: 'Reporter', email: 'reporter@example.org', role: 'admin' });
    mocks.withTx.mockImplementation(async (_ctx, handler) => handler({ query }));

    const app = Fastify();
    app.setValidatorCompiler(validatorCompiler);
    app.setSerializerCompiler(serializerCompiler);
    await app.register(incidents, { prefix: '/v1' });
    await app.ready();
    try {
      const response = await app.inject({
        method: 'POST',
        url: `/v1/clients/${clientId}/incidents`,
        headers: { 'content-type': 'application/json' },
        payload: { title: 'Reported issue', severity: 'high', playbook: 'general', client_lead: 'Client lead' },
      });

      expect(response.statusCode).toBe(201);
      const incident = response.json().incident;
      const [params] = insertParams;
      expect(params).toBeDefined();
      expect(incident.breach.discovered_on).toBe(incidentDiscoveryDate(params?.[6] as Date));
      expect(incident.breach.discovered_on).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(response.json().breach.inputs.find((input: { key: string }) => input.key === 'discovered_on').value)
        .toBe(incident.breach.discovered_on);
    } finally {
      await app.close();
    }
  });
});
