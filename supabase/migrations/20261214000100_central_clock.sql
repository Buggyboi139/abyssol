-- The sale webhook reads its day boundary from the game even between syncs.
update public.games
set config = jsonb_set(coalesce(config, '{}'::jsonb), '{timezone}', '"America/Chicago"'::jsonb)
where config->>'timezone' is distinct from 'America/Chicago';

-- Keep the installed function body, grants and the existing push baselines.
-- The sync also supplies p_tz explicitly. This covers callers using the default.
do $$
declare
  fn text := pg_get_functiondef('public.dashboard_push_changes(text)'::regprocedure);
  old_default text := 'p_tz text DEFAULT ''America/Los_Angeles''';
  new_default text := 'p_tz text DEFAULT ''America/Chicago''';
begin
  if strpos(fn, old_default) > 0 then
    execute replace(fn, old_default, new_default);
  elsif strpos(fn, new_default) = 0 then
    raise exception 'Unexpected dashboard_push_changes time zone default';
  end if;
end $$;
