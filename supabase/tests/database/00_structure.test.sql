-- Structure and privileges: the rules every table and function must follow (DATABASE_DESIGN §4–5).
begin;
create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public;

select plan(14);

select tables_are(
  'public',
  array[
    'profiles', 'user_preferences', 'projects',
    'conversations', 'messages', 'message_citations', 'message_feedback',
    'memory_items',
    'documents', 'document_chunks', 'knowledge_bases', 'knowledge_base_documents',
    'attachments', 'message_attachments',
    'tool_definitions', 'agent_runs', 'tool_executions',
    'model_providers', 'models', 'model_switches', 'model_usage', 'model_usage_daily',
    'user_daily_usage', 'audit_logs'
  ],
  'public has exactly the designed tables'
);

select is(
  (select array_agg(tablename::text order by tablename) from pg_tables
   where schemaname = 'public' and not rowsecurity),
  null,
  'every public table has row level security enabled'
);

select is(
  (select array_agg(c.relname::text order by c.relname)
   from pg_class c join pg_namespace n on n.oid = c.relnamespace
   where n.nspname = 'public' and c.relkind = 'r'
     and (has_any_column_privilege('anon', c.oid, 'SELECT')
          or has_any_column_privilege('anon', c.oid, 'INSERT')
          or has_any_column_privilege('anon', c.oid, 'UPDATE')
          or has_table_privilege('anon', c.oid, 'DELETE'))),
  null,
  'anonymous visitors have no privileges on any public table (table or column level)'
);

select is(
  (select array_agg(distinct table_name || ':' || privilege_type)
   from information_schema.role_table_grants
   where grantee = 'authenticated' and table_schema = 'public'
     and privilege_type in ('TRUNCATE', 'REFERENCES', 'TRIGGER')),
  null,
  'signed-in users never get TRUNCATE, REFERENCES or TRIGGER'
);

select is(
  (select array_agg(t order by t)
   from unnest(array['message_citations', 'agent_runs', 'tool_executions', 'model_usage',
                     'model_usage_daily', 'user_daily_usage', 'audit_logs', 'profiles',
                     'user_preferences', 'tool_definitions', 'model_providers', 'models',
                     'documents', 'document_chunks', 'attachments',
                     'message_attachments']) t
   where has_any_column_privilege('authenticated', ('public.' || t)::regclass, 'INSERT')),
  null,
  'users insert nothing into server-written, reference, document or image tables'
);

select is(
  (select array_agg(p.proname::text order by p.proname)
   from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname in ('public', 'private')
     and not exists (select 1 from unnest(coalesce(p.proconfig, '{}')) c where c like 'search_path=%')),
  null,
  'every NEXUS function pins its search_path'
);

select is(
  (select array_agg(p.proname::text order by p.proname)
   from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and has_function_privilege('anon', p.oid, 'execute')),
  null,
  'anonymous visitors cannot call any public function'
);

select ok(
  not has_function_privilege('authenticated', 'public.complete_onboarding(uuid, text, text, text)', 'execute'),
  'users cannot call complete_onboarding (server only)'
);
select ok(
  not has_function_privilege('authenticated', 'public.finalize_turn(uuid, uuid, text, text, jsonb, jsonb, jsonb, boolean)', 'execute'),
  'users cannot call finalize_turn (server only)'
);
select ok(
  has_function_privilege('authenticated', 'public.begin_turn(uuid, uuid, text, real, extensions.halfvec, text, uuid[])', 'execute')
  and has_function_privilege('authenticated', 'public.get_thread(uuid)', 'execute'),
  'users can call begin_turn and get_thread'
);

select is(
  (select array_agg(p.proname::text order by p.proname)
   from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.prosecdef),
  null,
  'no public function runs as security definer'
);

select results_eq(
  $$ select id, public, file_size_limit from storage.buckets where id in ('documents', 'attachments') order by id $$,
  $$ values ('attachments'::text, false, 10485760::bigint), ('documents'::text, false, 20971520::bigint) $$,
  'documents and attachments buckets exist, private, with size limits'
);

select is(
  private.text_search_config('hindi')::text, 'hindi',
  'search languages map by name'
);
select is(private.text_search_config('klingon'), null, 'unknown search languages are rejected');

select * from finish();
rollback;
