-- Tenant isolation (DATABASE_DESIGN §1, §4): user B can never read, change or reference user A's
-- data, server-only columns and tables refuse user writes, and composite keys stop cross-owner
-- references even for the secret key.
begin;
\ir _helpers.psql

select plan(49);

-- ── fixtures: user A owns one row in every table ──────────────────────────────────────────
select tests.create_user('11111111-1111-4111-8111-111111111111', 'a@example.test',
  '{"full_name":"Ada Lovelace","avatar_url":"https://example.test/a.png"}');
select tests.create_user('22222222-2222-4222-8222-222222222222', 'b@example.test',
  '{"user_name":"bob","avatar_url":"http://insecure.example.test/b.png"}');
select tests.create_user('33333333-3333-4333-8333-333333333333', 'admin@example.test');

insert into public.projects (id, owner_id, name) values
  ('a0000000-0000-4000-8000-000000000001', '11111111-1111-4111-8111-111111111111', 'A project');
insert into public.conversations (id, owner_id, project_id, title) values
  ('a0000000-0000-4000-8000-000000000002', '11111111-1111-4111-8111-111111111111',
   'a0000000-0000-4000-8000-000000000001', 'A chat');
insert into public.messages (id, conversation_id, owner_id, parent_id, role, content) values
  ('a0000000-0000-4000-8000-000000000003', 'a0000000-0000-4000-8000-000000000002',
   '11111111-1111-4111-8111-111111111111', null, 'user', 'hello'),
  ('a0000000-0000-4000-8000-000000000004', 'a0000000-0000-4000-8000-000000000002',
   '11111111-1111-4111-8111-111111111111', 'a0000000-0000-4000-8000-000000000003', 'assistant', 'hi');
insert into public.message_feedback (message_id, owner_id, rating) values
  ('a0000000-0000-4000-8000-000000000004', '11111111-1111-4111-8111-111111111111', 1);
insert into public.memory_items (id, owner_id, kind, content) values
  ('a0000000-0000-4000-8000-000000000005', '11111111-1111-4111-8111-111111111111', 'fact', 'A likes tea');
insert into public.documents (id, owner_id, title, filename, mime_type, size_bytes, sha256) values
  ('a0000000-0000-4000-8000-000000000006', '11111111-1111-4111-8111-111111111111', 'Notes',
   'notes.txt', 'text/plain', 10, repeat('a', 64));
insert into public.document_chunks (id, document_id, owner_id, ordinal, content) values
  ('a0000000-0000-4000-8000-000000000007', 'a0000000-0000-4000-8000-000000000006',
   '11111111-1111-4111-8111-111111111111', 0, 'Running quickly');
insert into public.knowledge_bases (id, owner_id, name) values
  ('a0000000-0000-4000-8000-000000000008', '11111111-1111-4111-8111-111111111111', 'A KB'),
  ('b0000000-0000-4000-8000-000000000008', '22222222-2222-4222-8222-222222222222', 'B KB');
insert into public.knowledge_base_documents (knowledge_base_id, document_id, owner_id) values
  ('a0000000-0000-4000-8000-000000000008', 'a0000000-0000-4000-8000-000000000006',
   '11111111-1111-4111-8111-111111111111');
insert into public.message_citations (message_id, owner_id, ordinal, source_type, chunk_id) values
  ('a0000000-0000-4000-8000-000000000004', '11111111-1111-4111-8111-111111111111', 1, 'chunk',
   'a0000000-0000-4000-8000-000000000007');
-- The tools are seeded from the code since Phase 7; the steps below use the calculator.
insert into public.agent_runs (id, owner_id, conversation_id, message_id, goal) values
  ('a0000000-0000-4000-8000-000000000009', '11111111-1111-4111-8111-111111111111',
   'a0000000-0000-4000-8000-000000000002', 'a0000000-0000-4000-8000-000000000004', 'Add numbers');
