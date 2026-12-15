-- Tenant isolation, read from the catalogue (Phase 10, task 1). 01_isolation checks chosen rows
-- by hand; this file lists every table, policy, grant, foreign key and function the database
-- has and checks each one, so a table or function added later is covered without anyone
-- remembering to write its test: it fails here until it is classified below.
begin;
\ir _helpers.psql

select plan(32);

-- ── the classification ────────────────────────────────────────────────────────────────────
-- Every relation in public, and the column that names its user. "catalogue" tables are shared
-- reference data any signed-in user reads and only an admin changes; "admin" ones only admins
-- read.
create table tests.tenancy (
  table_name text primary key,
  owner_col text,
  kind text not null check (kind in ('owner', 'catalogue', 'admin')),
  check ((kind = 'owner') = (owner_col is not null))
);
insert into tests.tenancy values
  ('agent_runs', 'owner_id', 'owner'),
  ('attachments', 'owner_id', 'owner'),
  ('audit_logs', 'actor_id', 'owner'),
  ('conversations', 'owner_id', 'owner'),
  ('document_chunks', 'owner_id', 'owner'),
  ('documents', 'owner_id', 'owner'),
  ('knowledge_base_documents', 'owner_id', 'owner'),
  ('knowledge_bases', 'owner_id', 'owner'),
  ('memory_items', 'owner_id', 'owner'),
  ('message_attachments', 'owner_id', 'owner'),
  ('message_citations', 'owner_id', 'owner'),
  ('message_feedback', 'owner_id', 'owner'),
  ('messages', 'owner_id', 'owner'),
  ('model_usage', 'owner_id', 'owner'),
  ('profiles', 'id', 'owner'),
  ('projects', 'owner_id', 'owner'),
  ('tool_executions', 'owner_id', 'owner'),
  ('user_daily_usage', 'user_id', 'owner'),
  ('user_preferences', 'user_id', 'owner'),
  ('model_providers', null, 'catalogue'),
  ('model_switches', null, 'catalogue'),
  ('models', null, 'catalogue'),
  ('tool_definitions', null, 'catalogue'),
  ('model_usage_daily', null, 'admin');

-- The tables a user may change, and the change each probe below makes: one column the user is
-- allowed to write, set to itself (or, for messages, the one change allowed: cancelling).
create table tests.writes (table_name text primary key, set_clause text not null);
insert into tests.writes values
  ('conversations', 'title = title'),
  ('documents', 'title = title'),
  ('knowledge_bases', 'name = name'),
  ('memory_items', 'content = content'),
  ('message_feedback', 'rating = rating'),
  ('messages', $$status = 'cancelled'$$),
  ('profiles', 'display_name = display_name'),
  ('projects', 'name = name'),
  ('user_preferences', 'theme = theme');

-- The tables a user may delete from.
create table tests.deletes (table_name text primary key);
insert into tests.deletes values
  ('conversations'), ('documents'), ('knowledge_base_documents'), ('knowledge_bases'),
  ('memory_items'), ('message_feedback'), ('projects');

-- Foreign keys between two users' tables that don't pair the owner columns, because they stay
-- inside one conversation, whose own key does.
create table tests.conversation_keys (conname text primary key, definition text not null);
insert into tests.conversation_keys values
  ('conversations_active_leaf_fkey',
   'FOREIGN KEY (active_leaf_id, id) REFERENCES messages(id, conversation_id) '
   'ON DELETE SET NULL (active_leaf_id)'),
  ('conversations_summary_through_fkey',
   'FOREIGN KEY (summary_through_id, id) REFERENCES messages(id, conversation_id) '
   'ON DELETE SET NULL (summary_through_id)'),
  ('messages_parent_id_conversation_id_fkey',
   'FOREIGN KEY (parent_id, conversation_id) REFERENCES messages(id, conversation_id) '
   'ON DELETE CASCADE');

-- ── helpers ───────────────────────────────────────────────────────────────────────────────
-- Runs a statement as the current role and undoes it: 'ok <rows>' when it succeeds, otherwise
-- the error's SQLSTATE.
create function tests.attempt(p_sql text) returns text
language plpgsql as $$
declare
  v_rows bigint;
begin
  begin
    execute p_sql;
    get diagnostics v_rows = row_count;
    raise exception using errcode = 'TS001', message = v_rows::text;
  exception
    when sqlstate 'TS001' then return 'ok ' || sqlerrm;
    when others then return sqlstate;
  end;
end $$;

