-- TRX payout wallet vault, payout controls and FX rate log.
-- Idempotent. Apply manually in the Supabase SQL editor after
-- 20261230000000_tron_payouts_service_role_only.sql. Nothing runs automatically.
--
-- Safe defaults: payout mode stays manual, automation stays off and the kill switch
-- (paused) is ON for every row, including upgraded installs. An admin must explicitly
-- resume payouts from TRX Payouts after reviewing the wallet, limits and rate.

-- 1. tron_payout_wallet: single-row encrypted vault ----------------------------------------

create table if not exists public.tron_payout_wallet (
  id boolean primary key default true check (id),
  address text not null,
  key_ciphertext text not null check (key_ciphertext <> ''),
  key_version integer not null default 1,
  fingerprint text not null,
  network text not null check (network in ('nile', 'mainnet')),
  updated_by text,
  updated_at timestamptz not null default now()
);

alter table public.tron_payout_wallet add column if not exists key_ciphertext text;
alter table public.tron_payout_wallet add column if not exists key_version integer not null default 1;
alter table public.tron_payout_wallet add column if not exists fingerprint text;
alter table public.tron_payout_wallet alter column updated_at set default now();

-- The previous ciphertext used a fixed AAD and hex-or-base64 key parsing. The hardened vault
-- uses AAD = row id and a base64-only WALLET_ENCRYPTION_KEY, so old ciphertexts cannot be
-- opened. Clear them (and the legacy column) and let the admin re-enter the key.
do $$
begin
  if exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'tron_payout_wallet' and column_name = 'encrypted_private_key'
  ) then
    delete from public.tron_payout_wallet;
    alter table public.tron_payout_wallet drop column encrypted_private_key;
  end if;
end $$;

delete from public.tron_payout_wallet where key_ciphertext is null or key_ciphertext = '' or fingerprint is null;
alter table public.tron_payout_wallet alter column key_ciphertext set not null;
alter table public.tron_payout_wallet alter column fingerprint set not null;
alter table public.tron_payout_wallet drop constraint if exists tron_payout_wallet_key_version_check;
alter table public.tron_payout_wallet add constraint tron_payout_wallet_key_version_check check (key_version >= 1);

-- 2. tron_payout_settings: mode, kill switch, limits and rate source -----------------------

create table if not exists public.tron_payout_settings (
  id boolean primary key default true check (id)
);

alter table public.tron_payout_settings add column if not exists mode text not null default 'manual' check (mode in ('manual', 'automatic'));
alter table public.tron_payout_settings add column if not exists paused boolean not null default true;
alter table public.tron_payout_settings add column if not exists automation_enabled boolean not null default false;
alter table public.tron_payout_settings add column if not exists max_per_withdrawal_ngn bigint check (max_per_withdrawal_ngn is null or max_per_withdrawal_ngn > 0);
alter table public.tron_payout_settings add column if not exists per_user_daily_ngn bigint check (per_user_daily_ngn is null or per_user_daily_ngn > 0);
alter table public.tron_payout_settings add column if not exists global_daily_ngn bigint check (global_daily_ngn is null or global_daily_ngn > 0);
alter table public.tron_payout_settings add column if not exists batch_max_items integer not null default 5 check (batch_max_items between 1 and 100);
alter table public.tron_payout_settings add column if not exists fee_buffer_sun bigint not null default 1500000 check (fee_buffer_sun >= 0);
alter table public.tron_payout_settings add column if not exists low_trx_alert_sun bigint not null default 10000000 check (low_trx_alert_sun >= 0);
alter table public.tron_payout_settings add column if not exists review_threshold_ngn bigint check (review_threshold_ngn is null or review_threshold_ngn >= 0);
alter table public.tron_payout_settings add column if not exists deviation_pct numeric(6, 2) not null default 10 check (deviation_pct between 0 and 100);
alter table public.tron_payout_settings add column if not exists rate_mode text not null default 'manual' check (rate_mode in ('manual', 'api'));
alter table public.tron_payout_settings add column if not exists manual_trx_usd_micro bigint check (manual_trx_usd_micro is null or manual_trx_usd_micro > 0);
alter table public.tron_payout_settings add column if not exists manual_ngn_per_usd_micro bigint check (manual_ngn_per_usd_micro is null or manual_ngn_per_usd_micro > 0);
alter table public.tron_payout_settings add column if not exists markup_pct numeric(6, 2) not null default 0 check (markup_pct between 0 and 50);
alter table public.tron_payout_settings add column if not exists rate_max_age_minutes integer not null default 15 check (rate_max_age_minutes between 1 and 1440);
alter table public.tron_payout_settings add column if not exists explorer_base text;
alter table public.tron_payout_settings add column if not exists updated_at timestamptz not null default now();
alter table public.tron_payout_settings add column if not exists updated_by text;

