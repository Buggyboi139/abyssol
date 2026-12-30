-- Replace the unused game-3 placeholder with Silvermoss (iOS-only, in review).
delete from public.games
where slug = 'game-3'
  and not exists (select 1 from public.metrics_daily where game_slug = 'game-3')
  and not exists (select 1 from public.game_facts where game_slug = 'game-3');

insert into public.games (slug, display_name, ios_bundle_id, android_package_id, status, sort, config, updated_at)
values (
  'silvermoss',
  'Silvermoss',
  'com.silvermoss.fairy',
  null,
  'in_review',
  2,
  '{"genre": "simulation", "timezone": "America/Chicago", "platforms": {"ios": {"status": "in_review"}}, "community_label": "Midnight Bloom"}'::jsonb,
  now()
)
on conflict (slug) do update set
  display_name = excluded.display_name,
  ios_bundle_id = excluded.ios_bundle_id,
  android_package_id = excluded.android_package_id,
  status = excluded.status,
  sort = excluded.sort,
  config = excluded.config,
  updated_at = now();