-- Runs a query that returns one value, as the current role, and gives its text (or the
-- error's SQLSTATE, prefixed so it can't be mistaken for a result).
create function tests.output(p_sql text) returns text
language plpgsql as $$
declare
  v_out text;
begin
  execute p_sql into v_out;
  return coalesce(v_out, '');
exception when others then
  return 'error ' || sqlstate;
end $$;

create function tests.rows_of(p_table text, p_col text, p_uid uuid) returns bigint
language plpgsql as $$
declare
  v_count bigint;
begin
  execute format('select count(*) from public.%I where %I = $1', p_table, p_col)
    into v_count using p_uid;
  return v_count;
end $$;

create function tests.all_rows(p_table text) returns bigint
language plpgsql as $$
declare
  v_count bigint;
begin
  execute format('select count(*) from public.%I', p_table) into v_count;
  return v_count;
end $$;

-- The ids of one user's rows: tests.id('a', 2) is A's conversation.
create function tests.id(p_t text, p_n integer) returns uuid
language sql immutable as $$
  select (p_t || '0000000-0000-4000-8000-' || lpad(p_n::text, 12, '0'))::uuid;
$$;

-- One row, at least, in every table of a user's: 1 project, 2 conversation, 3–6 messages (6 is
-- an answer still being written), 7–8 memories, 9 document, 10 chunk, 11 knowledge base,
-- 12 agent run, 13–14 images (13 on message 3, 14 not yet on a message).
create function tests.seed(p_uid uuid, p_t text, p_word text) returns void
language plpgsql as $$
begin
  insert into public.projects (id, owner_id, name)
  values (tests.id(p_t, 1), p_uid, p_word || ' project');
  insert into public.conversations (id, owner_id, project_id, title)
  values (tests.id(p_t, 2), p_uid, tests.id(p_t, 1), p_word || ' chat');
  insert into public.messages (id, conversation_id, owner_id, parent_id, role, content, status)
  values
    (tests.id(p_t, 3), tests.id(p_t, 2), p_uid, null, 'user', p_word || ' question', 'complete'),
    (tests.id(p_t, 4), tests.id(p_t, 2), p_uid, tests.id(p_t, 3), 'assistant',
     p_word || ' answer', 'complete'),
    (tests.id(p_t, 5), tests.id(p_t, 2), p_uid, tests.id(p_t, 4), 'user',
     p_word || ' follow-up', 'complete'),
    (tests.id(p_t, 6), tests.id(p_t, 2), p_uid, tests.id(p_t, 5), 'assistant', '', 'pending');
  update public.conversations set active_leaf_id = tests.id(p_t, 6) where id = tests.id(p_t, 2);
  insert into public.message_feedback (message_id, owner_id, rating)
  values (tests.id(p_t, 4), p_uid, 1);
  insert into public.memory_items (id, owner_id, kind, content, embedding, embedding_model) values
    (tests.id(p_t, 7), p_uid, 'fact', p_word || ' likes tea', tests.unit(1),
     'test-embedding@512'),
    (tests.id(p_t, 8), p_uid, 'preference', p_word || ' prefers short answers', tests.unit(2),
     'test-embedding@512');
  insert into public.documents (id, owner_id, title, filename, mime_type, size_bytes, sha256,
                                status)
  values (tests.id(p_t, 9), p_uid, p_word || ' notes', 'notes.txt', 'text/plain', 10,
          repeat(p_t, 64), 'ready');
  insert into public.document_chunks (id, document_id, owner_id, ordinal, content, embedding,
                                      embedding_model)
  values (tests.id(p_t, 10), tests.id(p_t, 9), p_uid, 0, p_word || ' running quickly',
          tests.unit(1), 'test-embedding@512');
  insert into public.knowledge_bases (id, owner_id, name)
  values (tests.id(p_t, 11), p_uid, p_word || ' base');
  insert into public.knowledge_base_documents (knowledge_base_id, document_id, owner_id)
  values (tests.id(p_t, 11), tests.id(p_t, 9), p_uid);
  insert into public.message_citations (message_id, owner_id, ordinal, source_type, chunk_id)
  values (tests.id(p_t, 4), p_uid, 1, 'chunk', tests.id(p_t, 10));
  insert into public.agent_runs (id, owner_id, conversation_id, message_id, goal)
  values (tests.id(p_t, 12), p_uid, tests.id(p_t, 2), tests.id(p_t, 4), p_word || ' sums');
  insert into public.tool_executions (run_id, owner_id, tool_id, step)
  values (tests.id(p_t, 12), p_uid, 'calculator', 0);
  insert into public.attachments (id, owner_id, conversation_id, storage_path, mime_type,
                                  size_bytes, status, width, height, ready_at)
  values
    (tests.id(p_t, 13), p_uid, tests.id(p_t, 2), p_uid || '/' || tests.id(p_t, 13) || '/image.png',
     'image/png', 10, 'ready', 1, 1, now()),
    (tests.id(p_t, 14), p_uid, null, p_uid || '/' || tests.id(p_t, 14) || '/image.png',
     'image/png', 10, 'ready', 1, 1, now());
  insert into public.message_attachments (message_id, attachment_id, owner_id, position)
  values (tests.id(p_t, 3), tests.id(p_t, 13), p_uid, 0);
  insert into public.model_usage (owner_id, provider_id, model_id, purpose, outcome)
  values (p_uid, 'groq', 'groq:test-model', 'chat', 'ok');
  insert into public.user_daily_usage (user_id, day, messages)
  values (p_uid, current_date, case p_t when 'a' then 7 else 2 end);
  insert into public.audit_logs (actor_id, action, metadata)
  values (p_uid, 'memory.delete', jsonb_build_object('note', p_word));
