-- TRX (TRON) payouts. Native TRX only: no tokens, no smart-contract calls.
-- Drafted from the live withdrawals constraints and the live create_withdrawal /
-- admin_update_withdrawal bodies. Apply manually in the Supabase SQL editor.
-- The existing bank-transfer code stays dormant; nothing is deleted here.

-- 1. Allow 'tron' as a withdrawal method -------------------------------------------------

alter table public.withdrawals drop constraint if exists withdrawals_method_check;
alter table public.withdrawals
  add constraint withdrawals_method_check
  check (method = any (array['airtime'::text, 'bank'::text, 'tron'::text]));

-- 2. TRON tables -------------------------------------------------------------------------

create table if not exists public.tron_payout_settings (
  id boolean primary key default true check (id),
  rate_source text not null default 'manual' check (rate_source in ('manual', 'coingecko')),
  manual_ngn_per_trx_micro bigint check (manual_ngn_per_trx_micro is null or manual_ngn_per_trx_micro > 0),
  manual_usd_per_trx_micro bigint check (manual_usd_per_trx_micro is null or manual_usd_per_trx_micro > 0),
  manual_rates_updated_at timestamptz,
  markup_bps integer not null default 0 check (markup_bps between 0 and 5000),
  max_rate_age_minutes integer not null default 15 check (max_rate_age_minutes between 1 and 1440),
  compute_rate_at text not null default 'send' check (compute_rate_at in ('request', 'send')),
  deviation_threshold_bps integer not null default 1000 check (deviation_threshold_bps between 0 and 5000),
  auto_batch_enabled boolean not null default false,
  auto_batch_max_items integer not null default 5 check (auto_batch_max_items between 1 and 25),
  cached_ngn_per_trx_micro bigint,
  cached_usd_per_trx_micro bigint,
  cached_rate_at timestamptz,
  updated_at timestamptz not null default now(),
  updated_by text
);

insert into public.tron_payout_settings (id)
select true
where not exists (select 1 from public.tron_payout_settings where id);

create table if not exists public.tron_payout_wallet (
  id boolean primary key default true check (id),
  network text not null check (network in ('nile', 'mainnet')),
  address text not null,
  encrypted_private_key text not null,
  updated_at timestamptz not null default now(),
  updated_by text
);

create table if not exists public.tron_blocked_addresses (
  address text primary key,
  reason text,
  created_at timestamptz not null default now(),
  created_by text
);

