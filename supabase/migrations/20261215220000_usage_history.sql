-- NEXUS AI: the Usage page (Phase 9, task 4): what you used each day, against the daily limits.

-- ── private.usage_limits: the daily limits a person's usage is held to ───────────────────
-- The numbers claim_speech (900 seconds) and create_attachment (40 pictures) enforce, which
-- write them inline. Messages and web searches have functions of their own
-- (daily_message_cap, daily_web_search_cap). For showing only:
-- supabase/tests/database/21_usage_history.test.sql checks each number against what its
-- function actually allows, so the two can't drift apart.
create function private.usage_limits()
returns jsonb
language sql
immutable
set search_path = ''
as $$
  select jsonb_build_object('speech_seconds', 900, 'pictures', 40);
$$;
revoke execute on function private.usage_limits() from public;
grant execute on function private.usage_limits() to authenticated;

-- A constant, so nothing to hide: my_usage runs as the user and shows it.
grant execute on function private.daily_web_search_cap() to authenticated;

-- ── my_usage: the caller's last days of usage ─────────────────────────────────────────────
-- {today, days: [{day, messages, tokens, web_searches, speech_seconds, pictures}], oldest first
-- and one per UTC day, with zeros for days without use; limits: {messages, messages_full,
-- web_searches, speech_seconds, pictures}}. p_days is clamped to 1–90. p_capacity_left as in
-- daily_usage: today's message cap is lower while the free models run low. The search limit
-- is the usual one; a day's share is lower while the month's keyed searches run low.
create function public.my_usage(p_days integer default 30, p_capacity_left real default null)
returns jsonb
language sql
stable
security invoker
set search_path = ''
as $$
  with span as (
    select (now() at time zone 'utc')::date as today,
           least(greatest(coalesce(p_days, 30), 1), 90) as days
  )
  select jsonb_build_object(
    'today', span.today,
    'days', (
      select jsonb_agg(
               jsonb_build_object(
                 'day', d.day,
                 'messages', coalesce(u.messages, 0),
                 'tokens', coalesce(u.tokens, 0),
                 'web_searches', coalesce(u.web_searches, 0),
                 'speech_seconds', coalesce(u.speech_seconds, 0),
                 'pictures', coalesce(u.images_uploaded, 0))
               order by d.day)
      from generate_series(span.today - (span.days - 1), span.today, interval '1 day') as g (day)
      cross join lateral (select g.day::date as day) d
      left join public.user_daily_usage u
        on u.user_id = (select auth.uid()) and u.day = d.day),
    'limits', private.usage_limits() || jsonb_build_object(
      'messages', private.fair_share_cap(p_capacity_left),
      'messages_full', private.daily_message_cap(),
      'web_searches', private.daily_web_search_cap()))
  from span;
$$;
-- Only a signed-in user asks, for themselves: the server's secret key has no one to ask for.
revoke execute on function public.my_usage(integer, real) from public, anon, service_role;
grant execute on function public.my_usage(integer, real) to authenticated;