end $$;

grant select on all tables in schema tests to authenticated;
grant execute on all functions in schema tests to authenticated;

-- ── fixtures ──────────────────────────────────────────────────────────────────────────────
-- A's rows all carry the word "alphasecret", so anything that shows them to B gives it away.
select tests.create_user('aaaaaaaa-1111-4111-8111-111111111111', 'a@example.test');
select tests.create_user('bbbbbbbb-2222-4222-8222-222222222222', 'b@example.test');
insert into public.models (id, provider_id, display_name, context_window, tier)
values ('groq:test-model', 'groq', 'Test model', 8192, 'fast');
select tests.seed('aaaaaaaa-1111-4111-8111-111111111111', 'a', 'alphasecret');
select tests.seed('bbbbbbbb-2222-4222-8222-222222222222', 'b', 'bravo');
-- Rows whose user has deleted their account: no one may see them.
insert into public.model_usage (owner_id, provider_id, model_id, purpose, outcome)
values (null, 'groq', 'groq:test-model', 'chat', 'ok');
insert into public.audit_logs (actor_id, action) values (null, 'account.delete');
select tests.act_as_service();
select public.complete_onboarding('aaaaaaaa-1111-4111-8111-111111111111', '2026-12-01');
select public.complete_onboarding('bbbbbbbb-2222-4222-8222-222222222222', '2026-12-01');
select tests.act_as_owner();

-- What each user owns, counted past RLS.
create table tests.owned as
select t.table_name, t.owner_col,
       tests.rows_of(t.table_name, t.owner_col, 'aaaaaaaa-1111-4111-8111-111111111111') as a_rows,
       tests.rows_of(t.table_name, t.owner_col, 'bbbbbbbb-2222-4222-8222-222222222222') as b_rows
from tests.tenancy t where t.kind = 'owner';
grant select on tests.owned to authenticated;

-- ── the catalogue ─────────────────────────────────────────────────────────────────────────
select set_eq(
  $$ select c.relname::text from pg_class c
     where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'p', 'v', 'm', 'f') $$,
  $$ select table_name from tests.tenancy $$,
  'every table and view in public is classified here, so the checks below cover it');

select is_empty(
  $$ select t.table_name from tests.tenancy t
     where t.kind = 'owner' and not exists (
       select 1 from information_schema.columns c
       where c.table_schema = 'public' and c.table_name = t.table_name
         and c.column_name = t.owner_col and c.udt_name = 'uuid') $$,
  'each user''s table has the uuid column that names its user');

select is_empty(
  $$ select p.tablename, p.policyname from pg_policies p
     where p.schemaname = 'public' and p.roles <> '{authenticated}'::name[] $$,
  'every policy applies to signed-in users only');

select is_empty(
  $$ select t.table_name from tests.tenancy t
     where not exists (
       select 1 from pg_policies p
       where p.schemaname = 'public' and p.tablename = t.table_name
         and p.permissive = 'RESTRICTIVE' and p.cmd = 'ALL'
         and p.qual = '( SELECT private.session_allowed() AS session_allowed)'
         and p.with_check = p.qual) $$,
  'every table also requires a session that is still signed in');