-- Carry over what maps cleanly from the previous settings shape, then drop the old columns.
do $$
declare
  legacy record;
begin
  if exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'tron_payout_settings' and column_name = 'rate_source'
  ) then
    select * into legacy from public.tron_payout_settings where id;
    if found then
      update public.tron_payout_settings set
        paused = coalesce((select paused from public.tron_payout_settings where id), true),
        batch_max_items = least(100, greatest(1, coalesce(legacy.auto_batch_max_items, 5))),
        deviation_pct = least(100, greatest(0, coalesce(legacy.deviation_threshold_bps, 1000) / 100.0)),
        markup_pct = least(50, greatest(0, coalesce(legacy.markup_bps, 0) / 100.0)),
        rate_max_age_minutes = least(1440, greatest(1, coalesce(legacy.max_rate_age_minutes, 15))),
        rate_mode = case when legacy.rate_source = 'coingecko' then 'api' else 'manual' end,
        manual_trx_usd_micro = case
          when legacy.manual_usd_per_trx_micro is not null and legacy.manual_usd_per_trx_micro > 0 then legacy.manual_usd_per_trx_micro
          else manual_trx_usd_micro end,
        manual_ngn_per_usd_micro = case
          when legacy.manual_usd_per_trx_micro is not null and legacy.manual_usd_per_trx_micro > 0
           and legacy.manual_ngn_per_trx_micro is not null and legacy.manual_ngn_per_trx_micro > 0
          then round(legacy.manual_ngn_per_trx_micro::numeric * 1000000 / legacy.manual_usd_per_trx_micro)::bigint
          else manual_ngn_per_usd_micro end
      where id;
    end if;
    alter table public.tron_payout_settings
      drop column if exists rate_source,
      drop column if exists manual_ngn_per_trx_micro,
      drop column if exists manual_usd_per_trx_micro,
      drop column if exists manual_rates_updated_at,
      drop column if exists markup_bps,
      drop column if exists compute_rate_at,
      drop column if exists deviation_threshold_bps,
      drop column if exists auto_batch_enabled,
      drop column if exists auto_batch_max_items,
      drop column if exists cached_ngn_per_trx_micro,
      drop column if exists cached_usd_per_trx_micro,
      drop column if exists cached_rate_at;
  end if;
end $$;

insert into public.tron_payout_settings (id) values (true) on conflict (id) do nothing;

-- 3. fx_rate_log: append-only FX snapshots used by API rate mode ---------------------------

create table if not exists public.fx_rate_log (
  id bigint generated always as identity primary key,
  source text not null default 'api' check (source in ('manual', 'api')),
  trx_usd_micro bigint not null check (trx_usd_micro > 0),
  ngn_per_usd_micro bigint not null check (ngn_per_usd_micro > 0),
  fetched_at timestamptz not null default now(),
  created_by text
);

create index if not exists fx_rate_log_source_fetched_idx on public.fx_rate_log (source, fetched_at desc);

-- 4. Service-role only: RLS on, no policies, no anon/authenticated grants ------------------

alter table public.tron_payout_wallet enable row level security;
alter table public.tron_payout_settings enable row level security;
alter table public.fx_rate_log enable row level security;

revoke all on table public.tron_payout_wallet from public, anon, authenticated;
revoke all on table public.tron_payout_settings from public, anon, authenticated;
revoke all on table public.fx_rate_log from public, anon, authenticated;

grant select, insert, update, delete on table public.tron_payout_wallet to service_role;
grant select, insert, update, delete on table public.tron_payout_settings to service_role;
grant select, insert, update, delete on table public.fx_rate_log to service_role;
