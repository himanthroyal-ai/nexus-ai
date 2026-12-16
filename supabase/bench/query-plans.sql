-- NEXUS AI: the busiest queries' plans on a realistic amount of data (Phase 12, task 4).
-- Local stack only. Loads 20 accounts (one heavy: 2,000 conversations, 40,000 messages, 500
-- memories, 15,000 document passages), explains the queries as that person, through the same
-- row-level security a request meets, and rolls everything back. Run it with
--   docker exec -i supabase_db_nexus-ai psql -U supabase_admin -d postgres -X -q \
--     < supabase/bench/query-plans.sql > plans.txt 2> nested-plans.txt
-- Plans inside functions arrive as notices (auto_explain), in the second file. A rolled-back
-- load leaves dead rows: `vacuum` the tables between runs, or the plans count them too.
\set ON_ERROR_STOP on
\timing off
begin;

-- 20 accounts: u0 is a heavy user, the rest ordinary ones beside it.
create temp table seed_users on commit drop as
select i, md5('nexus-plan-user-' || i)::uuid as id,
       md5('nexus-plan-session-' || i)::uuid as session_id,
       case when i = 0 then 2000 else 100 end as conversations,
       case when i = 0 then 100 else 5 end as documents,
       case when i = 0 then 150 else 100 end as chunks_per_document,
       case when i = 0 then 500 else 100 end as memories
from generate_series(0, 19) i;

insert into auth.users (id, instance_id, aud, role, email, raw_app_meta_data, raw_user_meta_data,
                        email_confirmed_at, created_at, updated_at)
select id, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
       'plan-' || i || '@example.test', '{"provider":"email"}', '{}', now(),
       now() - interval '200 days', now()
from seed_users;
insert into auth.sessions (id, user_id, aal, created_at, updated_at)
select session_id, id, 'aal1', now(), now() from seed_users;
update public.profiles p
set onboarded_at = now(), age_confirmed_at = now(), terms_accepted_at = now(),
       terms_version = '2026-12-01'
from seed_users s where p.id = s.id;

-- Bulk rows without the per-row limit triggers; check constraints still apply.
set local session_replication_role = replica;

-- A vocabulary with a skewed frequency, as real text has: w0 is common, w2999 rare.
create function pg_temp.words(n int, seed float8) returns text language sql volatile as $$
  select string_agg('w' || floor(3000 * power(random(), 3))::int, ' ')
  from generate_series(1, n + 0 * seed::int) g
$$;
create function pg_temp.vec(seed float8) returns halfvec language sql volatile as $$
  select (select array_agg(random() - 0.5 + 0 * seed) from generate_series(1, 512))::halfvec(512)
$$;

insert into public.projects (id, owner_id, name, created_at, updated_at)
select md5(s.id::text || 'project' || p)::uuid, s.id, 'Project ' || p,
       now() - interval '150 days', now()
from seed_users s, generate_series(1, 10) p;

insert into public.conversations (id, owner_id, project_id, title, pinned, created_at, updated_at,
                                  active_leaf_id)
select md5(s.id::text || 'c' || c)::uuid, s.id,
       case when c % 4 = 0 then md5(s.id::text || 'project' || (1 + c % 10))::uuid end,
       pg_temp.words(5, c), c % 97 = 0,
       now() - (c % 180) * interval '1 day' - interval '1 hour',
       now() - (c % 180) * interval '1 day',
       md5(s.id::text || 'c' || c || 'm20')::uuid
from seed_users s, generate_series(1, s.conversations) c;

insert into public.messages (id, conversation_id, owner_id, parent_id, role, content, status,
                             model, provider, input_tokens, output_tokens, created_at, updated_at)
select md5(s.id::text || 'c' || c || 'm' || m)::uuid, md5(s.id::text || 'c' || c)::uuid, s.id,
       case when m > 1 then md5(s.id::text || 'c' || c || 'm' || (m - 1))::uuid end,
       case when m % 2 = 1 then 'user' else 'assistant' end,
       pg_temp.words(case when m % 2 = 1 then 25 else 110 end, m), 'complete',
       case when m % 2 = 0 then 'llama-3.3-70b-versatile' end, case when m % 2 = 0 then 'groq' end,
       case when m % 2 = 0 then 900 end, case when m % 2 = 0 then 300 end,
       now() - (c % 180) * interval '1 day' - interval '1 hour' + m * interval '1 minute',
       now() - (c % 180) * interval '1 day'
from seed_users s, generate_series(1, s.conversations) c, generate_series(1, 20) m;

insert into public.memory_items (id, owner_id, kind, content, embedding, embedding_model,
                                 importance,
                                 confidence, created_at, updated_at)
select md5(s.id::text || 'mem' || k)::uuid, s.id,
       (array['preference', 'fact', 'episodic', 'instruction'])[1 + k % 4], pg_temp.words(12, k),
       pg_temp.vec(k), 'plan-model', 0.5, 0.8, now() - (k % 120) * interval '1 day', now()
from seed_users s, generate_series(1, s.memories) k;

insert into public.documents (id, owner_id, title, filename, mime_type, size_bytes, sha256,
                              storage_path,
                              status, parser, page_count, chunk_count, token_count, language,
                              created_at, updated_at)
