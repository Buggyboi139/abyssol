-- Windowed diagnostics: what can't be added up from days (percentiles, different players, device
-- tables, funnels by version). One row a game, section (load, graphics, funnel, store), window and
-- reporting day: a later run the same day replaces it, earlier days stay, so a window can be set beside
-- the one before it. The PostHog sync writes the rows (sync/sources/posthog_diag.mjs); the game page,
-- the overview and the regression push read them with dashboard_diagnostics (server/diagnostics.js).
-- Row level security is on with no policies, as on every table here.
--
-- Additive only: it touches no existing object. Apply this file alone (the SQL editor or
-- apply_migration), not with `supabase db push`: production's migration history doesn't match
-- these file names, and 20261125000300 would replay.
create table if not exists public.game_diagnostics (
  game_slug text not null references public.games (slug) on delete cascade,
  section text not null check (section ~ '^[a-z][a-z0-9_]{0,39}$'),
  window_days int not null check (window_days between 1 and 180),
  day date not null,
  value jsonb not null check (jsonb_typeof(value) = 'object'),
  updated_at timestamptz not null default now(),
  primary key (game_slug, section, window_days, day)
);
alter table public.game_diagnostics enable row level security;

-- Rows are {game_slug, section, window_days, day, value}. A game not in `games`, or a value that isn't
-- an object, is skipped, as in dashboard_upsert_facts. Two rows for one key in a call: the last one wins.
-- Snapshots older than 400 days go.
create or replace function public.dashboard_upsert_diagnostics(p_rows jsonb)
returns int language plpgsql security invoker set search_path = public as $$
declare n int;
begin
  insert into game_diagnostics as t (game_slug, section, window_days, day, value, updated_at)
  select distinct on (r ->> 'game_slug', r ->> 'section', (r ->> 'window_days')::int, (r ->> 'day')::date)
    r ->> 'game_slug', r ->> 'section', (r ->> 'window_days')::int, (r ->> 'day')::date, r -> 'value', now()
  from jsonb_array_elements(coalesce(p_rows, '[]'::jsonb)) with ordinality as x (r, i)
  where exists (select 1 from games g where g.slug = r ->> 'game_slug')
    and jsonb_typeof(r -> 'value') = 'object'
  order by r ->> 'game_slug', r ->> 'section', (r ->> 'window_days')::int, (r ->> 'day')::date, i desc
  on conflict (game_slug, section, window_days, day)
  do update set value = excluded.value, updated_at = now();
  get diagnostics n = row_count;
  delete from game_diagnostics where day < current_date - 400;
  return n;
end $$;

-- A game's newest snapshot for each section (on or before p_day), and under `prev` the newest one
-- at least a whole window older, for the change between the two.
create or replace function public.dashboard_diagnostics(p_slug text, p_window int default 14, p_day date default null)
returns jsonb language sql stable security invoker set search_path = public as $$
  with cur as (
    select distinct on (section) section, day, value, updated_at
    from game_diagnostics
    where game_slug = p_slug and window_days = p_window and (p_day is null or day <= p_day)
    order by section, day desc),
  prev as (
    select distinct on (d.section) d.section, d.day, d.value
    from game_diagnostics d join cur c on c.section = d.section
    where d.game_slug = p_slug and d.window_days = p_window and d.day <= c.day - p_window
    order by d.section, d.day desc)
  select jsonb_build_object(
    'slug', p_slug, 'window_days', p_window,
    'sections', coalesce((select jsonb_object_agg(section, jsonb_build_object('day', day, 'at', updated_at, 'value', value)) from cur), '{}'::jsonb),
    'prev', coalesce((select jsonb_object_agg(section, jsonb_build_object('day', day, 'value', value)) from prev), '{}'::jsonb))
$$;

-- Both functions are security invoker, so the service role needs the table itself, not just the functions:
-- a project whose new tables get no automatic grants would otherwise answer 42501 to the read and the write.
-- select and insert/update for the read and the upsert, delete for the 400-day cleanup, and select on games for
-- the upsert's game check.
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant select, insert, update, delete on table public.game_diagnostics to service_role;
    grant select on table public.games to service_role;
  end if;
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on public.game_diagnostics from anon, authenticated;
    revoke all on function public.dashboard_upsert_diagnostics(jsonb) from public, anon, authenticated;
    grant execute on function public.dashboard_upsert_diagnostics(jsonb) to service_role;
    revoke all on function public.dashboard_diagnostics(text, int, date) from public, anon, authenticated;
    grant execute on function public.dashboard_diagnostics(text, int, date) to service_role;
  end if;
end $$;