create table if not exists public.tron_payout_items (
  id uuid primary key default gen_random_uuid(),
  withdrawal_id uuid not null unique references public.withdrawals(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  network text not null default 'nile' check (network in ('nile', 'mainnet')),
  address text not null,
  is_new_address boolean not null default true,
  status text not null default 'awaiting_approval'
    check (status in ('awaiting_approval', 'manual_review', 'approved', 'sending', 'sent', 'failed', 'cancelled')),
  review_reason text,
  review_resolved_at timestamptz,
  review_resolved_by text,
  rate_override_approved boolean not null default false,
  estimate_trx_sun bigint not null default 0 check (estimate_trx_sun >= 0),
  quote_ngn_per_trx_micro bigint,
  quote_usd_per_trx_micro bigint,
  quote_rate_source text,
  quote_rate_at timestamptz,
  final_trx_sun bigint check (final_trx_sun is null or final_trx_sun > 0),
  final_ngn_per_trx_micro bigint,
  final_usd_per_trx_micro bigint,
  final_rate_source text,
  final_rate_at timestamptz,
  txid text,
  signed_tx jsonb, -- the exact signed transaction that was broadcast; reused verbatim on retries
  attempt_count integer not null default 0,
  last_error text,
  last_attempt_at timestamptz,
  fee_sun bigint,
  sent_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists tron_payout_items_user_address_idx on public.tron_payout_items (user_id, address);
create index if not exists tron_payout_items_status_idx on public.tron_payout_items (status, created_at);
create unique index if not exists tron_payout_items_txid_key on public.tron_payout_items (txid) where txid is not null;

-- Service-role only: RLS on, no policies.
alter table public.tron_payout_settings enable row level security;
alter table public.tron_payout_wallet enable row level security;
alter table public.tron_blocked_addresses enable row level security;
alter table public.tron_payout_items enable row level security;

-- 3. TRX switch (off by default) ----------------------------------------------------------

update public.app_config
   set withdrawal_rules = withdrawal_rules
       || jsonb_build_object('tronEnabled', coalesce((withdrawal_rules ->> 'tronEnabled')::boolean, false))
 where id = true;

-- 4. Email templates for the new notification events --------------------------------------

-- The live message_templates table has no unique constraint on (event_key, channel), so
-- ON CONFLICT cannot target it. Insert only events that do not exist yet instead.
insert into public.message_templates (event_key, channel, enabled, subject, body)
select v.event_key, v.channel, v.enabled, v.subject, v.body
from (values
  ('withdrawal_tron_new_address', 'email', true, 'Confirm your new TRX payout address',
   'Hi {nickname}, you requested a TRX withdrawal of ₦{amount} to a wallet address we have not paid before. For your security this payout is under review. Reference {reference}. If this was not you, contact support immediately.'),
  ('withdrawal_tron_sent', 'email', true, 'Your TRX payout was sent',
   'Hi {nickname}, {amount} was sent to your TRON wallet. Transaction: {reference}.'),
  ('withdrawal_tron_rejected', 'email', true, 'Your TRX withdrawal was declined',
   'Hi {nickname}, your TRX withdrawal {reference} was declined: {reason}. The amount was returned to your balance.'),
  ('withdrawal_tron_failed', 'email', true, 'Your TRX payout needs attention',
   'Hi {nickname}, we could not complete the TRX payout for {reference}. Our team will review it and try again. No action is needed from you.')
) as v(event_key, channel, enabled, subject, body)
where not exists (
  select 1 from public.message_templates t
  where t.event_key = v.event_key and t.channel = v.channel
);

-- The admin templates screen upserts on (event_key, channel), so make that key unique
-- when the existing rows allow it. Skipped when duplicates are already present.
do $$
begin
  if exists (
    select 1 from public.message_templates group by event_key, channel having count(*) > 1
  ) then
    raise notice 'Skipped unique index on message_templates (event_key, channel): duplicate rows exist.';
  else
    create unique index if not exists message_templates_event_key_channel_key
      on public.message_templates (event_key, channel);
  end if;
end $$;

-- 5. create_withdrawal: accept 'tron' with the bank-style cash rules ----------------------
-- Changes versus the live body:
--   * method 'tron' allowed; gated by withdrawal_rules.tronEnabled (default off)
--   * 'tron' uses minCashNaira / cashFeeNaira and the cash bucket (no promo), like bank
--   * 'tron' destination is validated as a TRON base58 address in p_account_number
--   * onePendingRequestAtATime (live config: true) is enforced across methods
--   * the daily cash cap now covers 'bank' and 'tron' together
--   * a tron_payout_items row is created in the same transaction as the debit

create or replace function public.create_withdrawal(
  p_user_id uuid, p_method text, p_amount numeric, p_network text, p_phone text,
  p_bank_name text, p_account_number text, p_account_name text, p_name_match boolean,
  p_idempotency_key text
) returns jsonb language plpgsql security definer set search_path to 'public' as $function$
declare
  prof public.profiles;
  existing public.withdrawals;
  wr jsonb; qr jsonb;
  v_min numeric; v_fee numeric := 0; v_age integer;
  v_cash numeric; v_promo numeric;
  v_take_promo numeric := 0; v_take_cash numeric := 0;
  v_id uuid := gen_random_uuid();
  v_ref text;
  v_today numeric; v_user_limit numeric; v_cash_cap numeric; v_platform_today numeric;
begin
  if p_method not in ('airtime', 'bank', 'tron') then return jsonb_build_object('error', 'Invalid method'); end if;
  if p_amount is null or p_amount <= 0 or p_amount <> trunc(p_amount) then
    return jsonb_build_object('error', 'Enter a whole-naira amount');
  end if;
  if coalesce(p_idempotency_key, '') = '' then return jsonb_build_object('error', 'Missing idempotency key'); end if;

  select * into existing from public.withdrawals
   where user_id = p_user_id and idempotency_key = p_idempotency_key;
  if found then
    return jsonb_build_object('id', existing.id, 'reference', existing.reference,
                              'status', existing.status, 'idempotent', true);
  end if;

  -- Lock the user row so two requests cannot spend the same balance
  select * into prof from public.profiles where id = p_user_id for update;
  if not found then return jsonb_build_object('error', 'User not found'); end if;
  if prof.status <> 'active' then return jsonb_build_object('error', 'Your account cannot withdraw right now'); end if;

  select withdrawal_rules, qualification_rules into wr, qr from public.app_config where id = true;
  if coalesce((wr->>'paused')::boolean, false) then
    return jsonb_build_object('error', 'Withdrawals are temporarily paused');
  end if;
  if p_method = 'bank' and not coalesce((wr->>'bankEnabled')::boolean, true) then
    return jsonb_build_object('error', 'Bank transfers are temporarily unavailable');
  end if;
  if p_method = 'tron' and not coalesce((wr->>'tronEnabled')::boolean, false) then
    return jsonb_build_object('error', 'TRX withdrawals are temporarily unavailable');
  end if;

  v_min := case when p_method in ('bank', 'tron')
                then coalesce((wr->>'minCashNaira')::numeric, 2000)
                else coalesce((wr->>'minAirtimeNaira')::numeric, 100) end;
  if p_method in ('bank', 'tron') then v_fee := coalesce((wr->>'cashFeeNaira')::numeric, 0); end if;
  v_age := coalesce((wr->>'minAccountAgeDays')::int, 3);

  if p_amount < v_min then
    return jsonb_build_object('error', format('Minimum %s withdrawal is %s', case when p_method = 'tron' then 'TRX' else p_method end, v_min));
  end if;
  if prof.created_at > now() - make_interval(days => v_age) then
    return jsonb_build_object('error', format('Accounts must be at least %s days old to withdraw', v_age));
  end if;
  if coalesce((wr->>'requireEmailVerified')::boolean, true) and not prof.email_verified then
    return jsonb_build_object('error', 'Verify your email address before withdrawing');
  end if;
  if coalesce((wr->>'requirePhoneVerified')::boolean, false) and not prof.phone_verified then
    return jsonb_build_object('error', 'Verify your phone number before withdrawing');
  end if;

  if coalesce((wr->>'onePendingRequestAtATime')::boolean, true) then
    if exists (select 1 from public.withdrawals
                where user_id = p_user_id
                  and status in ('pending', 'approved', 'processing', 'on_hold')) then
      return jsonb_build_object('error', 'You already have a pending withdrawal');
    end if;
  elsif exists (select 1 from public.withdrawals
                 where user_id = p_user_id and method = p_method
                   and status in ('pending', 'approved', 'processing', 'on_hold')) then
    return jsonb_build_object('error', format('You already have a pending %s withdrawal', p_method));
  end if;

  if p_method = 'airtime' then
    if coalesce(p_phone, '') = '' or coalesce(p_network, '') = '' then
      return jsonb_build_object('error', 'Network and phone number are required');
    end if;
  elsif p_method = 'tron' then
    if coalesce(p_account_number, '') !~ '^T[1-9A-HJ-NP-Za-km-z]{33}$' then
      return jsonb_build_object('error', 'Enter a valid TRON (TRX) wallet address');
    end if;
  else
    if p_account_number is null or p_account_number !~ '^[0-9]{10}$'
       or coalesce(p_account_name, '') = '' or coalesce(p_bank_name, '') = '' then
      return jsonb_build_object('error', 'A verified 10-digit bank account is required');
    end if;
    if not coalesce(p_name_match, false) then
      return jsonb_build_object('error', 'Confirm that the account name matches yours');
    end if;
  end if;

  -- Daily limits (optional settings)
  v_user_limit := nullif((wr->>'perUserDailyLimitNaira'), '')::numeric;
  if v_user_limit is not null then
    select coalesce(sum(amount_naira), 0) into v_today from public.withdrawals
     where user_id = p_user_id and status <> 'rejected'
       and created_at >= date_trunc('day', now() at time zone 'Africa/Lagos') at time zone 'Africa/Lagos';
    if v_today + p_amount > v_user_limit then
      return jsonb_build_object('error', 'Daily withdrawal limit reached');
    end if;
  end if;
  v_cash_cap := nullif((wr->>'dailyCashCapNaira'), '')::numeric;
  if p_method in ('bank', 'tron') and v_cash_cap is not null then
    select coalesce(sum(amount_naira), 0) into v_platform_today from public.withdrawals
     where method in ('bank', 'tron') and status <> 'rejected'
       and created_at >= date_trunc('day', now() at time zone 'Africa/Lagos') at time zone 'Africa/Lagos';
    if v_platform_today + p_amount > v_cash_cap then
      return jsonb_build_object('error', 'Cash payouts have reached today''s limit. Try again tomorrow');
    end if;
  end if;

  -- Work out which buckets pay for this withdrawal
  v_cash  := public.wallet_available(p_user_id, 'cash');
  v_promo := public.wallet_available(p_user_id, 'promo');
  if p_method in ('bank', 'tron') then
    v_take_cash := p_amount + v_fee;
  else
    v_take_promo := least(v_promo, p_amount);
    v_take_cash := p_amount - v_take_promo;
  end if;
  if v_take_cash > v_cash then
    return jsonb_build_object('error', 'Insufficient withdrawable balance');
  end if;

  -- Qualification is required whenever any cash-bucket money is used
  if v_take_cash > 0 and coalesce((qr->>'withdrawalRequiresQualification')::boolean, true)
     and not public.is_user_qualified(p_user_id) then
    return jsonb_build_object('error', 'Not qualified yet: complete this week''s qualification to withdraw');
  end if;

  v_ref := 'FBT-' || upper(substr(replace(v_id::text, '-', ''), 1, 8));

  insert into public.withdrawals (
    id, reference, user_id, method, amount_naira, fee_naira, status, network, phone,
    bank_name, account_number, account_name, name_match, source_breakdown, idempotency_key
  ) values (
    v_id, v_ref, p_user_id, p_method, p_amount, v_fee, 'pending', p_network, p_phone,
    p_bank_name, p_account_number, p_account_name,
    case when p_method = 'tron' then false else p_name_match end,
    jsonb_build_object('cash', v_take_cash, 'promo', v_take_promo), p_idempotency_key
  );

  if p_method = 'tron' then
    insert into public.tron_payout_items (withdrawal_id, user_id, address)
    select v_id, p_user_id, p_account_number
    where not exists (select 1 from public.tron_payout_items where withdrawal_id = v_id);
  end if;

  if v_take_cash > 0 then
    insert into public.wallet_ledger (user_id, amount_naira, type, source_reference, status, available_at, note, bucket)
    values (p_user_id, -v_take_cash, 'withdrawal', 'withdrawal:' || v_id || ':cash', 'available', now(),
            'Withdrawal ' || v_ref, 'cash');
  end if;
  if v_take_promo > 0 then
    insert into public.wallet_ledger (user_id, amount_naira, type, source_reference, status, available_at, note, bucket)
    values (p_user_id, -v_take_promo, 'withdrawal', 'withdrawal:' || v_id || ':promo', 'available', now(),
            'Withdrawal ' || v_ref, 'promo');
  end if;

  return jsonb_build_object('id', v_id, 'reference', v_ref, 'status', 'pending', 'fee', v_fee);
end;
$function$;
