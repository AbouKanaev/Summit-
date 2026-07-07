-- The scan-quota RPCs must be callable ONLY by the service role (from the
-- analyze Edge Function). Supabase grants EXECUTE to anon/authenticated by
-- default, so `revoke ... from public` is not enough — revoke explicitly.
-- Otherwise a client could call release_scan_slot to bypass its own rate limit,
-- or claim_scan_slot to burn another user's quota.
revoke all on function public.claim_scan_slot(uuid, integer, integer) from anon, authenticated;
revoke all on function public.release_scan_slot(uuid) from anon, authenticated;
