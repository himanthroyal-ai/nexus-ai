-- Chat search (Phase 3): titles and message text, ranking, literal wildcards, bad input, and
-- that nobody finds another user's conversations.
--   E = 55555555-…, F = 66666666-…; conversations ce…/cf…
begin;
\ir _helpers.psql

select plan(17);

-- ── fixtures ──────────────────────────────────────────────────────────────────────────────
select tests.create_user('55555555-5555-4555-8555-555555555555', 'e@example.test');
select tests.create_user('66666666-6666-4666-8666-666666666666', 'f@example.test');

-- Written as the table owner: fixtures only, so row-level security and grants don't apply.
select tests.act_as_owner();
insert into public.conversations (id, owner_id, title, pinned, archived_at, updated_at) values
  ('ce000000-0000-4000-8000-000000000001', '55555555-5555-4555-8555-555555555555',
   'Trip to Lisbon', false, null, now() - interval '3 days'),
  ('ce000000-0000-4000-8000-000000000002', '55555555-5555-4555-8555-555555555555',
   '', false, null, now() - interval '2 days'),
  ('ce000000-0000-4000-8000-000000000003', '55555555-5555-4555-8555-555555555555',
   'Budget: 100% sure_thing', false, null, now() - interval '1 day'),
  ('ce000000-0000-4000-8000-000000000004', '55555555-5555-4555-8555-555555555555',
   'Lisbon, archived', false, now(), now()),
  ('ce000000-0000-4000-8000-000000000005', '55555555-5555-4555-8555-555555555555',
   'Particles for beginners', true, null, now() - interval '5 days'),
  ('cf000000-0000-4000-8000-000000000001', '66666666-6666-4666-8666-666666666666',
   'Lisbon secrets', false, null, now());

insert into public.messages (id, conversation_id, owner_id, parent_id, role, content) values
  ('ae000000-0000-4000-8000-000000000001', 'ce000000-0000-4000-8000-000000000002',
   '55555555-5555-4555-8555-555555555555', null, 'user', 'Explain quantum entanglement simply'),
  ('ae000000-0000-4000-8000-000000000002', 'ce000000-0000-4000-8000-000000000002',
   '55555555-5555-4555-8555-555555555555', 'ae000000-0000-4000-8000-000000000001', 'assistant',
   'Entanglement links two particles so that measuring one tells you about the other.'),
  ('ae000000-0000-4000-8000-000000000003', 'ce000000-0000-4000-8000-000000000001',
   '55555555-5555-4555-8555-555555555555', null, 'system', 'Hidden system text: entanglement'),
  ('af000000-0000-4000-8000-000000000001', 'cf000000-0000-4000-8000-000000000001',
   '66666666-6666-4666-8666-666666666666', null, 'user', 'Entanglement in Lisbon');

-- ── who may call it ───────────────────────────────────────────────────────────────────────
select ok(
  has_function_privilege('authenticated', 'public.search_conversations(text, integer)', 'execute'),
  'signed-in users can search');
select ok(
  not has_function_privilege('anon', 'public.search_conversations(text, integer)', 'execute'),
  'signed-out visitors cannot');

-- ── titles ────────────────────────────────────────────────────────────────────────────────
select tests.act_as('55555555-5555-4555-8555-555555555555');
select results_eq(
  $$ select id, snippet from public.search_conversations('lisbon') $$,
  $$ values ('ce000000-0000-4000-8000-000000000001'::uuid, null::text) $$,
  'a title match, without archived conversations or another user''s');
select results_eq(
  $$ select id from public.search_conversations('  TRIP to  ') $$,
  $$ values ('ce000000-0000-4000-8000-000000000001'::uuid) $$,
  'the query is trimmed and case is ignored');
select results_eq(
  $$ select id from public.search_conversations('100%') $$,
  $$ values ('ce000000-0000-4000-8000-000000000003'::uuid) $$,
  '% in the query matches a literal %');
select is_empty(
  $$ select id from public.search_conversations('1%0') $$,
  '% is not a wildcard ("100%" does not contain "1%0")');
select is_empty(
  $$ select id from public.search_conversations('r_p') $$,
  '_ is not a wildcard ("Trip" does not contain "r_p")');

-- ── message text ──────────────────────────────────────────────────────────────────────────
select results_eq(
  $$ select id from public.search_conversations('entanglement') $$,
  $$ values ('ce000000-0000-4000-8000-000000000002'::uuid) $$,
  'a match in the messages; system messages are not searched');
select ok(
  (select snippet from public.search_conversations('entanglement'))
    ilike '%' || chr(57344) || 'entanglement' || chr(57345) || '%',
  'the snippet marks the matched word');
select results_eq(
  $$ select id from public.search_conversations('"two particles"') $$,
  $$ values ('ce000000-0000-4000-8000-000000000002'::uuid) $$,
  'quoted phrases work');
select results_eq(
  $$ select id from public.search_conversations('particles') $$,
  $$ values ('ce000000-0000-4000-8000-000000000005'::uuid),
            ('ce000000-0000-4000-8000-000000000002'::uuid) $$,
  'title matches come before message matches');
select results_eq(
  $$ select count(*)::integer from public.search_conversations('particles', 1) $$,
  $$ values (1) $$,
  'the limit is applied');

-- ── input ─────────────────────────────────────────────────────────────────────────────────
select throws_ok(
  $$ select * from public.search_conversations('   ') $$,
  '22023', 'invalid_query', 'an empty query is refused');
select throws_ok(
  format($$ select * from public.search_conversations(%L) $$, repeat('a', 201)),
  '22023', 'invalid_query', 'a query over 200 characters is refused');
select lives_ok(
  $$ select * from public.search_conversations('!!! & | :* ''') $$,
  'any punctuation is accepted');

-- ── other users ───────────────────────────────────────────────────────────────────────────
select tests.act_as('66666666-6666-4666-8666-666666666666');
select results_eq(
  $$ select id from public.search_conversations('entanglement') $$,
  $$ values ('cf000000-0000-4000-8000-000000000001'::uuid) $$,
  'another user finds only their own conversations');

select tests.act_as_anon();
select throws_ok(
  $$ select * from public.search_conversations('lisbon') $$,
  '42501', null, 'without a sign-in the function cannot run');

select * from finish();
rollback;
