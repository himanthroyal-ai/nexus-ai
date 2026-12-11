-- NEXUS AI: chat search for the sidebar (Phase 3; DATABASE_DESIGN §5).
-- Finds the caller's conversations whose title contains the text typed, or whose messages
-- contain its words (full-text search, 'simple' configuration: no stemming, any language).
-- Security invoker: row-level security limits it to the caller's own rows.

create function public.search_conversations(p_query text, p_limit integer default 20)
returns table (
  id uuid,
  title text,
  pinned boolean,
  archived_at timestamptz,
  project_id uuid,
  model_preference text,
  created_at timestamptz,
  updated_at timestamptz,
  -- Words around the best match in a message, the matched words between U+E000 and U+E001;
  -- null when only the title matched.
  snippet text
)
language plpgsql
stable
security invoker
set search_path = ''
as $$
#variable_conflict use_column
declare
  v_query text := btrim(coalesce(p_query, ''));
  v_limit integer := least(greatest(coalesce(p_limit, 20), 1), 50);
  v_tsquery tsquery;
  v_pattern text;
  v_headline text := format(
    'MaxFragments=1, MaxWords=20, MinWords=6, StartSel="%s", StopSel="%s"',
    chr(57344), chr(57345));
begin
  if (select auth.uid()) is null then
    raise exception 'not_signed_in' using errcode = '42501';
  end if;
  if char_length(v_query) = 0 or char_length(v_query) > 200 then
    raise exception 'invalid_query' using errcode = '22023';
  end if;

  -- Quotes, OR and -word work as in web search engines; any input is valid.
  v_tsquery := websearch_to_tsquery('simple'::regconfig, v_query);
  -- The title contains the text typed. LIKE's own wildcards in it match literally.
  v_pattern := '%' || replace(replace(replace(v_query, '\', '\\'), '%', '\%'), '_', '\_') || '%';

  return query
  with hits as (
    select m.conversation_id, max(ts_rank(m.fts, v_tsquery)) as rank
    from public.messages m
    where m.fts @@ v_tsquery
      and m.role in ('user', 'assistant')
    group by m.conversation_id
  )
  select
    c.id, c.title, c.pinned, c.archived_at, c.project_id, c.model_preference,
    c.created_at, c.updated_at,
    (
      select ts_headline('simple'::regconfig, left(m.content, 20000), v_tsquery, v_headline)
      from public.messages m
      where m.conversation_id = c.id
        and m.fts @@ v_tsquery
        and m.role in ('user', 'assistant')
      order by ts_rank(m.fts, v_tsquery) desc, m.created_at desc
      limit 1
    )
  from public.conversations c
  left join hits h on h.conversation_id = c.id
  where c.archived_at is null
    and (c.title ilike v_pattern or h.conversation_id is not null)
  -- Title matches first, then the best message matches, then the most recent.
  order by (c.title ilike v_pattern) desc, coalesce(h.rank, 0) desc, c.updated_at desc, c.id desc
  limit v_limit;
end;
$$;
revoke execute on function public.search_conversations(text, integer) from public, anon;
grant execute on function public.search_conversations(text, integer) to authenticated, service_role;
