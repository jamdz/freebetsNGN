create extension if not exists pgcrypto with schema extensions;

create table if not exists public.spin_events (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  status text not null default 'draft' check (status in ('draft','scheduled','live','ended','cap_reached')),
  is_active boolean not null default false,
  starts_at timestamptz not null,
  ends_at timestamptz,
  spins_per_user integer not null default 1 check (spins_per_user >= 1),
  eligibility text not null default 'qualified' check (eligibility in ('all','qualified')),
  winners_target integer not null check (winners_target >= 3),
  fixed_prizes jsonb not null default '[0, 0, 0]'::jsonb,
  random_min numeric not null default 100,
  random_max numeric not null default 1000,
  win_chance numeric not null default 0.02 check (win_chance >= 0 and win_chance <= 1),
  cap_naira numeric not null check (cap_naira > 0),
  awarded_naira numeric not null default 0,
  winners_count integer not null default 0,
  spins_count integer not null default 0,
  notify_email boolean not null default true,
  created_at timestamptz not null default now(),
  check (random_min <= random_max)
);

create table if not exists public.spin_results (
  id uuid primary key default gen_random_uuid(),
  event_id uuid not null references public.spin_events(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  spin_index integer not null default 1,
  outcome text not null check (outcome in ('win','try_again')),
  amount_naira numeric not null default 0,
  winner_number integer,
  created_at timestamptz not null default now(),
  unique (event_id, user_id, spin_index)
);

alter table public.spin_events enable row level security;
alter table public.spin_results enable row level security;

do $$
begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'spin_results' and policyname = 'spin_results_own') then
    create policy spin_results_own on public.spin_results for select using (user_id = (select auth.uid()));
  end if;
end $$;

create or replace function public.check_spin_event_cap()
returns trigger
language plpgsql
as $function$
declare fixed_sum numeric;
begin
  if jsonb_typeof(new.fixed_prizes) <> 'array' or jsonb_array_length(new.fixed_prizes) <> 3 then
    raise exception 'fixed_prizes must be an array of exactly 3 amounts';
  end if;
  select coalesce(sum(t.value::numeric), 0) into fixed_sum
  from jsonb_array_elements_text(new.fixed_prizes) as t(value);
  if fixed_sum + (new.winners_target - 3) * new.random_max > new.cap_naira then
    raise exception 'worst-case payout (%) exceeds the cap (%)',
      fixed_sum + (new.winners_target - 3) * new.random_max, new.cap_naira;
  end if;
  return new;
end;
$function$;

drop trigger if exists spin_events_cap_check on public.spin_events;
create trigger spin_events_cap_check
  before insert or update of fixed_prizes, winners_target, random_max, cap_naira
  on public.spin_events
  for each row execute function public.check_spin_event_cap();

create or replace function public.is_user_qualified(p_user_id uuid)
returns boolean
language sql
stable security definer
set search_path to 'public'
as $function$
  select coalesce(bool_or(g.qualification_waived or coalesce(q.qualified, false)), false)
  from (select * from public.gameweeks where starts_at <= now() order by starts_at desc limit 2) g
  left join public.weekly_qualification q
    on q.gameweek_id = g.id and q.user_id = p_user_id;
$function$;

create or replace function public.spin_tick()
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare v_live integer; v_ended integer;
begin
  update public.spin_events set status = 'live'
   where is_active and status = 'scheduled' and starts_at <= now()
     and (ends_at is null or ends_at > now());
  get diagnostics v_live = row_count;
  update public.spin_events set status = 'ended'
   where status in ('live', 'scheduled') and ends_at is not null and ends_at <= now();
  get diagnostics v_ended = row_count;
  return jsonb_build_object('went_live', v_live, 'ended', v_ended);
end;
$function$;

create or replace function public.spin_user(p_event_id uuid, p_user_id uuid)
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'extensions'
as $function$
declare
  e public.spin_events; prof public.profiles;
  v_used integer; v_roll numeric; v_roll2 numeric;
  v_win boolean := false; v_amount numeric := 0; v_winner integer;
  v_rid uuid := gen_random_uuid();
  v_next numeric; v_steps integer; v_status text;