-- A policy on a user's table must begin with "owner = the caller", joined to anything else by
-- AND, in what it reads and in what it writes; a policy with neither would let every row by.
select is_empty(
  $$ select p.tablename, p.policyname from pg_policies p
     join tests.tenancy t on t.table_name = p.tablename and t.kind = 'owner'
     cross join lateral (
       select format('(%s = ( SELECT auth.uid() AS uid))', t.owner_col) as own) o
     where p.schemaname = 'public' and p.permissive = 'PERMISSIVE'
       and ((p.qual is null and p.with_check is null)
         or (p.qual is not null and p.qual <> o.own and p.qual not like '(' || o.own || ' AND %')
         or (p.with_check is not null and p.with_check <> o.own
             and p.with_check not like '(' || o.own || ' AND %')) $$,
  'every policy on a user''s table limits it to the caller''s own rows');

select is_empty(
  $$ select p.tablename, p.policyname from pg_policies p
     join tests.tenancy t on t.table_name = p.tablename and t.kind <> 'owner'
     where p.schemaname = 'public' and p.permissive = 'PERMISSIVE'
       and not (p.cmd = 'SELECT' and t.kind = 'catalogue' and p.qual = 'true')
       and not (coalesce(p.qual, p.with_check) = '( SELECT private.is_admin() AS is_admin)'
                and coalesce(p.with_check, p.qual) = '( SELECT private.is_admin() AS is_admin)') $$,
  'shared tables are read by everyone and changed, or read in the admin''s case, by admins only');

-- Files: 03_storage tries them; this pins the whole set of rules, so a new one is seen.
select set_eq(
  $$ select policyname::text, permissive, cmd, roles::text, qual, with_check from pg_policies
     where schemaname = 'storage' $$,
  $$ values
       ('nexus: read own files', 'PERMISSIVE', 'SELECT', '{authenticated}',
        '((bucket_id = ANY (ARRAY[''documents''::text, ''attachments''::text])) AND '
        '((storage.foldername(name))[1] = (( SELECT auth.uid() AS uid))::text))', null),
       ('nexus: delete own files', 'PERMISSIVE', 'DELETE', '{authenticated}',
        '((bucket_id = ANY (ARRAY[''documents''::text, ''attachments''::text])) AND '
        '((storage.foldername(name))[1] = (( SELECT auth.uid() AS uid))::text))', null),
       ('nexus: signed-in session only', 'RESTRICTIVE', 'ALL', '{authenticated}',
        '( SELECT private.session_allowed() AS session_allowed)',
        '( SELECT private.session_allowed() AS session_allowed)') $$,
  'stored files are read and deleted by the user whose folder they are in, and nothing else');

-- ── what users may write ──────────────────────────────────────────────────────────────────
select is_empty(
  $$ select t.table_name, x.priv from tests.tenancy t
     cross join unnest(array['INSERT', 'UPDATE']) as x (priv)
     where t.kind = 'owner'
       and has_column_privilege('authenticated', 'public.' || t.table_name, t.owner_col, x.priv) $$,
  'no user can write the column that says whose a row is');

select is_empty(
  $$ select distinct p.table_name from information_schema.column_privileges p
     join tests.tenancy t on t.table_name = p.table_name and t.kind = 'owner'
     join information_schema.columns c
       on c.table_schema = 'public' and c.table_name = t.table_name and c.column_name = t.owner_col
     where p.grantee = 'authenticated' and p.table_schema = 'public' and p.privilege_type = 'INSERT'
       and c.column_default is distinct from 'auth.uid()' $$,
  'a row a user adds belongs to them: its owner column defaults to the caller');

select set_eq(
  $$ select distinct p.table_name::text from information_schema.column_privileges p
     join tests.tenancy t on t.table_name = p.table_name and t.kind = 'owner'
     where p.grantee = 'authenticated' and p.table_schema = 'public'
       and p.privilege_type = 'UPDATE' $$,
  $$ select table_name from tests.writes $$,
  'the tables users may change are exactly the ones probed below');

select set_eq(
  $$ select t.table_name from tests.tenancy t
     where t.kind = 'owner'
       and has_table_privilege('authenticated', 'public.' || t.table_name, 'DELETE') $$,
  $$ select table_name from tests.deletes $$,
  'the tables users may delete from are exactly the ones probed below');

