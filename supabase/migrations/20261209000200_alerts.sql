-- Regression alerts on the phone: a new push kind, `alerts`, and the state that tells each alert
-- once when it starts firing and once when it clears. The rules themselves live in the server
-- (server/alerts.js, config/alerts.json); this file only remembers what was told.
--
-- Additive: the kind joins the allowlist and every device's list, the new function takes the
-- advisory lock dashboard_push_changes takes. Apply this file alone, as 20261209000100.

-- 1. The kind: the column default, the allowlist inside dashboard_push_subscribe, and every device
-- that already has notifications on (sorted, as dashboard_push_subscribe keeps them).
alter table public.push_subscriptions alter column kinds set default array['alerts', 'downloads', 'players', 'reviews', 'sales', 'sync'];

create or replace function public.dashboard_push_subscribe(p_endpoint text, p_p256dh text, p_auth text, p_kinds text[] default null, p_device text default null)
returns jsonb language plpgsql security invoker set search_path = public as $$
declare k text[];
begin
  k := (select coalesce(array_agg(x order by x), '{}') from unnest(coalesce(p_kinds, array['players', 'downloads', 'sales', 'reviews', 'sync', 'alerts'])) x
        where x in ('players', 'downloads', 'sales', 'reviews', 'sync', 'alerts'));
  insert into push_subscriptions as s (endpoint, p256dh, auth, kinds, device)
  values (p_endpoint, p_p256dh, p_auth, k, left(p_device, 80))
  on conflict (endpoint) do update set p256dh = excluded.p256dh, auth = excluded.auth,
    kinds = case when p_kinds is null then s.kinds else excluded.kinds end,
    device = coalesce(excluded.device, s.device), updated_at = now(), failures = 0;
  return (select jsonb_build_object('kinds', kinds) from push_subscriptions where endpoint = p_endpoint);
end $$;

update public.push_subscriptions
set kinds = (select array_agg(x order by x) from unnest(kinds || 'alerts'::text) x)
where not ('alerts' = any(kinds));

-- 2. The state. p_firing: [{game_slug, platform, rule, severity, title, body, value, base, n}], every
-- alert firing now for the games in p_games. Keys in push_state: 'alert|<game>|<platform>|<rule>',
-- 1 firing, 0 clear. Returns a row for each key that flipped, and nothing for a key first seen clear:
-- [{game_slug, game, kind: 'alerts', platform, rule, severity, firing, title, body, value, base, n, icon}].
-- A key under a game in p_games that is absent from p_firing is clear; a game not in p_games is left
-- alone, so a game whose numbers couldn't be read never sends a false "back to normal".
create or replace function public.dashboard_push_alerts(p_firing jsonb, p_games text[])
returns jsonb language plpgsql security invoker set search_path = public as $$
declare
  out jsonb := '[]'::jsonb;
  r record;
  prev double precision;
  k text;
  firing text[] := '{}';
begin
  -- The sync and the webhook can both ask at once: one at a time, with dashboard_push_changes.
  perform pg_advisory_xact_lock(4207731);

  for r in
    select distinct on (f ->> 'game_slug', f ->> 'platform', f ->> 'rule') f, g.display_name,
      (select x.value ->> 'icon' from game_facts x where x.game_slug = g.slug and x.key = 'listing.ios') as icon
    from jsonb_array_elements(coalesce(p_firing, '[]'::jsonb)) f
    join games g on g.slug = f ->> 'game_slug'
    where coalesce(f ->> 'platform', '') <> '' and coalesce(f ->> 'rule', '') <> ''
      and f ->> 'game_slug' = any(coalesce(p_games, '{}'))
    order by f ->> 'game_slug', f ->> 'platform', f ->> 'rule'
  loop
    k := format('alert|%s|%s|%s', r.f ->> 'game_slug', r.f ->> 'platform', r.f ->> 'rule');
    firing := firing || k;
    select value into prev from push_state where key = k;
    if prev is null then
      insert into push_state (key, value) values (k, 1);
    elsif prev = 1 then
      continue;
    else
      update push_state set value = 1, updated_at = now() where key = k;
    end if;
    out := out || jsonb_build_object('game_slug', r.f ->> 'game_slug', 'game', r.display_name, 'kind', 'alerts',
      'platform', r.f ->> 'platform', 'rule', r.f ->> 'rule', 'severity', coalesce(r.f ->> 'severity', 'warn'), 'firing', true,
      'title', left(coalesce(r.f ->> 'title', ''), 200), 'body', left(coalesce(r.f ->> 'body', ''), 500),
      'value', r.f -> 'value', 'base', r.f -> 'base', 'n', r.f -> 'n', 'icon', r.icon);
  end loop;

  for r in
    select s.key, split_part(s.key, '|', 2) as slug, split_part(s.key, '|', 3) as platform, split_part(s.key, '|', 4) as rule, g.display_name,
      (select x.value ->> 'icon' from game_facts x where x.game_slug = g.slug and x.key = 'listing.ios') as icon
    from push_state s join games g on g.slug = split_part(s.key, '|', 2)
    where s.key like 'alert|%' and s.value = 1 and split_part(s.key, '|', 2) = any(coalesce(p_games, '{}')) and not (s.key = any(firing))
    order by s.key
  loop
    update push_state set value = 0, updated_at = now() where key = r.key;
    out := out || jsonb_build_object('game_slug', r.slug, 'game', r.display_name, 'kind', 'alerts', 'platform', r.platform,
      'rule', r.rule, 'severity', null, 'firing', false, 'title', null, 'body', null, 'value', null, 'base', null, 'n', null, 'icon', r.icon);
  end loop;
  return out;
end $$;

-- 3. Grants.
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on function public.dashboard_push_subscribe(text, text, text, text[], text) from public, anon, authenticated;
    grant execute on function public.dashboard_push_subscribe(text, text, text, text[], text) to service_role;
    revoke all on function public.dashboard_push_alerts(jsonb, text[]) from public, anon, authenticated;
    grant execute on function public.dashboard_push_alerts(jsonb, text[]) to service_role;
  end if;
end $$;