begin
  select * into e from public.spin_events where id = p_event_id for update;
  if not found then return jsonb_build_object('error', 'Event not found'); end if;
  if not e.is_active then return jsonb_build_object('error', 'Spin is not active'); end if;
  if e.starts_at > now() then return jsonb_build_object('error', 'The event has not started yet'); end if;
  if e.ends_at is not null and e.ends_at <= now() then
    update public.spin_events set status = 'ended' where id = e.id;
    return jsonb_build_object('error', 'The event has ended');
  end if;
  if e.status in ('ended', 'cap_reached') then
    return jsonb_build_object('error', case when e.status = 'cap_reached'
           then 'Prize cap reached' else 'The event has ended' end);
  end if;
  if e.status = 'draft' then return jsonb_build_object('error', 'Spin is not active'); end if;
  if e.status = 'scheduled' then
    update public.spin_events set status = 'live' where id = e.id;
  end if;

  select * into prof from public.profiles where id = p_user_id;
  if not found or prof.status <> 'active' then return jsonb_build_object('error', 'Your account cannot spin right now'); end if;
  if e.eligibility = 'qualified' and not public.is_user_qualified(p_user_id) then
    return jsonb_build_object('error', 'Not eligible: complete qualification');
  end if;

  select count(*)::int into v_used from public.spin_results where event_id = e.id and user_id = p_user_id;
  if v_used >= e.spins_per_user then return jsonb_build_object('error', 'Already spun'); end if;

  if e.winners_count >= e.winners_target then
    update public.spin_events set status = 'cap_reached' where id = e.id;
    return jsonb_build_object('error', 'Prize cap reached');
  end if;

  -- Secure random numbers in [0, 1)
  v_roll  := (('x' || encode(gen_random_bytes(4), 'hex'))::bit(32)::bigint)::numeric / 4294967296;
  v_roll2 := (('x' || encode(gen_random_bytes(4), 'hex'))::bit(32)::bigint)::numeric / 4294967296;

  if v_roll < e.win_chance then
    v_winner := e.winners_count + 1;
    if v_winner <= 3 then
      v_amount := (e.fixed_prizes->>(v_winner - 1))::numeric;
    else
      v_steps := floor((e.random_max - e.random_min) / 10)::int + 1;
      v_amount := e.random_min + 10 * floor(v_roll2 * v_steps);
    end if;
    if e.awarded_naira + v_amount > e.cap_naira then
      v_amount := e.random_min;
    end if;
    if v_amount > 0 and e.awarded_naira + v_amount <= e.cap_naira then
      v_win := true;
    end if;
  end if;

  insert into public.spin_results (id, event_id, user_id, spin_index, outcome, amount_naira, winner_number)
  values (v_rid, e.id, p_user_id, v_used + 1,
          case when v_win then 'win' else 'try_again' end,
          case when v_win then v_amount else 0 end,
          case when v_win then v_winner else null end);

  if v_win then
    insert into public.wallet_ledger (user_id, amount_naira, type, source_reference, status, available_at, note, bucket)
    values (p_user_id, v_amount, 'spin', 'spin:' || v_rid, 'available', now(), 'Spin the wheel: ' || e.name, 'cash');
    update public.spin_events
       set winners_count = winners_count + 1, awarded_naira = awarded_naira + v_amount, spins_count = spins_count + 1
     where id = e.id returning * into e;
  else
    update public.spin_events set spins_count = spins_count + 1 where id = e.id returning * into e;
  end if;

  -- End automatically when no further prize can be paid, so nothing is left outstanding
  v_next := case when e.winners_count < 3 then (e.fixed_prizes->>(e.winners_count))::numeric else e.random_min end;
  if e.winners_count >= e.winners_target or e.awarded_naira + v_next > e.cap_naira then
    update public.spin_events set status = 'cap_reached' where id = e.id;
  end if;
  select status into v_status from public.spin_events where id = e.id;

  return jsonb_build_object('outcome', case when v_win then 'win' else 'try_again' end,
                            'amount_naira', case when v_win then v_amount else 0 end,
                            'winner_number', v_winner, 'event_status', v_status, 'user_id', p_user_id,
                            'notify_email', e.notify_email);
end;
$function$;

revoke all on function public.spin_user(uuid, uuid) from public, anon, authenticated;
revoke all on function public.spin_tick() from public, anon, authenticated;
grant execute on function public.spin_user(uuid, uuid) to service_role;
grant execute on function public.spin_tick() to service_role;
