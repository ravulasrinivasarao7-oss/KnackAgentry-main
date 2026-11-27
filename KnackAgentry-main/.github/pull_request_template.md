## What and why

<!-- Screen(s) and spec section this change implements, e.g. "Screen 6 Proposal, spec 7.4" -->

## Checks

- [ ] Every write is permission-checked, audited and runs inside `staffRoute`/`portalRoute` (RLS)
- [ ] Stage changes only through `lib/lifecycle.ts`; no hard deletes
- [ ] Prices only from `price_table`; AI text validated (citations, no model-written prices, banned words)
- [ ] Loading, empty, error and no-permission states; keyboard and 44 px controls; works at 390 px
- [ ] Tests added or updated; `npm run typecheck` and `npm test` pass
- [ ] Migrations are additive and safe to run twice
