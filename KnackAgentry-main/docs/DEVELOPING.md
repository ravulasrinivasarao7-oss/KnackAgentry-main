# Developing KnackAgentry

KnackAgentry is built from the **KnackHook Assist build spec v3.1** ([docs/build-spec-v3.1.txt](build-spec-v3.1.txt), original [.docx](2026-11-25_KnackHook_Assist_Build_Spec_v3.1.docx)) and the **v3.1 design pages** ([docs/design/](design/)). The product was renamed: use "KnackAgentry" in all UI text; the company is still KnackHook.

## Layout

| Path | What |
|---|---|
| `apps/api` | Fastify + zod API (`/v1`), PostgreSQL via `pg`. One route module per screen in `src/routes/` |
| `apps/api/migrations` | SQL migrations, applied in order by `npm run db:migrate` |
| `apps/api/seeds` | `library/*.json` (versioned reference data), `sample-ids.ts` (fixed sample IDs), `NN_*.sql` per-screen sample data |
| `apps/web` | React + Vite + React Router + TanStack Query. Staff pages in `src/pages/`, client link pages in `src/portal/` |
| `apps/worker` | Outbox relay and SQS job consumers (mail, scan, ai, reminders) |
| `packages/shared` | Stage machine, permission table, link constants (used by API and web) |
| `packages/ui` | Design tokens (mirrored as CSS variables in `apps/web/src/styles.css`) |
| `infra` | AWS CDK app (VPC, RDS PostgreSQL, ECS Fargate, SQS, S3 + CloudFront, Cognito, WAF) |
| `.github/workflows` | CI (typecheck, test against Postgres, build, cdk synth) and deploy (OIDC to AWS) |

## Local setup

```bash
npm ci
cp .env.example apps/api/.env      # DATABASE_URL points at a local Postgres
npm run db:reset                   # drop, migrate, seed library + sample data
npm run dev:api                    # http://localhost:3000  (OpenAPI UI at /docs)
npm run dev:web                    # http://localhost:5173  (proxies /v1 to the API)
```

Locally `AUTH_MODE=dev`: the API takes the staff user from the `X-Dev-User` header and the web app shows a "Signed in as (dev)" picker at the bottom of the side menu. `AI_MODE=stub` returns deterministic AI text with valid citations and makes no Claude calls.

## Rules every change follows

1. **Isolation (spec 8.1).** Every client-data table has `organization_id NOT NULL` and row-level security. All API code that touches client data runs inside `staffRoute(...)` or `portalRoute(...)` (`apps/api/src/lib/route.ts`), which open a transaction as role `knack_app` with `app.user_id`, `app.role`, `app.org_id` set. A row the caller cannot see simply does not come back, so return `notFound()` (404). Never use `systemQuery` for client data.
2. **Stage changes only in `lib/lifecycle.ts`** via `transition(db, ctx, orgId, to, { reason })`. It checks the gate and writes audit and outbox rows.
3. **Every write is audited**: `audit(db, ctx, orgId, action, entity, id, before, after)`. Events for other systems go through `emit(db, orgId, type, payload)` (transactional outbox). Emails go through `queueMail(...)`.
4. **Nothing is hard-deleted.** `knack_app` has no DELETE grant. Use status columns (`archived_at`, `revoked_at`, `active = false`).
5. **Permissions** come from the one table in `packages/shared/src/permissions.ts`. Pick the closest permission for each route; deny by default.
6. **Rules decide, AI explains, people approve.** Status, severity, prices and dates come from code. AI text goes through `lib/ai.ts` (citation validator, model-written price rejection, banned words, computed confidence). Prices come only from `price_table` with `checked_on` dates.
7. **Errors** are `ApiError` (problem+json with a stable `code`). Validation is zod on `params`, `querystring`, `body`.
8. **Lists** use cursor pagination (`?cursor=&limit=`) when they can grow.
9. **POST handlers are safe to run twice** (Idempotency-Key is handled in `staffRoute`).

## Web conventions

- Port each screen from `docs/design/<Screen>.html`: the markup is the template, and the `renderVals()` block at the bottom shows the data shape and interactions. Replace the sample data with API data.
- Use the classes in `styles.css` and the components in `src/components/ui.tsx` (`Chip`, `RuleChip`, `Evidence`, `Kpi`, `Segmented`, `PageHead`, `Empty`, `Loading`, `ErrorState`, `money`, `shortDate`). Colors only from the CSS variables.
- Client screens receive `clientId` and are wrapped in the stage bar by the router. Client-link pages wrap their content in `<PortalGate kind="...">`, which handles invalid, expired and email-code states.
- Every screen has loading, empty, error and no-permission states. Empty states never show fake numbers.
- WCAG 2.1 AA: real `<button>`/`<a>`, labels on inputs, 44 px controls (48 px on phone forms), visible focus, never colour alone.
- Layout matches the 1440 px design and stacks cleanly at 390 px (use `auto-fit`/`minmax` grids and `.table` scroll boxes).

## Sample data

`seeds/sample-ids.ts` fixes the IDs of 9 organizations and 5 staff. Per-screen seed files (`seeds/NN_<screen>.sql`) insert sample rows for those orgs using the literal UUIDs. Organizations marked "(sample)" are fictional; Northeast PDA is the model case. Do not put real personal data in seeds.

## Tests

`npm test -w @kh/api` runs vitest against `DATABASE_URL` (CI uses a Postgres service). The isolation test calls every client-scoped GET with a technician assigned to one client and expects 404 for another client's IDs.
