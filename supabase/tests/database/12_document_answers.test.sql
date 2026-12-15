-- Answers from documents (Phase 6): the passages an answer cites are saved by the server, a
-- deleted passage leaves no copy behind, a conversation that used private context stays
-- private, and the search scores every passage it returns.
--   P = 12121212-…, Q = 34343434-…; conversations c3…01 and c3…02
begin;
\ir _helpers.psql

select plan(18);

-- One passage for insert_document_chunks.
create function tests.chunk(p_ordinal integer, p_content text, p_vector extensions.halfvec)
returns jsonb
language sql immutable as $$
  select jsonb_build_object(
    'ordinal', p_ordinal, 'content', p_content, 'token_count', 10, 'char_start', 0,
    'char_end', char_length(p_content), 'flagged', false, 'embedding', p_vector::text);
$$;

-- A ready text document with these passages.
create function tests.ready_document(p_owner uuid, p_title text, p_chunks jsonb) returns uuid
language plpgsql as $$
declare
  v_id uuid;
begin
  v_id := (public.create_document(
    p_owner, p_title, p_title || '.txt', 'text/plain', 1000,
    encode(sha256(convert_to(p_title, 'UTF8')), 'hex'), 'test 1', null, 'en', 'english',
    jsonb_array_length(p_chunks), 30) -> 'document' ->> 'id')::uuid;
  perform public.insert_document_chunks(p_owner, v_id, 'test-embedding@512', p_chunks);
  perform public.finish_document(p_owner, v_id);
  return v_id;
end $$;

create function tests.chunk_id(p_title text, p_ordinal integer) returns uuid
language sql stable as $$
  select c.id from public.document_chunks c join public.documents d on d.id = c.document_id
  where d.title = p_title and c.ordinal = p_ordinal;
$$;

-- A chunk citation, as the Worker sends it.
create function tests.cite(p_ordinal integer, p_chunk uuid, p_title text, p_quote text)
returns jsonb
language sql immutable as $$
  select jsonb_build_object('source_type', 'chunk', 'ordinal', p_ordinal, 'chunk_id', p_chunk,
                            'title', p_title, 'quote', p_quote, 'verified', true);
$$;

grant execute on all functions in schema tests to authenticated, service_role;

-- ── fixtures ──────────────────────────────────────────────────────────────────────────────
select tests.create_user('12121212-1212-4212-8212-121212121212', 'p@example.test');
select tests.create_user('34343434-3434-4434-8434-343434343434', 'q@example.test');
select tests.act_as_service();
select public.complete_onboarding('12121212-1212-4212-8212-121212121212', '2026-12-01');
select public.complete_onboarding('34343434-3434-4434-8434-343434343434', '2026-12-01');
select tests.ready_document('12121212-1212-4212-8212-121212121212', 'Handbook',
  jsonb_build_array(
    tests.chunk(0, 'Late returns cost 50 rupees a day.', tests.unit(1)),
    tests.chunk(1, 'Members may bring two guests.', tests.unit(1, 2, 0.1)),
    tests.chunk(2, 'Gamma rays are not covered here.', tests.unit(5))));
select tests.ready_document('12121212-1212-4212-8212-121212121212', 'Rota',
  jsonb_build_array(tests.chunk(0, 'Volunteers sign in at the desk.', tests.unit(3))));
select tests.ready_document('34343434-3434-4434-8434-343434343434', 'Secret',
  jsonb_build_array(tests.chunk(0, 'Q''s own passage.', tests.unit(1))));

select tests.act_as('12121212-1212-4212-8212-121212121212');
insert into public.conversations (id) values
  ('c3000000-0000-4000-8000-000000000001'), ('c3000000-0000-4000-8000-000000000002');
insert into tests.turns values
  ('p1', public.begin_turn('c3000000-0000-4000-8000-000000000001', null, 'Late fees?')),
  ('p2', public.begin_turn('c3000000-0000-4000-8000-000000000002', null, 'Hello'));

-- ── who may call what ─────────────────────────────────────────────────────────────────────
select ok(
  not has_function_privilege('authenticated',
    'public.finalize_turn(uuid, uuid, text, text, jsonb, jsonb, jsonb, boolean)', 'execute')
  and has_function_privilege('service_role',
    'public.finalize_turn(uuid, uuid, text, text, jsonb, jsonb, jsonb, boolean)', 'execute'),
  'only the server finalizes turns');

-- ── private context ───────────────────────────────────────────────────────────────────────
select is(
  (select result ->> 'private_context' from tests.turns where name = 'p1'), 'false',
  'a new conversation is not private context, and the turn learns so');
select throws_ok(
  $$ update public.conversations set private_context = false
     where id = 'c3000000-0000-4000-8000-000000000001' $$,
  '42501', null, 'users can''t change whether a conversation is private context');

-- ── an answer saves the passages it cited ─────────────────────────────────────────────────
select tests.act_as_service();
select lives_ok(
  format($$ select public.finalize_turn(%L, %L, 'Late returns cost 50 rupees a day. [1]',
              'complete', %L, %L, '{}', true) $$,
         '12121212-1212-4212-8212-121212121212', tests.turn_id('p1', 'assistant_message_id'),
         jsonb_build_array(
           tests.cite(1, tests.chunk_id('Handbook', 0), 'Handbook', 'Late returns cost 50'),
           tests.cite(2, tests.chunk_id('Secret', 0), 'Secret', 'Q''s own passage.'),
           tests.cite(3, gen_random_uuid(), 'Gone', 'A deleted passage.'),
           -- Not checked: the passage is in another language than the answer.
           tests.cite(4, tests.chunk_id('Handbook', 0), 'Handbook', 'Late returns')
             || '{"verified": null}',
           -- Sent without the field.
           tests.cite(5, tests.chunk_id('Handbook', 0), 'Handbook', 'Late returns')
             - 'verified'),
         '{"items": [{"id": "citations", "label": "1 of 1 citations checked", '
           || '"status": "pass"}]}'),
  'an answer saves, even citing a passage deleted meanwhile or someone else''s');
