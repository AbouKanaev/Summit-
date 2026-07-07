# Glowth — backend (Supabase)

Source of truth for the database schema and Edge Functions. Project ref: `knffwcnlwphwdzdpvmmf` (region eu-central-1).

## Phase 1 (this change) — credible scoring + rate limiting

**Migration** `migrations/20260707120000_glowth_phase1_scoring_quota.sql`
- `scans.quality_score` (0–100), `scans.score_change_reasons` (jsonb), `scans.tip_of_week` (text)
- index `scans_user_created_idx` for fast "most recent scan" lookups
- `scan_quota` ledger + `claim_scan_slot` / `release_scan_slot` RPCs (atomic per-user quota, advisory-locked)

**Function** `functions/analyze` (v3)
- **Delta scoring**: the previous good-quality selfie is sent to Claude alongside the new one; scoring is relative so lighting/angle differences are cancelled out.
- **Graded quality**: `quality_score` stored per scan; weak-but-usable photos are assessed, sub-floor photos refused.
- **Change explanations**: `score_change_reasons` per criterion tells the user *why* a number moved.
- **Rate limiting**: `claim_scan_slot` runs before any Anthropic call (6 scans/day, 20s cooldown — abuse protection, not the freemium plan limit).
- **Fixes**: inserts the normalized path (not the raw input), stores `tip_of_week` and `quality_score`.

## Applying

Via Supabase MCP (needs approval): `apply_migration` then `deploy_edge_function` (name `analyze`, files `index.ts` + `prompt.ts` + `merge.ts`, `verify_jwt: true`).

Via CLI: `supabase db push` then `supabase functions deploy analyze`.

Required function secret: `ANTHROPIC_API_KEY` (plus the auto-injected `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`).

## Still to verify (were pending MCP approval)
- Confirm `delete-account` purges the `selfies` storage objects, not just DB rows.
- Run security + performance advisors after the migration.