-- ── foreign keys ──────────────────────────────────────────────────────────────────────────
-- A key from one user's table to another pairs the owner columns, so even the secret key can't
-- link a row of A's to a row of B's.
select is_empty(
  $$ select k.conname from pg_constraint k
     join tests.tenancy f on ('public.' || f.table_name)::regclass = k.conrelid and f.kind = 'owner'
     join tests.tenancy r
       on ('public.' || r.table_name)::regclass = k.confrelid and r.kind = 'owner'
     where k.contype = 'f'
       and k.conname not in (select conname from tests.conversation_keys)
       and not exists (
         select 1 from unnest(k.conkey, k.confkey) as x (col, ref_col)
         where x.col = (select attnum from pg_attribute
                        where attrelid = k.conrelid and attname = f.owner_col)
           and x.ref_col = (select attnum from pg_attribute
                            where attrelid = k.confrelid and attname = r.owner_col)) $$,
  'every key between two users'' tables pairs the owner columns');

select set_eq(
  $$ select k.conname::text, pg_get_constraintdef(k.oid) from pg_constraint k
     where k.conname in (select conname from tests.conversation_keys) $$,
  $$ select conname, definition from tests.conversation_keys $$,
  'the keys that don''t pair owners keep both rows in one conversation');

select is_empty(
  $$ select k.conname from pg_constraint k
     join tests.tenancy f on ('public.' || f.table_name)::regclass = k.conrelid and f.kind = 'owner'
     where k.contype = 'f' and k.confrelid = 'auth.users'::regclass
       and k.conkey <> array[(select attnum from pg_attribute
                              where attrelid = k.conrelid and attname = f.owner_col)] $$,
  'a user''s table names a user only in its owner column');

-- A unique key is checked before the owner, so a user adding a row that collides with someone
-- else's learns the row exists. Keys on tables users add to include the owner column, except
-- these: each table's random id (SECURITY §3, accepted), and a knowledge base's documents, whose
-- collision the API checks is the caller's own (Phase 10).
select set_eq(
  $$ select k.conrelid::regclass::text, pg_get_constraintdef(k.oid) from pg_constraint k
     join tests.tenancy t on ('public.' || t.table_name)::regclass = k.conrelid and t.kind = 'owner'
     where k.contype in ('p', 'u')
       and exists (select 1 from information_schema.column_privileges p
                   where p.grantee = 'authenticated' and p.table_schema = 'public'
                     and p.table_name = t.table_name and p.privilege_type = 'INSERT')
       and not (select attnum from pg_attribute
                where attrelid = k.conrelid and attname = t.owner_col) = any (k.conkey) $$,
  $$ values ('conversations', 'PRIMARY KEY (id)'), ('knowledge_bases', 'PRIMARY KEY (id)'),
            ('memory_items', 'PRIMARY KEY (id)'), ('message_feedback', 'PRIMARY KEY (id)'),
            ('messages', 'PRIMARY KEY (id)'),
            ('messages', 'UNIQUE (id, conversation_id)'), ('projects', 'PRIMARY KEY (id)'),
            ('knowledge_base_documents', 'PRIMARY KEY (knowledge_base_id, document_id)') $$,
  'unique keys a user''s new row can collide with leave out the owner only where accepted');

-- ── reading ───────────────────────────────────────────────────────────────────────────────
select is_empty(
  $$ select table_name from tests.owned where a_rows = 0 or b_rows = 0 $$,
  'both users own rows in every user''s table, so the checks below can''t pass on empty tables');

select tests.act_as('aaaaaaaa-1111-4111-8111-111111111111');
select is_empty(
  $$ select table_name, a_rows, tests.all_rows(table_name) as visible from tests.owned
     where tests.all_rows(table_name) <> a_rows $$,
  'A sees every row of their own, in every table, and no one else''s');

select tests.act_as('bbbbbbbb-2222-4222-8222-222222222222');
select is_empty(
  $$ select table_name, b_rows, tests.all_rows(table_name) as visible from tests.owned
     where tests.all_rows(table_name) <> b_rows $$,
  'B sees every row of their own, in every table, and no one else''s');