insert into public.tool_executions (run_id, owner_id, tool_id, step) values
  ('a0000000-0000-4000-8000-000000000009', '11111111-1111-4111-8111-111111111111', 'calculator', 0);
insert into public.models (id, provider_id, display_name, context_window, tier) values
  ('groq:test-model', 'groq', 'Test model', 8192, 'fast');
insert into public.model_usage (owner_id, provider_id, model_id, purpose, outcome) values
  ('11111111-1111-4111-8111-111111111111', 'groq', 'groq:test-model', 'chat', 'ok');
insert into public.user_daily_usage (user_id, day, messages) values
  ('11111111-1111-4111-8111-111111111111', current_date, 3);
insert into public.audit_logs (actor_id, action) values
  ('11111111-1111-4111-8111-111111111111', 'memory.delete');
insert into public.model_usage_daily (day, provider_id, model_id, purpose, requests) values
  (current_date, 'groq', 'groq:test-model', 'chat', 1);

-- ── signup trigger ────────────────────────────────────────────────────────────────────────
select results_eq(
  $$ select display_name, avatar_url from public.profiles where id = '11111111-1111-4111-8111-111111111111' $$,
  $$ values ('Ada Lovelace'::text, 'https://example.test/a.png'::text) $$,
  'signup creates a profile from the provider''s name and https avatar'
);
select results_eq(
  $$ select display_name, avatar_url from public.profiles where id = '22222222-2222-4222-8222-222222222222' $$,
  $$ values ('bob'::text, null::text) $$,
  'GitHub user_name is used as a fallback name; a non-https avatar is dropped'
);
select results_eq(
  $$ select response_style, allow_training_providers, memory_enabled from public.user_preferences
     where user_id = '22222222-2222-4222-8222-222222222222' $$,
  $$ values ('balanced'::text, false, true) $$,
  'signup creates default preferences; training providers are off by default'
);

-- ── user B sees none of A's rows ──────────────────────────────────────────────────────────
select tests.act_as('22222222-2222-4222-8222-222222222222');

select is((select count(*)::int from public.profiles), 1, 'B sees only their own profile');
select is((select count(*)::int from public.user_preferences), 1, 'B sees only their own preferences');
select is((select count(*)::int from public.projects), 0, 'B sees none of A''s projects');
select is((select count(*)::int from public.conversations), 0, 'B sees none of A''s conversations');
select is((select count(*)::int from public.messages), 0, 'B sees none of A''s messages');
select is((select count(*)::int from public.message_feedback), 0, 'B sees none of A''s feedback');
select is((select count(*)::int from public.message_citations), 0, 'B sees none of A''s citations');
select is((select count(*)::int from public.memory_items), 0, 'B sees none of A''s memories');
select is((select count(*)::int from public.documents), 0, 'B sees none of A''s documents');
select is((select count(*)::int from public.document_chunks), 0, 'B sees none of A''s chunks');
select is((select count(*)::int from public.knowledge_bases), 1, 'B sees only their own knowledge base');
select is((select count(*)::int from public.knowledge_base_documents), 0, 'B sees none of A''s KB links');
select is((select count(*)::int from public.agent_runs), 0, 'B sees none of A''s agent runs');
select is((select count(*)::int from public.tool_executions), 0, 'B sees none of A''s tool executions');
select is((select count(*)::int from public.model_usage), 0, 'B sees none of A''s model usage');
select is((select count(*)::int from public.user_daily_usage), 0, 'B sees none of A''s daily usage');
select is((select count(*)::int from public.audit_logs), 0, 'B sees none of A''s audit entries');
select is((select count(*)::int from public.model_usage_daily), 0, 'only admins read the usage rollup');
select ok((select count(*) from public.tool_definitions) > 0 and (select count(*) from public.models) > 0,
  'reference tables are readable by every signed-in user');

