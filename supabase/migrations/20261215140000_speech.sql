-- Voice (Phase 8, task 6): each person's daily allowance of speech-to-text, in seconds of
-- audio. Groq's free plan hears 28,800 seconds a day for everyone (FREE_TIER_MATRIX §2.2) and
-- bills any recording under 10 seconds as 10, so a person may have 15 minutes a day, counted
-- the way Groq counts. The Worker measures each recording from its own bytes first, claims
-- that many seconds before any provider hears it, and gives them back if none could.

alter table public.user_daily_usage
  add column speech_seconds integer not null default 0 check (speech_seconds >= 0);

-- ── claim_speech: counts a recording's seconds before it is transcribed ───────────────────
-- Adds max(10, p_seconds) to the person's seconds today, unless that would pass 900: then it
-- raises speech_daily_limit_reached and counts nothing. Returns the seconds left today and the
-- day counted, for release_speech. One statement, so recordings sent at once can't both take
-- the last of the allowance. Only the Worker calls it, for the person whose token it verified.
create function public.claim_speech(p_owner_id uuid, p_seconds integer)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_charge integer;
  v_used integer;
  v_today date := (now() at time zone 'utc')::date;
begin
  if not exists (
    select 1 from public.profiles p
    where p.id = p_owner_id and p.age_confirmed_at is not null and p.terms_accepted_at is not null
  ) then
    raise exception 'onboarding_required' using errcode = 'P0001';
  end if;
  -- A recording is at most 2 minutes (the Worker refuses longer ones first).
  if p_seconds is null or p_seconds not between 1 and 120 then
    raise exception 'invalid_speech' using errcode = '22023';
  end if;
  v_charge := greatest(p_seconds, 10);

  insert into public.user_daily_usage as u (user_id, day, speech_seconds)
  values (p_owner_id, v_today, v_charge)
  on conflict (user_id, day) do update
    set speech_seconds = u.speech_seconds + v_charge
    where u.speech_seconds + v_charge <= 900
  returning u.speech_seconds into v_used;
  if v_used is null then
    raise exception 'speech_daily_limit_reached' using errcode = 'P0001';
  end if;
  return jsonb_build_object('seconds_left', 900 - v_used, 'day', v_today);
end;
$$;
revoke execute on function public.claim_speech(uuid, integer) from public, anon, authenticated;
grant execute on function public.claim_speech(uuid, integer) to service_role;

-- ── release_speech: gives back a claim no provider could transcribe ───────────────────────
-- Takes max(10, p_seconds) off the count of the day the claim was made (claim_speech's
-- `day`), never below zero, so a claim made before midnight UTC and released after it gives
-- nothing to the new day.
create function public.release_speech(p_owner_id uuid, p_day date, p_seconds integer)
returns void
language sql
security invoker
set search_path = ''
as $$
  update public.user_daily_usage u
  set speech_seconds = greatest(u.speech_seconds - greatest(coalesce(p_seconds, 0), 10), 0)
  where u.user_id = p_owner_id and u.day = p_day;
$$;
revoke execute on function public.release_speech(uuid, date, integer)
  from public, anon, authenticated;
grant execute on function public.release_speech(uuid, date, integer) to service_role;