-- ── changing and deleting ─────────────────────────────────────────────────────────────────
-- Run as B. Where the user may change a table, A's rows give "0 rows" (RLS hides them) and B's
-- own give at least one, so the probe is real; elsewhere the statement is refused outright.
create temporary table outcome on commit drop as
select o.table_name,
       tests.attempt(format('update public.%I set %s where %I = %L', o.table_name,
         coalesce(w.set_clause, format('%1$I = %1$I', o.owner_col)), o.owner_col,
         'aaaaaaaa-1111-4111-8111-111111111111')) as change_a,
       tests.attempt(format('update public.%I set %s where %I = %L', o.table_name,
         coalesce(w.set_clause, format('%1$I = %1$I', o.owner_col)), o.owner_col,
         'bbbbbbbb-2222-4222-8222-222222222222')) as change_own,
       tests.attempt(format('delete from public.%I where %I = %L', o.table_name, o.owner_col,
         'aaaaaaaa-1111-4111-8111-111111111111')) as delete_a,
       tests.attempt(format('delete from public.%I where %I = %L', o.table_name, o.owner_col,
         'bbbbbbbb-2222-4222-8222-222222222222')) as delete_own,
       tests.attempt(format('insert into public.%I (%I) values (%L)', o.table_name, o.owner_col,
         'aaaaaaaa-1111-4111-8111-111111111111')) as add_as_a,
       w.table_name is not null as writable,
       d.table_name is not null as deletable
from tests.owned o
left join tests.writes w on w.table_name = o.table_name
left join tests.deletes d on d.table_name = o.table_name;

select is_empty(
  $$ select table_name, change_a from outcome
     where change_a <> case when writable then 'ok 0' else '42501' end $$,
  'B can''t change any row of A''s, in any table');
select is_empty(
  $$ select table_name, change_own from outcome
     where writable and (change_own !~ '^ok [1-9]') $$,
  'while B can change their own rows where users may');
select is_empty(
  $$ select table_name, delete_a from outcome
     where delete_a <> case when deletable then 'ok 0' else '42501' end $$,
  'B can''t delete any row of A''s, in any table');
select is_empty(
  $$ select table_name, delete_own from outcome
     where deletable and (delete_own !~ '^ok [1-9]') $$,
  'while B can delete their own rows where users may');
select is_empty(
  $$ select table_name, add_as_a from outcome where add_as_a <> '42501' $$,
  'B can''t add a row in A''s name to any table');

-- ── linking to A's rows ───────────────────────────────────────────────────────────────────
-- Every way a user can point a row at another row, tried with A's ids ({t} = a) and, as the
-- control, B's own ({t} = b). Each runs as B.
create temporary table links (name text primary key, statement text not null) on commit drop;
insert into links values
  ('a message in the conversation',
   $$insert into public.messages (conversation_id, role, content)
     values ('{t}0000000-0000-4000-8000-000000000002', 'user', 'hi')$$),
  ('a reply under the message',
   $$insert into public.messages (conversation_id, parent_id, role, content)
     values ('b0000000-0000-4000-8000-000000000002', '{t}0000000-0000-4000-8000-000000000004',
             'user', 'hi')$$),
  ('feedback on the answer',
   $$insert into public.message_feedback (message_id, rating)
     values ('{t}0000000-0000-4000-8000-000000000006', -1)$$),
  ('a conversation in the project',
   $$insert into public.conversations (project_id)
     values ('{t}0000000-0000-4000-8000-000000000001')$$),
  ('moving a conversation into the project',
   $$update public.conversations set project_id = '{t}0000000-0000-4000-8000-000000000001'
     where id = 'b0000000-0000-4000-8000-000000000002'$$),
  ('the conversation''s latest message',
   $$update public.conversations set active_leaf_id = '{t}0000000-0000-4000-8000-000000000004'
     where id = 'b0000000-0000-4000-8000-000000000002'$$),
  ('a knowledge base in the project',
   $$insert into public.knowledge_bases (name, project_id)
     values ('x', '{t}0000000-0000-4000-8000-000000000001')$$),
  ('moving a knowledge base into the project',
   $$update public.knowledge_bases set project_id = '{t}0000000-0000-4000-8000-000000000001'
     where id = 'b0000000-0000-4000-8000-000000000011'$$),
  ('the document, in one''s own knowledge base',
   $$delete from public.knowledge_base_documents;
     insert into public.knowledge_base_documents (knowledge_base_id, document_id)
     values ('b0000000-0000-4000-8000-000000000011', '{t}0000000-0000-4000-8000-000000000009')$$),
  ('one''s own document, in the knowledge base',
   $$delete from public.knowledge_base_documents;
     insert into public.knowledge_base_documents (knowledge_base_id, document_id)
     values ('{t}0000000-0000-4000-8000-000000000011', 'b0000000-0000-4000-8000-000000000009')$$),
  ('a memory from the conversation',
   $$insert into public.memory_items (kind, content, source_conversation_id)
     values ('fact', 'x', '{t}0000000-0000-4000-8000-000000000002')$$),
  ('a memory from the message',
   $$insert into public.memory_items (kind, content, source_message_id)
     values ('fact', 'x', '{t}0000000-0000-4000-8000-000000000003')$$),
  ('a memory replaced by the memory',
   $$update public.memory_items set superseded_by = '{t}0000000-0000-4000-8000-000000000008'
     where id = 'b0000000-0000-4000-8000-000000000007'$$);

