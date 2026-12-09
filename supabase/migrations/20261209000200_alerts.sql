-- Regression alerts on the phone: a new push kind, `alerts`. The rules live in the server (server/alerts.js); what is
-- firing between rounds is kept by server/notify.js in the game's fact alerts.state (dashboard_upsert_facts), which
-- holds each alert as told, so a rule clears on its lower threshold and a worse severity is told again.
--
-- Additive: the kind joins the allowlist and every device's list. Apply this file alone, as 20261209000100.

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

-- 2. Grants.
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on function public.dashboard_push_subscribe(text, text, text, text[], text) from public, anon, authenticated;
    grant execute on function public.dashboard_push_subscribe(text, text, text, text[], text) to service_role;
  end if;
end $$;
