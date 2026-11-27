import type { FastifyInstance } from 'fastify';
import clients from './clients.js';
import home from './home.js';
import links from './links.js';
import portal from './portal.js';
import intake from './intake.js';
import gaps from './gaps.js';
import proposal from './proposal.js';
import plan from './plan.js';
import overview from './overview.js';
import desk from './desk.js';
import ops from './ops.js';
import backup from './backup.js';
import records from './records.js';
import incidents from './incidents.js';
import library from './library.js';

/** All /v1 routes. One module per screen (spec 6). */
export async function routes(app: FastifyInstance) {
  for (const m of [clients, home, links, portal, intake, gaps, proposal, plan, overview, desk, ops, backup, records, incidents, library]) {
    await app.register(m);
  }
}