create function pg_temp.link(p_statement text, p_t text) returns text
language plpgsql as $$
begin
  -- A statement of two parts runs as one, so its first part can make room for the control.
  return tests.attempt(format('do $do$ begin %s; end $do$', replace(p_statement, '{t}', p_t)));
end $$;

select is_empty(
  $$ select name, pg_temp.link(statement, 'a') from links
     where pg_temp.link(statement, 'a') <> '23503' $$,
  'B can''t point a row of theirs at any row of A''s');
select is_empty(
  $$ select name, pg_temp.link(statement, 'b') from links
     where pg_temp.link(statement, 'b') <> 'ok 0' $$,
  'while each of those links works between B''s own rows');

-- ── functions ─────────────────────────────────────────────────────────────────────────────
select set_eq(
  $$ select n.nspname || '.' || p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')'
     from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname in ('public', 'private')
       and has_function_privilege('authenticated', p.oid, 'execute') $$,
  $$ values
       ('private.admin_database_size()'), ('private.admin_model_stats(p_days integer)'),
       ('private.any_words_query(p_config text, p_text text)'),
       ('private.attach_images(p_message_id uuid, p_attachment_ids uuid[])'),
       ('private.daily_message_cap()'), ('private.daily_web_search_cap()'),
       ('private.fair_share_cap(p_capacity_left real)'), ('private.is_admin()'),
       ('private.memory_candidates(p_query halfvec, p_model text, p_count integer)'),
       ('private.message_images(p_message_id uuid)'), ('private.my_sessions()'),
       ('private.open_turn(p_conversation_id uuid, p_capacity_left real)'),
       ('private.require_admin()'), ('private.session_allowed()'),
       ('private.text_search_config(p_name text)'),
       ('private.turn_context(p_conversation_id uuid, p_user_message_id uuid, '
        'p_assistant_message_id uuid)'),
       ('private.usage_limits()'),
       ('public.admin_database_size()'), ('public.admin_model_stats(p_days integer)'),
       ('public.begin_regenerate(p_conversation_id uuid, p_assistant_id uuid, '
        'p_capacity_left real)'),
       ('public.begin_turn(p_conversation_id uuid, p_parent_id uuid, p_content text, '
        'p_capacity_left real, p_query_embedding halfvec, p_embedding_model text, '
        'p_attachment_ids uuid[])'),
       ('public.daily_usage(p_capacity_left real)'), ('public.export_my_data()'),
       ('public.get_thread(p_leaf_id uuid)'),
       ('public.hybrid_search_chunks(p_query_text text, p_query_embedding halfvec, '
        'p_embedding_model text, p_document_ids uuid[], p_kb_ids uuid[], p_match_count integer, '
        'p_rrf_k integer, p_semantic_weight real, p_keyword_weight real)'),
       ('public.match_memories(p_query halfvec, p_model text, p_count integer)'),
       ('public.my_sessions()'), ('public.my_usage(p_days integer, p_capacity_left real)'),
       ('public.search_conversations(p_query text, p_limit integer)'),
       ('public.session_ok()'), ('public.switch_model(p_model_id text, p_enabled boolean)') $$,
  'the functions a signed-in user can run are exactly these, each checked below');

-- A definer function skips RLS, so each one users can run must find the caller itself.
select is_empty(
  $$ select p.oid::regprocedure from pg_proc p
     where p.pronamespace in ('public'::regnamespace, 'private'::regnamespace) and p.prosecdef
       and has_function_privilege('authenticated', p.oid, 'execute')
       and p.prosrc !~ 'auth\.uid\(\)|private\.require_admin\(\)' $$,
  'every definer function a user can run works from the caller''s own id, or needs an admin');

