import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import { closePool } from '../src/db.js';

let app: FastifyInstance;

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});

afterAll(async () => {
  await app.close();
  await closePool();
});

describe('price vendor API', () => {
  it('reports the KnackHook support-hour SKU as KnackHook without changing Microsoft products', async () => {
    const response = await app.inject({
      method: 'GET',
      url: '/v1/library/prices',
      headers: { 'x-dev-user': 'madhu@knackhook.com' },
    });

    expect(response.statusCode).toBe(200);
    const items = response.json().items as { sku: string; vendor: string }[];
    expect(items.find((item) => item.sku === 'KH-CARE-HR')?.vendor).toBe('KnackHook');
    expect(items.find((item) => item.sku === 'SKU-M365BP')?.vendor).toBe('Microsoft');
  });
});
