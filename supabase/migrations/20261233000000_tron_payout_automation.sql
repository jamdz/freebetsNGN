-- Automatic TRX payout batches: circuit breaker pause state, single-run lock and batch log.
-- Idempotent. Apply manually in the Supabase SQL editor after
-- 20261232000000_tron_manual_queue_emails.sql. Nothing runs automatically.
--
-- Defaults stay safe: automation_enabled is false and paused is true from the earlier
-- migrations, so the automatic lane does nothing until an admin switches it on explicitly.

-- 1. tron_payout_settings: why payouts were paused (manual kill switch or circuit breaker) --

alter table public.tron_payout_settings add column if not exists paused_reason text;
alter table public.tron_payout_settings add column if not exists paused_at timestamptz;
alter table public.tron_payout_settings add column if not exists paused_by text;

-- 2. tron_payout_lock: single row that makes overlapping cron/admin runs impossible ---------
-- The runner claims it with a conditional UPDATE (locked_at IS NULL, or a stale lock).

create table if not exists public.tron_payout_lock (
  id boolean primary key default true check (id),
  locked_at timestamptz,
  locked_by text,
  updated_at timestamptz not null default now()
);

insert into public.tron_payout_lock (id) values (true) on conflict (id) do nothing;

-- 3. tron_payout_batches: one row per automatic run (the batch log) ------------------------

create table if not exists public.tron_payout_batches (
  id uuid primary key default gen_random_uuid(),
  network text not null check (network in ('nile', 'mainnet')),
  trigger text not null default 'cron' check (trigger in ('cron', 'admin')),
  actor text,
  started_at timestamptz not null default now(),
  finished_at timestamptz,
  items integer not null default 0 check (items >= 0),
  sent integer not null default 0 check (sent >= 0),
  processing integer not null default 0 check (processing >= 0),
  failed integer not null default 0 check (failed >= 0),
  held_for_review integer not null default 0 check (held_for_review >= 0),
  total_trx_sun bigint not null default 0 check (total_trx_sun >= 0),
  remaining_balance_sun bigint check (remaining_balance_sun is null or remaining_balance_sun >= 0),
  breaker_tripped boolean not null default false,
  breaker_reason text,
  note text
);

create index if not exists tron_payout_batches_started_idx on public.tron_payout_batches (started_at desc);

-- 4. Service-role only: RLS on, no policies, no anon/authenticated grants ------------------

alter table public.tron_payout_lock enable row level security;
alter table public.tron_payout_batches enable row level security;

revoke all on table public.tron_payout_lock from public, anon, authenticated;
revoke all on table public.tron_payout_batches from public, anon, authenticated;

grant select, insert, update, delete on table public.tron_payout_lock to service_role;
grant select, insert, update, delete on table public.tron_payout_batches to service_role;