select md5(s.id::text || 'doc' || d)::uuid, s.id, 'Document ' || d, 'document-' || d || '.pdf',
       'application/pdf', 400000, encode(sha256((s.id::text || d)::bytea), 'hex'),
       s.id || '/' || md5(s.id::text || 'doc' || d), 'ready', 'pdf', 30, s.chunks_per_document,
       s.chunks_per_document * 200, 'en', now() - (d % 90) * interval '1 day', now()
from seed_users s, generate_series(1, s.documents) d;

insert into public.document_chunks (id, document_id, owner_id, ordinal, content, token_count,
                                    page_start, page_end, heading_path, char_start, char_end,
                                    fts_config, embedding,
                                    embedding_model)
select md5(s.id::text || 'doc' || d || 'k' || k)::uuid, md5(s.id::text || 'doc' || d)::uuid,
       s.id, k,
       pg_temp.words(150, k), 200, 1 + k / 5, 1 + k / 5, 'Chapter ' || (1 + k / 20), k * 1000,
       k * 1000 + 999, 'english', pg_temp.vec(k), 'plan-model'
from seed_users s, generate_series(1, s.documents) d,
     generate_series(0, s.chunks_per_document - 1) k;

insert into public.user_daily_usage (user_id, day, messages, tokens)
select s.id, (now() at time zone 'utc')::date - g, 20 + g % 30, 40000
from seed_users s, generate_series(1, 90) g;

set local session_replication_role = origin;
analyze auth.users, auth.sessions, public.profiles, public.user_preferences, public.projects,
        public.conversations, public.messages, public.memory_items, public.documents,
        public.document_chunks, public.user_daily_usage;

select 'rows' as what, (select count(*) from public.conversations) as conversations,
       (select count(*) from public.messages) as messages,
       (select count(*) from public.memory_items) as memories,
       (select count(*) from public.document_chunks) as chunks;

-- From here on, as the heavy user, through the same rules a request meets.
select id as u0, session_id as s0 from seed_users where i = 0 \gset
select md5(:'u0' || 'c' || 1)::uuid as c1 \gset
select pg_temp.vec(1)::text as qvec \gset

set local auto_explain.log_min_duration = 0;
set local auto_explain.log_analyze = on;
set local auto_explain.log_buffers = on;
set local auto_explain.log_timing = on;
set local auto_explain.log_nested_statements = on;
set local auto_explain.log_level = notice;
select set_config('request.jwt.claims', json_build_object('sub', :'u0', 'role', 'authenticated',
       'session_id', :'s0', 'aal', 'aal1')::text, true);
set local role authenticated;

\echo '=== PLAN sidebar: the conversation list'
explain (analyze, buffers, costs off)
select id, title, pinned, archived_at, project_id, model_preference, created_at, updated_at
from public.conversations where owner_id = :'u0' and archived_at is null
order by pinned desc, updated_at desc, id desc limit 50;

\echo '=== PLAN messages: a conversation'
explain (analyze, buffers, costs off)
select id, parent_id, role, content from public.messages
where conversation_id = :'c1' and role = any (array['user', 'assistant'])
order by created_at desc, id desc limit 500;

\echo '=== PLAN projects with their conversation counts'
explain (analyze, buffers, costs off)
select p.id, p.name,
       (select count(*) from public.conversations c
        where c.project_id = p.id and c.owner_id = p.owner_id)
from public.projects p order by p.name, p.id limit 50;

\echo '=== PLAN documents'
explain (analyze, buffers, costs off)
select id, title, status from public.documents order by created_at desc, id limit 50;

\echo '=== PLAN memories'
explain (analyze, buffers, costs off)
select id, kind, content from public.memory_items
where (expires_at is null or expires_at > now()) and superseded_by is null
order by pinned desc, created_at desc, id limit 100;

-- As private.limit_messages counts, for each message saved.
\echo '=== PLAN the message limit trigger count (one sent message)'
explain (analyze, buffers, costs off)
select count(*) filter (where m.role = 'user'), count(*) from public.messages m
where m.owner_id = :'u0'
  and m.created_at >= date_trunc('day', now() at time zone 'utc') at time zone 'utc';

\echo '=== PLAN the conversation limit trigger count (one new conversation)'
explain (analyze, buffers, costs off)
select count(*) from public.conversations c where c.owner_id = :'u0';

\echo '=== NESTED daily_usage'
select public.daily_usage(p_capacity_left => null) is not null as ok;
\echo '=== NESTED my_usage'
select public.my_usage(p_days => 30, p_capacity_left => null) is not null as ok;
\echo '=== NESTED search_conversations (a common word, then a rare one)'
select count(*) from public.search_conversations(p_query => 'w5', p_limit => 20);
select count(*) from public.search_conversations(p_query => 'w2500', p_limit => 20);
\echo '=== NESTED match_memories'
select count(*) from public.match_memories(p_query => :'qvec'::halfvec(512),
       p_model => 'plan-model', p_count => 8);
\echo '=== NESTED hybrid_search_chunks (all of u0''s documents)'
select count(*) from public.hybrid_search_chunks(p_query_text => 'w40 w900',
       p_query_embedding => :'qvec'::halfvec(512), p_embedding_model => 'plan-model',
       p_document_ids => (select array_agg(id) from public.documents), p_kb_ids => null,
       p_match_count => 8);
\echo '=== END'

rollback;
