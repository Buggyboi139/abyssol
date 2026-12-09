-- Regression alerts on the phone: a new push kind, `alerts`. The rules live in the server (server/alerts.js); what is
-- firing between rounds is kept by server/notify.js in the game's fact alerts.state (dashboard_upsert_facts), which
-- holds each alert as told, so a rule clears on its lower threshold and a worse severity is told again.
--
-- Additive: the kind joins the allowlist and every device's list. Apply this file alone, as 20261209000100.
-- With it: dashboard_push_kinds (the allowlist, which the server asks before it lets 'sync' stand in for 'alerts')
-- and dashboard_alerts_claim (alerts.state written only over the state a round read, so two rounds never both tell
-- one change).

-- 1. The kind: the column default, the allowlist inside dashboard_push_subscribe, and every device
-- that already has notifications on (sorted, as dashboard_push_subscribe keeps them).
alter table public.push_subscriptions alter column kinds set default array['alerts', 'downloads', 'players', 'reviews', 'sales', 'sync'];

-- The kinds a device can hold. Its being here is how the server knows 'alerts' can be held: before this file, the
-- server sends regressions to the devices that asked for sync problems; after it, only to those that asked.
create or replace function public.dashboard_push_kinds()
returns text[] language sql immutable security invoker set search_path = public as $$
  select array['alerts', 'downloads', 'players', 'reviews', 'sales', 'sync']
$$;

create or replace function public.dashboard_push_subscribe(p_endpoint text, p_p256dh text, p_auth text, p_kinds text[] default null, p_device text default null)
returns jsonb language plpgsql security invoker set search_path = public as $$
declare k text[];
begin
  k := (select coalesce(array_agg(x order by x), '{}') from unnest(coalesce(p_kinds, public.dashboard_push_kinds())) x
        where x = any(public.dashboard_push_kinds()));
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

-- 2. What is firing, claimed. alerts.state carries `rev`, one more each write; a round writes its new state only
-- over the rev it read (0 for none yet, or a state from before rev was kept), and gets false when another round
-- wrote first. The new value must carry rev p_rev + 1 for the next claim to find.
create or replace function public.dashboard_alerts_claim(p_slug text, p_rev int, p_value jsonb)
returns boolean language plpgsql security invoker set search_path = public as $$
declare n int;
begin
  if p_value is null or jsonb_typeof(p_value) <> 'object' or not exists (select 1 from games where slug = p_slug) then return false; end if;
  insert into game_facts as f (game_slug, key, value, updated_at)
  values (p_slug, 'alerts.state', p_value, now())
  on conflict (game_slug, key) do update set value = excluded.value, updated_at = now()
    where (case when jsonb_typeof(f.value -> 'rev') = 'number' then (f.value ->> 'rev')::numeric::int else 0 end) = coalesce(p_rev, 0);
  get diagnostics n = row_count;
  return n > 0;
end $$;

-- 3. Grants. The functions are security invoker: the service role reads and writes game_facts (the claim) and reads
-- games, as it already does through dashboard_upsert_facts; said here so a project without automatic grants works too.
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant select, insert, update on table public.game_facts to service_role;
    grant select on table public.games to service_role;
  end if;
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on function public.dashboard_push_subscribe(text, text, text, text[], text) from public, anon, authenticated;
    grant execute on function public.dashboard_push_subscribe(text, text, text, text[], text) to service_role;
    revoke all on function public.dashboard_push_kinds() from public, anon, authenticated;
    grant execute on function public.dashboard_push_kinds() to service_role;
    revoke all on function public.dashboard_alerts_claim(text, int, jsonb) from public, anon, authenticated;
    grant execute on function public.dashboard_alerts_claim(text, int, jsonb) to service_role;
  end if;
end $$;
