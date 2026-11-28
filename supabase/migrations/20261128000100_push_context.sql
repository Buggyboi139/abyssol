-- Notifications say more: with each rise come the day's value and the total
-- (so "3 new players" reads "10 today, 59 all time"), the last day a store
-- reported (downloads come a day or two late), and the game's App Store icon,
-- shown as the notification's picture. Everything else is as 20261127000100.
create or replace function public.dashboard_push_changes(p_tz text default 'America/Los_Angeles')
returns jsonb language plpgsql security invoker set search_path = public as $$
declare
  out jsonb := '[]'::jsonb;
  r record;
  prev double precision;
  k text;
  known text[];
  today date := (now() at time zone p_tz)::date;
begin
  -- The sync and the webhook can both ask at once: one at a time.
  perform pg_advisory_xact_lock(4207731);
  -- What was watched before this call: a source first seen in this very call is new for all its numbers.
  known := array(select split_part(key, '|', 1) || '|' || split_part(key, '|', 2) from push_state);

  for r in
    with watch (kind, source, platform, metric, how) as (values
      ('players', 'posthog', 'ios', 'new_users', 'sum'), ('players', 'posthog', 'android', 'new_users', 'sum'),
      ('downloads', 'apple', 'ios', 'downloads', 'sum'), ('downloads', 'google', 'android', 'installs', 'sum'),
      ('sales', 'revenuecat', 'ios', 'transactions', 'sum'), ('sales', 'revenuecat', 'android', 'transactions', 'sum'),
      ('sales', 'revenuecat', 'ios', 'revenue', 'sum'), ('sales', 'revenuecat', 'android', 'revenue', 'sum'),
      ('reviews', 'listing', 'ios', 'reviews_total', 'last'), ('reviews', 'listing', 'ios', 'rating_count', 'last'), ('reviews', 'listing', 'ios', 'rating', 'last'))
    select g.slug, g.display_name, w.kind, w.source, w.platform, w.metric,
      case w.how
        when 'sum' then (select sum(m.metric_value) from metrics_daily m where m.game_slug = g.slug and m.source = w.source and m.platform = w.platform and m.metric_key = w.metric)
        else (select m.metric_value from metrics_daily m where m.game_slug = g.slug and m.source = w.source and m.platform = w.platform and m.metric_key = w.metric order by m.date desc limit 1)
      end as value,
      (select m.metric_value from metrics_daily m where m.game_slug = g.slug and m.source = w.source and m.platform = w.platform and m.metric_key = w.metric and m.date = today) as today_value,
      (select max(m.date) from metrics_daily m where m.game_slug = g.slug and m.source = w.source and m.platform = w.platform and m.metric_key = w.metric and m.metric_value > 0) as last_date,
      (select f.value ->> 'icon' from game_facts f where f.game_slug = g.slug and f.key = 'listing.ios') as icon
    from games g cross join watch w
  loop
    continue when r.value is null;
    k := format('%s|%s|%s|%s', r.slug, r.source, r.platform, r.metric);
    select value into prev from push_state where key = k;
    -- First sight of a number whose source is already watched for this game (a first sale on
    -- the other platform) counts from 0; a source never watched before starts silently.
    if prev is null and format('%s|%s', r.slug, r.source) = any(known) then
      prev := 0;
      insert into push_state (key, value) values (k, 0);
    end if;
    if prev is null then
      insert into push_state (key, value) values (k, r.value);
    elsif round(r.value::numeric, 4) <> round(prev::numeric, 4) then
      update push_state set value = r.value, updated_at = now() where key = k;
      if r.value > prev or r.metric = 'rating' then
        out := out || jsonb_build_object('game_slug', r.slug, 'game', r.display_name, 'kind', r.kind, 'source', r.source,
          'platform', r.platform, 'metric', r.metric, 'was', prev, 'now', r.value, 'delta', r.value - prev,
          'today', coalesce(r.today_value, 0), 'last_date', r.last_date, 'icon', r.icon,
          'detail', case when r.metric = 'reviews_total' then (select f.value -> 'reviews' -> 0 from game_facts f where f.game_slug = r.slug and f.key = 'listing.ios') end);
      end if;
    end if;
  end loop;

  for r in
    select distinct on (s.game_slug, s.source) s.game_slug, g.display_name, s.source, s.status, s.message,
      (select f.value ->> 'icon' from game_facts f where f.game_slug = s.game_slug and f.key = 'listing.ios') as icon
    from sync_runs s join games g on g.slug = s.game_slug
    where s.status <> 'skipped'
    order by s.game_slug, s.source, s.ran_at desc
  loop
    k := format('sync|%s|%s', r.game_slug, r.source);
    select value into prev from push_state where key = k;
    if prev is null then
      insert into push_state (key, value) values (k, (r.status = 'error')::int);
    elsif prev <> (r.status = 'error')::int then
      update push_state set value = (r.status = 'error')::int, updated_at = now() where key = k;
      out := out || jsonb_build_object('game_slug', r.game_slug, 'game', r.display_name, 'kind', 'sync', 'source', r.source,
        'failing', r.status = 'error', 'message', left(coalesce(r.message, ''), 300), 'icon', r.icon);
    end if;
  end loop;
  return out;
end $$;

-- The old one took no argument; calls without one now reach the new one.
drop function if exists public.dashboard_push_changes();
