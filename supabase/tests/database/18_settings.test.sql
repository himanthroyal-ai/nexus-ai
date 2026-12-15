-- Settings (Phase 9): what a person may change about their own profile and preferences, and
-- the answer language's default ("und": the language of each message).
--   S = 18181818-…, T = 28282828-…
begin;
\ir _helpers.psql

select plan(8);

-- ── fixtures ──────────────────────────────────────────────────────────────────────────────
select tests.create_user('18181818-1818-4818-8818-181818181818', 's@example.test');
select tests.create_user('28282828-2828-4828-8828-282828282828', 't@example.test');

-- ── the answer language ───────────────────────────────────────────────────────────────────
select is(
  (select preferred_language from public.user_preferences
   where user_id = '18181818-1818-4818-8818-181818181818'),
  'und', 'a new account has chosen no answer language');

select tests.act_as('18181818-1818-4818-8818-181818181818');
update public.user_preferences set preferred_language = 'hi'
where user_id = '18181818-1818-4818-8818-181818181818';
select is(
  (select preferred_language from public.user_preferences
   where user_id = '18181818-1818-4818-8818-181818181818'),
  'hi', 'a person may choose one');
select throws_ok(
  $$update public.user_preferences set preferred_language = 'not a language'
    where user_id = '18181818-1818-4818-8818-181818181818'$$,
  '23514', null, 'and only a language tag');

-- ── the profile ───────────────────────────────────────────────────────────────────────────
update public.profiles set display_name = 'Asha', timezone = 'Asia/Kolkata'
where id = '18181818-1818-4818-8818-181818181818';
select results_eq(
  $$select display_name, timezone from public.profiles
    where id = '18181818-1818-4818-8818-181818181818'$$,
  $$values ('Asha'::text, 'Asia/Kolkata'::text)$$,
  'a person may change their name and time zone');

update public.profiles set display_name = 'Not me'
where id = '28282828-2828-4828-8828-282828282828';
select tests.act_as_owner();
select is(
  (select display_name from public.profiles where id = '28282828-2828-4828-8828-282828282828'),
  null, 'but not someone else’s');

select tests.act_as('18181818-1818-4818-8818-181818181818');
select throws_ok(
  $$update public.profiles set age_confirmed_at = now()
    where id = '18181818-1818-4818-8818-181818181818'$$,
  '42501', null, 'nor confirm their age without the server');
select throws_ok(
  $$update public.profiles set terms_version = '2099-01-01'
    where id = '18181818-1818-4818-8818-181818181818'$$,
  '42501', null, 'nor accept terms without the server');
select results_eq(
  $$with changed as (
      update public.user_preferences set preferred_language = 'hi'
      where user_id = '28282828-2828-4828-8828-282828282828'
      returning 1)
    select count(*)::int from changed$$,
  $$values (0)$$,
  'nor change another person’s preferences');

select * from finish();
rollback;