-- ── B cannot change A's rows (RLS hides them: zero rows affected) ─────────────────────────
with u as (update public.projects set name = 'pwned' where id = 'a0000000-0000-4000-8000-000000000001' returning 1)
select is((select count(*)::int from u), 0, 'B cannot rename A''s project');
with d as (delete from public.conversations where id = 'a0000000-0000-4000-8000-000000000002' returning 1)
select is((select count(*)::int from d), 0, 'B cannot delete A''s conversation');
with u as (update public.memory_items set content = 'pwned' where id = 'a0000000-0000-4000-8000-000000000005' returning 1)
select is((select count(*)::int from u), 0, 'B cannot edit A''s memory');
with d as (delete from public.knowledge_bases where id = 'a0000000-0000-4000-8000-000000000008' returning 1)
select is((select count(*)::int from d), 0, 'B cannot delete A''s knowledge base');
with u as (update public.profiles set display_name = 'pwned' where id = '11111111-1111-4111-8111-111111111111' returning 1)
select is((select count(*)::int from u), 0, 'B cannot rename A''s profile');

-- ── B cannot attach rows to A's data (composite foreign keys) ─────────────────────────────
select throws_ok(
  $$ insert into public.conversations (project_id) values ('a0000000-0000-4000-8000-000000000001') $$,
  '23503', null, 'B cannot file a conversation under A''s project');
select throws_ok(
  $$ insert into public.messages (conversation_id, role, content) values ('a0000000-0000-4000-8000-000000000002', 'user', 'x') $$,
  '23503', null, 'B cannot post into A''s conversation');
select throws_ok(
  $$ insert into public.message_feedback (message_id, rating) values ('a0000000-0000-4000-8000-000000000004', -1) $$,
  '23503', null, 'B cannot rate A''s message');
select throws_ok(
  $$ insert into public.knowledge_base_documents (knowledge_base_id, document_id)
     values ('b0000000-0000-4000-8000-000000000008', 'a0000000-0000-4000-8000-000000000006') $$,
  '23503', null, 'B cannot add A''s document to their knowledge base');
select throws_ok(
  $$ insert into public.memory_items (kind, content, source_conversation_id)
     values ('fact', 'x', 'a0000000-0000-4000-8000-000000000002') $$,
  '23503', null, 'B cannot cite A''s conversation as a memory source');

-- ── server-only columns and tables ────────────────────────────────────────────────────────
select throws_ok(
  $$ insert into public.projects (owner_id, name) values ('11111111-1111-4111-8111-111111111111', 'x') $$,
  '42501', 'permission denied for table projects', 'nobody can set owner_id: it always comes from the verified token');
select throws_ok(
  $$ update public.profiles set age_confirmed_at = now() where id = '22222222-2222-4222-8222-222222222222' $$,
  '42501', 'permission denied for table profiles', 'users cannot mark themselves 18+ (server records it after Turnstile)');
select throws_ok(
  $$ insert into public.audit_logs (action) values ('account.delete') $$,
  '42501', 'permission denied for table audit_logs', 'users cannot write audit entries');
select throws_ok(
  $$ insert into public.model_usage (provider_id, model_id, purpose, outcome) values ('groq', 'groq:test-model', 'chat', 'ok') $$,
  '42501', 'permission denied for table model_usage', 'users cannot forge model usage');
select throws_ok(
  $$ select public.complete_onboarding('22222222-2222-4222-8222-222222222222', 'v1') $$,
  '42501', 'permission denied for function complete_onboarding', 'users cannot call complete_onboarding');
select throws_ok(
  $$ update public.models set display_name = 'x' where id = 'groq:test-model' $$,
  '42501', 'permission denied for table models', 'users cannot edit model metadata');

-- What B may change about themselves.
with u as (update public.profiles set display_name = 'Bob' where id = '22222222-2222-4222-8222-222222222222' returning 1)
select is((select count(*)::int from u), 1, 'B can rename themselves');
with u as (update public.user_preferences set response_style = 'concise', allow_training_providers = true returning 1)
select is((select count(*)::int from u), 1, 'B can change their preferences, including the training opt-in');

