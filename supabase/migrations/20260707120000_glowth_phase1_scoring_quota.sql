-- Glowth — Phase 1 backend: credible scoring + scan rate limiting.
-- Adds graded quality, per-criterion change explanations, stored weekly tip,
-- and an atomic per-user scan quota to protect the Anthropic bill from abuse.

-- 1. Scan columns -----------------------------------------------------------
alter table public.scans
  add column if not exists quality_score integer check (quality_score >= 0 and quality_score <= 100),
  add column if not exists score_change_reasons jsonb not null default '{}'::jsonb,
  add column if not exists tip_of_week text;

-- Fast lookup of a user's most recent scan (reference image + anchor score).
create index if not exists scans_user_created_idx on public.scans (user_id, created_at desc);

-- 2. Scan quota ledger ------------------------------------------------------
create table if not exists public.scan_quota (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  requested_at timestamptz not null default now()
);
create index if not exists scan_quota_user_time_idx on public.scan_quota (user_id, requested_at desc);

-- RLS on with no policies: only the service role (which bypasses RLS) can touch
-- this ledger. Clients must never read or write it directly.
alter table public.scan_quota enable row level security;

-- 3. Atomic claim / release -------------------------------------------------
-- claim_scan_slot serializes per user via a transaction-level advisory lock so
-- two concurrent requests can't both pass the count check. Raises on limit hit.
create or replace function public.claim_scan_slot(
  p_user_id uuid,
  p_max_per_day integer,
  p_min_interval_seconds integer
) returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_count integer;
  v_last timestamptz;
  v_id uuid;
begin
  perform pg_advisory_xact_lock(hashtextextended(p_user_id::text, 0));

  select count(*), max(requested_at) into v_count, v_last
    from public.scan_quota
    where user_id = p_user_id and requested_at > now() - interval '24 hours';

  if v_count >= p_max_per_day then
    raise exception 'rate_limited_daily' using errcode = 'P0001';
  end if;
  if v_last is not null and v_last > now() - make_interval(secs => p_min_interval_seconds) then
    raise exception 'rate_limited_cooldown' using errcode = 'P0001';
  end if;

  insert into public.scan_quota (user_id) values (p_user_id) returning id into v_id;
  return v_id;
end;
$$;

create or replace function public.release_scan_slot(p_slot_id uuid)
returns void
language sql
security definer
set search_path = public
as $$
  delete from public.scan_quota where id = p_slot_id;
$$;

-- Only the service role may invoke these; never expose to client roles.
revoke all on function public.claim_scan_slot(uuid, integer, integer) from public;
revoke all on function public.release_scan_slot(uuid) from public;
grant execute on function public.claim_scan_slot(uuid, integer, integer) to service_role;
grant execute on function public.release_scan_slot(uuid) to service_role;
