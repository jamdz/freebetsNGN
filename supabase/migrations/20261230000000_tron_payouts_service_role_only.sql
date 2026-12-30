-- TRX payout tables: service_role only.
-- 20261229000000_tron_payouts.sql enables RLS with no policies on these tables, but new
-- tables in public inherit the project's default table privileges for anon and authenticated.
-- Remove those grants so the payout wallet (encrypted private key), payout items, settings
-- and blocklist can only be read or written by the server (service_role). Idempotent.
-- Apply manually in the Supabase SQL editor after 20261229000000_tron_payouts.sql.

alter table public.tron_payout_settings   enable row level security;
alter table public.tron_payout_wallet     enable row level security;
alter table public.tron_blocked_addresses enable row level security;
alter table public.tron_payout_items      enable row level security;

revoke all on table public.tron_payout_settings   from public, anon, authenticated;
revoke all on table public.tron_payout_wallet     from public, anon, authenticated;
revoke all on table public.tron_blocked_addresses from public, anon, authenticated;
revoke all on table public.tron_payout_items      from public, anon, authenticated;

grant select, insert, update, delete on table public.tron_payout_settings   to service_role;
grant select, insert, update, delete on table public.tron_payout_wallet     to service_role;
grant select, insert, update, delete on table public.tron_blocked_addresses to service_role;
grant select, insert, update, delete on table public.tron_payout_items      to service_role;