-- ── admin toggles ─────────────────────────────────────────────────────────────────────────
with u as (update public.models set enabled = false where id = 'groq:test-model' returning 1)
select is((select count(*)::int from u), 0, 'a non-admin cannot disable a model');

-- Users can edit their own user_metadata through the Auth API, so a role there grants nothing.
select set_config('request.jwt.claims', jsonb_build_object(
  'sub', '22222222-2222-4222-8222-222222222222', 'role', 'authenticated',
  'session_id', tests.session_for('22222222-2222-4222-8222-222222222222'), 'aal', 'aal1',
  'user_metadata', jsonb_build_object('role', 'admin'))::text, true);
with u as (update public.models set enabled = false where id = 'groq:test-model' returning 1)
select is((select count(*)::int from u), 0, 'role: admin in user_metadata grants nothing');

select tests.act_as('33333333-3333-4333-8333-333333333333', '{"role":"admin"}');
with u as (update public.models set enabled = false where id = 'groq:test-model' returning 1)
select is((select count(*)::int from u), 1, 'an admin (app_metadata.role) can disable a model');
select is((select count(*)::int from public.model_usage_daily), 1, 'an admin can read the usage rollup');
select is((select count(*)::int from public.projects), 0, 'admins get no access to users'' data');

-- ── even the secret key cannot mix owners ─────────────────────────────────────────────────
select tests.act_as_service();
select throws_ok(
  $$ insert into public.knowledge_base_documents (knowledge_base_id, document_id, owner_id)
     values ('b0000000-0000-4000-8000-000000000008', 'a0000000-0000-4000-8000-000000000006',
             '22222222-2222-4222-8222-222222222222') $$,
  '23503', null, 'the secret key cannot link B''s knowledge base to A''s document');
select throws_ok(
  $$ insert into public.message_citations (message_id, owner_id, ordinal, source_type)
     values ('a0000000-0000-4000-8000-000000000004', '22222222-2222-4222-8222-222222222222', 2, 'web') $$,
  '23503', null, 'the secret key cannot attach a citation to another owner''s message');

-- ── account deletion ──────────────────────────────────────────────────────────────────────
select tests.act_as_owner();
-- Rows left by accounts deleted earlier (end-to-end runs leave some) are counted out.
create temporary table anonymous_before as
  select (select count(*)::int from public.model_usage where owner_id is null) as usage,
         (select count(*)::int from public.audit_logs
          where actor_id is null and action = 'memory.delete') as audit;
delete from auth.users where id = '11111111-1111-4111-8111-111111111111';
select is(
  (select count(*)::int from public.profiles where id = '11111111-1111-4111-8111-111111111111')
  + (select count(*)::int from public.conversations where owner_id = '11111111-1111-4111-8111-111111111111')
  + (select count(*)::int from public.messages where owner_id = '11111111-1111-4111-8111-111111111111')
  + (select count(*)::int from public.memory_items where owner_id = '11111111-1111-4111-8111-111111111111')
  + (select count(*)::int from public.documents where owner_id = '11111111-1111-4111-8111-111111111111')
  + (select count(*)::int from public.agent_runs where owner_id = '11111111-1111-4111-8111-111111111111')
  + (select count(*)::int from public.user_daily_usage where user_id = '11111111-1111-4111-8111-111111111111'),
  0,
  'deleting an account removes the user''s data'
);
select results_eq(
  $$ select (select count(*)::int from public.model_usage where owner_id is null) - usage,
            (select count(*)::int from public.audit_logs
             where actor_id is null and action = 'memory.delete') - audit
     from anonymous_before $$,
  $$ values (1, 1) $$,
  'usage totals and audit entries stay, without the identity'
);

select * from finish();
rollback;
