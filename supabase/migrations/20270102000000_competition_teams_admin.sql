-- Competition codes and team short names for the admin competitions section.

alter table public.competitions add column if not exists code text;
alter table public.teams add column if not exists short_name text;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'competitions_code_format') then
    alter table public.competitions
      add constraint competitions_code_format check (code is null or code ~ '^[A-Z0-9]{2,10}$');
  end if;
  if not exists (select 1 from pg_constraint where conname = 'teams_short_name_format') then
    alter table public.teams
      add constraint teams_short_name_format check (short_name is null or short_name ~ '^[A-Z0-9]{2,5}$');
  end if;
end $$;

create unique index if not exists competitions_code_key on public.competitions (upper(code)) where code is not null;
create unique index if not exists competitions_name_key on public.competitions (lower(name));
create unique index if not exists teams_competition_name_key on public.teams (competition_id, lower(name)) where competition_id is not null;