-- Each function users can run that reads data, called with A's ids. As A, the answer shows A's
-- rows (the probe is real); as B, nothing of A's: not the word, an id, A's user id or session.
create temporary table reads (name text primary key, query text not null) on commit drop;
insert into reads values
  ('get_thread', $$select jsonb_agg(t)::text from public.get_thread(tests.id('a', 6)) t$$),
  ('search_conversations',
   $$select jsonb_agg(t)::text from public.search_conversations('alphasecret', 20) t$$),
  ('hybrid_search_chunks, by document',
   $$select jsonb_agg(t)::text from public.hybrid_search_chunks(
       'alphasecret running', tests.unit(1), 'test-embedding@512',
       array[tests.id('a', 9)]) t$$),
  ('hybrid_search_chunks, by knowledge base',
   $$select jsonb_agg(t)::text from public.hybrid_search_chunks(
       'alphasecret running', tests.unit(1), 'test-embedding@512', null,
       array[tests.id('a', 11)]) t$$),
  ('hybrid_search_chunks, everything',
   $$select jsonb_agg(t)::text from public.hybrid_search_chunks(
       'alphasecret running', tests.unit(1), 'test-embedding@512') t$$),
  ('match_memories',
   $$select public.match_memories(tests.unit(1), 'test-embedding@512', 50)::text$$),
  ('export_my_data', $$select public.export_my_data()::text$$),
  ('my_sessions', $$select public.my_sessions()::text$$),
  ('my_usage', $$select public.my_usage(30, null)::text$$),
  ('daily_usage', $$select public.daily_usage(null)::text$$),
  ('memory_candidates',
   $$select private.memory_candidates(tests.unit(1), 'test-embedding@512', 50)::text$$),
  ('message_images', $$select private.message_images(tests.id('a', 3))::text$$),
  ('turn_context',
   $$select private.turn_context(tests.id('a', 2), tests.id('a', 5), tests.id('a', 6))::text$$);

-- What would give A's data away: the word, any of A's ids, A's user id, A's session, or A's
-- count of messages today (7; B's is 2).
create function pg_temp.shows_a(p_out text) returns boolean
language sql stable as $$
  select p_out ~ ('alphasecret|a0000000-0000-4000-8000-|aaaaaaaa-1111-4111-8111-111111111111|'
                  || tests.session_for('aaaaaaaa-1111-4111-8111-111111111111')
                  || '|"messages": 7\M');
$$;

select tests.act_as('aaaaaaaa-1111-4111-8111-111111111111');
select is_empty(
  $$ select name, tests.output(query) from reads where not pg_temp.shows_a(tests.output(query)) $$,
  'as A, every one of them shows A''s own data');
select tests.act_as('bbbbbbbb-2222-4222-8222-222222222222');
select is_empty(
  $$ select name, tests.output(query) from reads where pg_temp.shows_a(tests.output(query)) $$,
  'as B, none of them shows anything of A''s');

-- The functions that write, aimed at A's rows by B: each is refused, and nothing of A's moves.
select results_eq(
  $$ select tests.attempt(x.statement) from (values
       (1, $s$select public.begin_turn(tests.id('a', 2), tests.id('a', 4), 'hi')$s$),
       (2, $s$select public.begin_turn(tests.id('b', 2), tests.id('a', 4), 'hi')$s$),
       (3, $s$select public.begin_regenerate(tests.id('a', 2), tests.id('a', 4))$s$),
       (4, $s$select private.attach_images(tests.id('b', 5), array[tests.id('a', 14)])$s$),
       (5, $s$select private.attach_images(tests.id('a', 5), array[tests.id('b', 14)])$s$),
       (6, $s$select private.open_turn(tests.id('a', 2))$s$),
       (7, $s$select public.switch_model('groq:test-model', false)$s$),
       (8, $s$select public.admin_model_stats(7)$s$),
       (9, $s$select public.admin_database_size()$s$)) as x (n, statement)
     order by x.n $$,
  $$ values ('P0002'), ('P0002'), ('P0002'), ('P0002'), ('P0002'), ('P0002'), ('42501'),
            ('42501'), ('42501') $$,
  'B can''t start a turn, regenerate, attach images or run an admin task on A''s data');
select results_eq(
  $$ select tests.attempt(x.statement) from (values
       (1, $s$select private.attach_images(tests.id('b', 5), array[tests.id('b', 14)])$s$),
       (2, $s$select private.open_turn(tests.id('b', 2))$s$)) as x (n, statement)
     order by x.n $$,
  $$ values ('ok 1'), ('ok 1') $$,
  'while B can attach their own image and open a turn in their own conversation');

select tests.act_as_owner();
select is_empty(
  $$ select table_name from tests.owned
     where a_rows <> tests.rows_of(table_name, owner_col,
                                   'aaaaaaaa-1111-4111-8111-111111111111') $$,
  'after all of that, every row of A''s is still there');

select * from finish();
rollback;
