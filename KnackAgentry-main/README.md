# KnackAgentry

One application that does the whole IT job for small public agencies and nonprofits: intake, gap analysis against government standards, a costed proposal, a 90-day plan, then everyday support, security, operations, backup, public records and incidents, all on one client record.

Built from the KnackHook Assist build spec v3.1 and the v3.1 design pages (both in [docs/](docs/)). Stack: React + TypeScript (Vite), Node.js + Fastify + zod, PostgreSQL (RDS), Claude API, AWS (CDK, ECS Fargate, CloudFront, Cognito, SQS, S3).

- [docs/DEVELOPING.md](docs/DEVELOPING.md): repo layout, conventions, rules every change follows
- [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md): AWS setup, pipeline, environments, operations

## Quick start (local)

Needs Node 22+ and PostgreSQL 16+ (18 recommended).

```bash
npm ci
cp .env.example apps/api/.env       # edit DATABASE_URL if needed
npm run db:reset                    # migrate + seed library and sample data
npm run dev:api                     # API on :3000, OpenAPI docs at /docs
npm run dev:web                     # app on http://localhost:5173
```

Locally you sign in with the "Signed in as (dev)" picker in the side menu. Client links (`/p/...`) show the 6-digit email code on screen in dev mode.

## Screens (process order)

| # | Screen | Route |
|---|---|---|
| 1 | Home | `/home` |
| 2 | Invite and links | `/links` |
| 3 | Client intake form (secure link) | `/p/intake/:token` |
| 4 | Intake review | `/clients/:id/intake` |
| 5 | Gap analysis | `/clients/:id/gaps` |
| 6 | Proposal and packages | `/clients/:id/proposal` |
| 7 | Client portal: approve (secure link) | `/p/approve/:token` |
| 8 | Plan and hand-off (+ step OK link `/p/ok/:token`) | `/clients/:id/plan` |
| 9 | Client overview | `/clients/:id/overview` |
| 10 | Service desk | `/desk` |
| 11 | Client request form (phone link) | `/p/request/:token` |
| 12 | Operations | `/clients/:id/ops` |
| 13 | Backup and recovery | `/clients/:id/backup` |
| 14 | Public records requests | `/clients/:id/records` |
| 15 | Incidents | `/clients/:id/incidents` |
| 16 | Library | `/library` |

## How work flows

- Branch from `main` (`feature/<screen>-<thing>`), open a pull request, CI must pass, one review, squash merge.
- Merging to `main` deploys to **dev** automatically. **staging** and **prod** deploy from the Deploy workflow (Run workflow, pick the environment) and need approval in the GitHub environment.
- Database changes are new files in `apps/api/migrations/` (additive, run on API start under an advisory lock).
- Library changes (standards, requirements, tasks, prices) are pull requests to `apps/api/seeds/library/*.json`.

## Commands

| Command | What |
|---|---|
| `npm run typecheck` | TypeScript across all workspaces |
| `npm test` | API tests (needs a seeded database) |
| `npm run db:reset` | Drop, migrate and seed the local database |
| `npm run build` | Build API, worker and web |
| `cd infra && npx cdk synth -c env=dev` | Render the AWS templates |