select results_eq(
  $$ select ordinal, chunk_id, title, quote, verified from public.message_citations
     where message_id = tests.turn_id('p1', 'assistant_message_id') and ordinal <= 3
     order by ordinal $$,
  $$ values (1::smallint, tests.chunk_id('Handbook', 0), 'Handbook'::text,
             'Late returns cost 50'::text, true),
            (2::smallint, null::uuid, null, null, true),
            (3::smallint, null::uuid, null, null, true) $$,
  'with its link, title and quote only for the owner''s passage that still exists');
select results_eq(
  $$ select ordinal, verified from public.message_citations
     where message_id = tests.turn_id('p1', 'assistant_message_id') and ordinal > 3
     order by ordinal $$,
  $$ values (4::smallint, null::boolean), (5::smallint, false) $$,
  'a citation sent as not checked (another language) stays so; one sent without it is unconfirmed');
select is(
  (select checks -> 'items' -> 0 ->> 'label' from public.messages
   where id = tests.turn_id('p1', 'assistant_message_id')),
  '1 of 1 citations checked', 'and what the server checked');
select is(
  (select private_context from public.conversations
   where id = 'c3000000-0000-4000-8000-000000000001'),
  true, 'an answer written from private context makes the conversation private context');

select tests.act_as('12121212-1212-4212-8212-121212121212');
insert into tests.turns values
  ('p3', public.begin_turn('c3000000-0000-4000-8000-000000000001',
                           tests.turn_id('p1', 'assistant_message_id'), 'And guests?'));
select is(
  (select result ->> 'private_context' from tests.turns where name = 'p3'), 'true',
  'so its next turn knows its history is private');

select tests.act_as_service();
select public.finalize_turn('12121212-1212-4212-8212-121212121212',
  tests.turn_id('p2', 'assistant_message_id'), 'Hi there', 'complete');
select is(
  (select private_context from public.conversations
   where id = 'c3000000-0000-4000-8000-000000000002'),
  false, 'any other answer leaves it as it was');

-- ── deleting a cited document ─────────────────────────────────────────────────────────────
select public.finalize_turn('12121212-1212-4212-8212-121212121212',
  tests.turn_id('p3', 'assistant_message_id'), 'They sign in at the desk. [1]', 'complete',
  jsonb_build_array(tests.cite(1, tests.chunk_id('Rota', 0), 'Rota', 'Volunteers sign in')));

select tests.act_as('12121212-1212-4212-8212-121212121212');
delete from public.documents where title = 'Handbook';
select results_eq(
  $$ select chunk_id, title, quote, verified from public.message_citations
     where message_id = tests.turn_id('p1', 'assistant_message_id') and ordinal = 1 $$,
  $$ values (null::uuid, null::text, null::text, true) $$,
  'deleting a cited document through the Data API leaves no copy of its text in citations');

select tests.act_as_service();
select public.delete_document('12121212-1212-4212-8212-121212121212',
  (select id from public.documents where title = 'Rota'));
select results_eq(
  $$ select chunk_id, title, quote from public.message_citations
     where message_id = tests.turn_id('p3', 'assistant_message_id') $$,
  $$ values (null::uuid, null::text, null::text) $$,
  'and neither does deleting it through the server');
select is(
  (select count(*)::int from public.message_citations
   where message_id in (tests.turn_id('p1', 'assistant_message_id'),
                        tests.turn_id('p3', 'assistant_message_id'))),
  6, 'the citations themselves stay, so an answer can say its source was deleted');

select tests.act_as_owner();
update public.message_citations set quote = 'kept'
where message_id = tests.turn_id('p1', 'assistant_message_id') and ordinal = 2;
select is(
  (select quote from public.message_citations
   where message_id = tests.turn_id('p1', 'assistant_message_id') and ordinal = 2),
  'kept', 'other changes to a citation are left alone');

-- ── the search scores every passage it returns ────────────────────────────────────────────
select tests.act_as_service();
select tests.ready_document('12121212-1212-4212-8212-121212121212', 'Physics',
  jsonb_build_array(
    tests.chunk(0, 'Alpha particles.', tests.unit(1)),
    tests.chunk(1, 'Beta decay.', tests.unit(1, 2, 0.1)),
    tests.chunk(2, 'Gamma rays and their uses.', tests.unit(5))));
select tests.act_as('12121212-1212-4212-8212-121212121212');
-- Two passages are nearest the embedding; the third is found by its words alone.
select results_eq(
  $$ select ordinal, keyword_rank, semantic_rank, round(similarity::numeric, 2)
     from public.hybrid_search_chunks('gamma', tests.unit(1), 'test-embedding@512',
                                      p_match_count => 1, p_semantic_weight => 0) $$,
  $$ values (2, 1, null::integer, 0.00) $$,
  'a passage found by its words alone still comes with its similarity to the question');
select is(
  (select round(similarity::numeric, 2)
   from public.hybrid_search_chunks('alpha', tests.unit(1), 'test-embedding@512')
   where ordinal = 0),
  1.00, 'as does one found by both');
select is(
  (select count(*)::int
   from public.hybrid_search_chunks('alpha', tests.unit(1), 'another-model@512')
   where similarity is not null),
  0, 'but not one embedded by another model');
select is(
  (select count(*)::int from public.hybrid_search_chunks('alpha') where similarity is null),
  1, 'nor any, without an embedding');

select * from finish();
rollback;
