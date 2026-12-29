## Phase / scope

<!-- e.g. Phase 1: Auth and groups. Link the approved design docs. -->

- HLD: `docs/design/phase-N-hld.md`
- LLD: `docs/design/phase-N-lld.md`

## What changed (plain language)

## Design conformance

- [ ] Code matches the approved LLD (or the HLD/LLD were updated and re-approved)
- [ ] `docs/design/overall-hld.md` and `overall-lld.md` updated
- [ ] ADRs added/updated: <!-- list -->

## Money / consistency checklist

- [ ] No float math on money; amounts are integer minor units (bigint in domain)
- [ ] No request path writes to both PostgreSQL and MongoDB (cross-store only via the outbox)
- [ ] Every new group route is covered by a non-member-denied test (no IDOR)
- [ ] New mutating money endpoints require `Idempotency-Key`

## Evidence

- [ ] `npm run lint` clean
- [ ] `npm run typecheck` clean
- [ ] `npm test` green (paste counts)
- [ ] Perf/EXPLAIN evidence attached where relevant

## Security

- [ ] No secrets committed; new env vars added to `.env.example`
- [ ] New inputs validated with Zod at the boundary

## Metrics recorded in `docs/metrics.md` (real numbers only)
