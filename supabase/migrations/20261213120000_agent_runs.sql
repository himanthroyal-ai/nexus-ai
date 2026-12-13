-- NEXUS AI: agent runs (Phase 7, ARCHITECTURE §5.3). A run that uses tools is saved as it
-- goes, so it can pause for the user's approval or for the next request, and carry on where
-- it stopped. Runs and their steps are written only by the Worker (secret key), and a
-- decision on a call is taken only for the run's owner, checked here. Users read their own
-- runs and steps, but not the state a run resumes from.

-- ── agent_runs ────────────────────────────────────────────────────────────────────────────
alter table public.agent_runs
  -- paused: saved when a request ran short of room; the browser opens the next one at once.
  drop constraint agent_runs_status_check,
  add constraint agent_runs_status_check check (status in (
    'planning', 'running', 'awaiting_approval', 'paused', 'succeeded', 'failed', 'cancelled')),
  -- What the Worker carries on from: the run's messages so far, and its counters. Dropped when
  -- the run ends.
  add column state jsonb check (
    state is null or (jsonb_typeof(state) = 'object' and octet_length(state::text) <= 524288)),
  add column tool_calls integer not null default 0 check (tool_calls >= 0),
  -- The passages the answer may cite, in the order they are numbered: the first is [1].
  add column passage_ids uuid[] not null default '{}' check (cardinality(passage_ids) <= 500),
  -- Why a run ended as it did: a limit reached, its answer stopped, a request that died.
  add column error_code text check (error_code ~ '^[a-z_]{1,64}$'),
  add constraint agent_runs_finished_check
    check ((status in ('succeeded', 'failed', 'cancelled')) = (finished_at is not null)),
  add constraint agent_runs_ended_state_check
    check (status not in ('succeeded', 'failed', 'cancelled') or state is null);

-- For the hourly cleanup: runs left unfinished, and runs that ended long ago.
create index agent_runs_unfinished_idx on public.agent_runs (updated_at)
  where status in ('planning', 'running', 'awaiting_approval', 'paused');
create index agent_runs_finished_idx on public.agent_runs (finished_at)
  where finished_at is not null;

-- Users read their own runs, all but the state a run resumes from.
revoke select on public.agent_runs from authenticated;
grant select (id, owner_id, conversation_id, message_id, goal, plan, status, iterations,
              max_iterations, tool_calls, passage_ids, error_code, trace_id, started_at,
              finished_at, created_at, updated_at)
  on public.agent_runs to authenticated;

-- ── tool_executions: the steps of a run ───────────────────────────────────────────────────
alter table public.tool_executions
  -- A call to a name that is no tool has no definition: tool_name keeps what was called.
  alter column tool_id drop not null,
  drop constraint tool_executions_status_check,
  add constraint tool_executions_status_check check (status in (
    'awaiting_approval', 'running', 'succeeded', 'failed', 'denied', 'timeout', 'cancelled')),
  -- The plan, a call to a tool, or the check of the answer against what the tools found.
  add column kind text not null default 'tool' check (kind in ('plan', 'tool', 'check')),
  add column tool_name text check (char_length(tool_name) between 1 and 64),
  -- The model's id for the call, which its result answers.
  add column call_id text check (char_length(call_id) between 1 and 128),
  -- The step in a line, for the timeline: "Found 3 passages in 2 documents".
  add column summary text check (char_length(summary) <= 300),
  -- The exact action the user approves or denies, for a call that changes things.
  add column action text check (char_length(action) between 1 and 600),
  add column error_code text check (error_code in (
    'unknown_tool', 'bad_arguments', 'timeout', 'cancelled', 'failed', 'denied')),
  add constraint tool_executions_input_size_check check (octet_length(input::text) <= 16384),
  add constraint tool_executions_step_max_check check (step < 500),
  -- A call names its tool once: by definition, or by the name called when there is none.
  add constraint tool_executions_tool_check check (
    case kind
      when 'tool' then (tool_id is null) <> (tool_name is null)
      else tool_id is null and tool_name is null and call_id is null and action is null
    end),
  add constraint tool_executions_approval_check
    check (status <> 'awaiting_approval' or action is not null);

-- ── An answer that stops ends its run ─────────────────────────────────────────────────────
-- An answer the user stopped, or one the next turn closed (private.open_turn), ends the run
-- writing it, whatever it was waiting for; an answer that failed fails it. Users may not
-- write runs, so this runs as the table owner.
create function private.end_answer_runs()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.tool_executions e
  set status = 'cancelled', error_code = 'cancelled'
  from public.agent_runs r
  where r.message_id = new.id
    and r.status in ('planning', 'running', 'awaiting_approval', 'paused')
    and e.run_id = r.id
    and e.status in ('awaiting_approval', 'running');

  update public.agent_runs r
  set status = case new.status when 'error' then 'failed' else 'cancelled' end,
      error_code = coalesce(
        r.error_code, case new.status when 'error' then 'answer_failed' else 'stopped' end),
      state = null,
      finished_at = now()
  where r.message_id = new.id
    and r.status in ('planning', 'running', 'awaiting_approval', 'paused');
  return null;
end;
$$;
revoke execute on function private.end_answer_runs() from public;

create trigger end_answer_runs
  after update of status on public.messages
  for each row
  when (old.status in ('pending', 'streaming') and new.status in ('cancelled', 'error'))
  execute function private.end_answer_runs();

-- ── agent_checkpoint: a run's progress, saved in one round trip (system) ──────────────────
-- The Worker saves a run as it goes, in batches: when it pauses (for approval, or for the next
-- request), when it ends, and every few steps between.
-- - p_run: the run's status (running, awaiting_approval, paused, succeeded, failed or
--   cancelled), and any of plan, iterations, tool_calls, passage_ids, state and error_code.
--   The first checkpoint starts the run, for an answer still being written: it also gives
--   conversation_id, message_id, goal, trace_id and max_iterations.
-- - p_steps: up to 50 steps to add, or to change while unfinished, by their number. Each has
--   kind, tool (the name the model called), call_id, input, output, summary, action, status,
--   error_code, error and latency_ms.
-- - p_answer: the answer's text so far, kept with its message while the run waits.
-- A run waiting for approval waits on exactly one step. A run that ends cancels the steps it
-- left unfinished and drops its state. Returns the run's status: a run that had already
-- ended (its answer was stopped) stays as it was, which tells the Worker to stop.
create function public.agent_checkpoint(
  p_owner_id uuid,
  p_run_id uuid,
  p_run jsonb,
  p_steps jsonb default '[]'::jsonb,
  p_answer text default null
)
returns text
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_status text := p_run ->> 'status';
  v_ended boolean := v_status in ('succeeded', 'failed', 'cancelled');
  -- A run waits for approval on exactly one step, and only while it awaits approval.
  v_must_wait integer := case when v_status = 'awaiting_approval' then 1 else 0 end;
  v_run public.agent_runs;
  v_waiting integer;
begin
  if p_owner_id is null or p_run_id is null
     or jsonb_typeof(p_run) is distinct from 'object'
     or v_status is null
     or v_status not in (
       'running', 'awaiting_approval', 'paused', 'succeeded', 'failed', 'cancelled')
     or jsonb_typeof(p_steps) is distinct from 'array'
     or jsonb_array_length(p_steps) > 50 then
    raise exception 'invalid_checkpoint' using errcode = '22023';
  end if;

  select * into v_run from public.agent_runs r where r.id = p_run_id for update;
  if not found then
    -- The first checkpoint starts the run, for the owner's answer still being written.
    if not exists (
      select 1 from public.messages m
      where m.id = (p_run ->> 'message_id')::uuid
        and m.conversation_id = (p_run ->> 'conversation_id')::uuid
        and m.owner_id = p_owner_id
        and m.role = 'assistant'
        and m.status in ('pending', 'streaming')
    ) then
      raise exception 'answer_not_open' using errcode = 'P0001';
    end if;
    insert into public.agent_runs (
      id, owner_id, conversation_id, message_id, goal, trace_id, max_iterations, status)
    values (
      p_run_id, p_owner_id, (p_run ->> 'conversation_id')::uuid,
      (p_run ->> 'message_id')::uuid, p_run ->> 'goal', p_run ->> 'trace_id',
      coalesce((p_run ->> 'max_iterations')::integer, 8), 'running');
  elsif v_run.owner_id is distinct from p_owner_id then
    raise exception 'run_not_found' using errcode = 'P0002';
  elsif v_run.status in ('succeeded', 'failed', 'cancelled') then
    return v_run.status;
  elsif v_run.status in ('awaiting_approval', 'paused') then
    -- Waiting for the user or the next request: resume_agent_run carries it on first.
    raise exception 'run_not_running' using errcode = 'P0001';
  end if;

  insert into public.tool_executions as e (
    run_id, owner_id, step, kind, tool_id, tool_name, call_id, input, output, summary, action,
    status, error_code, error, latency_ms)
  select p_run_id, p_owner_id, s.step, coalesce(s.kind, 'tool'), d.id,
         case when coalesce(s.kind, 'tool') = 'tool' and d.id is null then s.tool end,
         s.call_id, coalesce(s.input, '{}'::jsonb), s.output, s.summary, s.action,
         coalesce(s.status, 'running'), s.error_code, s.error, s.latency_ms
  from jsonb_to_recordset(p_steps) as s(
    step integer, kind text, tool text, call_id text, input jsonb, output jsonb, summary text,
    action text, status text, error_code text, error text, latency_ms integer)
  left join public.tool_definitions d on coalesce(s.kind, 'tool') = 'tool' and d.id = s.tool
  on conflict (run_id, step) do update set
    input = excluded.input, output = excluded.output, summary = excluded.summary,
    action = coalesce(excluded.action, e.action), status = excluded.status,
    error_code = excluded.error_code, error = excluded.error, latency_ms = excluded.latency_ms
  -- A step that ended stays as it ended.
  where e.status in ('running', 'awaiting_approval');

  if v_ended then
    update public.tool_executions e
    set status = 'cancelled', error_code = 'cancelled'
    where e.run_id = p_run_id and e.status in ('running', 'awaiting_approval');
  end if;

  select count(*) into v_waiting
  from public.tool_executions e
  where e.run_id = p_run_id and e.status = 'awaiting_approval';
  if v_waiting <> v_must_wait then
    raise exception 'invalid_checkpoint' using errcode = '22023',
      detail = 'A run waits for approval on exactly one step, and only then.';
  end if;

  update public.agent_runs r set
    status = v_status,
    plan = case when p_run ? 'plan' then nullif(p_run -> 'plan', 'null'::jsonb) else r.plan end,
    iterations = coalesce((p_run ->> 'iterations')::integer, r.iterations),
    tool_calls = coalesce((p_run ->> 'tool_calls')::integer, r.tool_calls),
    passage_ids = case
      when p_run ? 'passage_ids' then array(
        select t.id::uuid
        from jsonb_array_elements_text(p_run -> 'passage_ids') with ordinality as t(id, n)
        order by t.n)
      else r.passage_ids end,
    state = case
      when v_ended then null
      when p_run ? 'state' then nullif(p_run -> 'state', 'null'::jsonb)
      else r.state end,
    error_code = coalesce(p_run ->> 'error_code', r.error_code),
    finished_at = case when v_ended then now() end
  where r.id = p_run_id
  returning * into v_run;

  if p_answer is not null then
    update public.messages m
    set content = left(p_answer, 100000)
    where m.id = v_run.message_id and m.status in ('pending', 'streaming');
  end if;
  return v_run.status;
end;
$$;
revoke execute on function public.agent_checkpoint(uuid, uuid, jsonb, jsonb, text)
  from public, anon, authenticated;
grant execute on function public.agent_checkpoint(uuid, uuid, jsonb, jsonb, text)
  to service_role;

-- ── resume_agent_run: carry on a run, with the user's decision (system) ───────────────────
-- For the run's owner only: p_owner_id is the user the Worker verified, and another user's
-- run reads as not found. A run waiting for approval needs a decision ('approve' or 'deny')
-- on the step it waits on; a paused one needs none. Only a run waiting for one or the other
-- carries on, so a decision is taken once, and a run its answer's end has closed (stopped, or
-- a newer turn) stays closed. Returns what the Worker carries on from: the run with its
-- state, the step decided, and the passages its answer may cite, by number.
create function public.resume_agent_run(
  p_owner_id uuid,
  p_run_id uuid,
  p_decision text default null
)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_run public.agent_runs;
  v_step public.tool_executions;
begin
  select * into v_run
  from public.agent_runs r
  where r.id = p_run_id and r.owner_id = p_owner_id
  for update;
  if not found then
    raise exception 'run_not_found' using errcode = 'P0002';
  end if;

  if v_run.status = 'awaiting_approval' then
    if p_decision is null or p_decision not in ('approve', 'deny') then
      raise exception 'decision_required' using errcode = 'P0001';
    end if;
    update public.tool_executions e
    set status = case p_decision when 'approve' then 'running' else 'denied' end,
        approved_at = case p_decision when 'approve' then now() end,
        error_code = case p_decision when 'deny' then 'denied' end
    where e.run_id = p_run_id and e.status = 'awaiting_approval'
    returning * into v_step;
  elsif v_run.status = 'paused' then
    if p_decision is not null then
      raise exception 'nothing_to_decide' using errcode = 'P0001';
    end if;
  else
    raise exception 'run_not_resumable' using errcode = 'P0001';
  end if;

  update public.agent_runs r set status = 'running'
  where r.id = p_run_id
  returning * into v_run;

  return jsonb_build_object(
    'run', to_jsonb(v_run) - 'owner_id',
    'decided', case when v_step.id is null then null else jsonb_build_object(
      'step', v_step.step, 'tool', coalesce(v_step.tool_id, v_step.tool_name),
      'call_id', v_step.call_id, 'input', v_step.input, 'action', v_step.action,
      'status', v_step.status) end,
    -- The owner's passages that still exist: a deleted one leaves a gap in the numbers.
    'passages', coalesce((
      select jsonb_agg(jsonb_build_object(
        'n', p.n, 'chunk_id', c.id, 'document_id', d.id, 'document_title', d.title,
        'mime_type', d.mime_type, 'language', d.language, 'ordinal', c.ordinal,
        'content', c.content, 'heading_path', c.heading_path, 'page_start', c.page_start,
        'page_end', c.page_end, 'flagged', c.flagged) order by p.n)
      from unnest(v_run.passage_ids) with ordinality as p(chunk_id, n)
      join public.document_chunks c on c.id = p.chunk_id and c.owner_id = p_owner_id
      join public.documents d on d.id = c.document_id
    ), '[]'::jsonb));
end;
$$;
revoke execute on function public.resume_agent_run(uuid, uuid, text)
  from public, anon, authenticated;
grant execute on function public.resume_agent_run(uuid, uuid, text) to service_role;

-- ── agent_cleanup: runs left behind (system, hourly) ──────────────────────────────────────
-- A run still working after an hour was left by a request that died: it fails. One paused
-- for an hour, or waiting a week for approval, was left by the user: it is cancelled. Either
-- way its answer closes too, if still open. Runs that ended over 30 days ago are deleted with
-- their steps. At most p_limit of each a call; the rest go next time.
create function public.agent_cleanup(p_limit integer default 500)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_ended integer;
  v_deleted integer;
begin
  with stale as (
    select r.id,
           case when r.status in ('planning', 'running') then 'failed' else 'cancelled' end
             as status
    from public.agent_runs r
    where (r.status in ('planning', 'running', 'paused')
           and r.updated_at < now() - interval '1 hour')
       or (r.status = 'awaiting_approval' and r.updated_at < now() - interval '7 days')
    order by r.updated_at
    limit p_limit
    for update skip locked
  ), ended as (
    update public.agent_runs r
    set status = s.status, error_code = coalesce(r.error_code, 'abandoned'), state = null,
        finished_at = now()
    from stale s
    where r.id = s.id
    returning r.id, r.message_id
  ), steps as (
    update public.tool_executions e
    set status = 'cancelled', error_code = 'cancelled'
    from ended
    where e.run_id = ended.id and e.status in ('awaiting_approval', 'running')
  ), answers as (
    update public.messages m
    set status = 'cancelled'
    from ended
    where m.id = ended.message_id and m.status in ('pending', 'streaming')
  )
  select count(*) into v_ended from ended;

  with old as (
    select r.id from public.agent_runs r
    where r.finished_at < now() - interval '30 days'
    order by r.finished_at
    limit p_limit
  )
  delete from public.agent_runs r using old where r.id = old.id;
  get diagnostics v_deleted = row_count;

  return jsonb_build_object('ended', v_ended, 'deleted', v_deleted);
end;
$$;
revoke execute on function public.agent_cleanup(integer) from public, anon, authenticated;
grant execute on function public.agent_cleanup(integer) to service_role;

-- ── tool_definitions: the tools in code (packages/core/src/agent/catalog.ts) ─────────────
-- Generated from the code by packages/core/test/tool-catalog.test.ts, which checks it.
insert into public.tool_definitions
  (id, version, description, input_schema, permission, requires_approval)
select t.id, t.version, t.description, t.input_schema, t.permission, t.requires_approval
from jsonb_to_recordset($tools$
[
  {
    "id": "calculator",
    "version": 1,
    "description": "Works out arithmetic exactly. Use it for any calculation with more than a couple of small numbers, rather than working it out yourself. It knows + - * / ^ (power), mod, ! (factorial), brackets, the constants pi and e, and abs, acos, asin, atan, cbrt, ceil, cos, cosh, exp, floor, gcd, lcm, ln, log, log10, log2, max, min, pow, round, sign, sin, sinh, sqrt, tan, tanh, trunc. Angles are in radians; log is base 10 unless given a base, as in log(8, 2). For a percentage, multiply: 15% of 240 is 0.15 * 240. Whole numbers stay exact up to 1,000 digits.",
    "input_schema": {
      "type": "object",
      "properties": {
        "expression": {
          "type": "string",
          "minLength": 1,
          "maxLength": 500,
          "description": "The expression, such as \"48271 * 39119\" or \"sqrt(2) * (3 + 4)^2\"."
        }
      },
      "required": [
        "expression"
      ],
      "additionalProperties": false
    },
    "permission": "read_only",
    "requires_approval": false
  },
  {
    "id": "date_time",
    "version": 1,
    "description": "Dates and times, worked out exactly: the current date and time in any time zone; the weekday and week of a date; the days, weeks, months and weekdays between two dates; a date plus or minus years, months, weeks, days, hours or minutes; and a time converted from one time zone to another. Use it rather than counting days yourself.",
    "input_schema": {
      "type": "object",
      "properties": {
        "operation": {
          "type": "string",
          "enum": [
            "now",
            "describe",
            "difference",
            "add",
            "convert"
          ],
          "description": "now: the current date and time. describe: the weekday, week number and more of date. difference: the time from date to to. add: date plus amount units (a negative amount goes back). convert: date, a time in timeZone, in toTimeZone."
        },
        "date": {
          "description": "A date like 2026-12-25, or a date and time like 2026-12-25T18:30, in timeZone unless it has its own offset such as +05:30.",
          "type": "string",
          "maxLength": 40
        },
        "to": {
          "description": "For difference: the second date or time.",
          "type": "string",
          "maxLength": 40
        },
        "amount": {
          "description": "For add.",
          "type": "integer",
          "minimum": -100000,
          "maximum": 100000
        },
        "unit": {
          "description": "For add.",
          "type": "string",
          "enum": [
            "years",
            "months",
            "weeks",
            "days",
            "hours",
            "minutes"
          ]
        },
        "timeZone": {
          "description": "An IANA time zone, such as Asia/Kolkata. The user's own when left out.",
          "type": "string",
          "maxLength": 64
        },
        "toTimeZone": {
          "description": "For convert: the zone to convert to.",
          "type": "string",
          "maxLength": 64
        }
      },
      "required": [
        "operation"
      ],
      "additionalProperties": false
    },
    "permission": "read_only",
    "requires_approval": false
  },
  {
    "id": "search_documents",
    "version": 1,
    "description": "Searches the user's documents, including the knowledge bases this chat uses, for passages about a query: best first, and numbered for citing. Use it for anything their documents may answer. When a search misses, try other words, or search for each part of the question in turn. It finds passages, not whole documents or totals over all of a file's rows.",
    "input_schema": {
      "type": "object",
      "properties": {
        "query": {
          "type": "string",
          "minLength": 2,
          "maxLength": 500,
          "description": "What to look for, standing alone: name the subject instead of writing \"it\" or \"that\", as in \"notice period for ending the lease\". A question or key words."
        },
        "documents": {
          "description": "Titles of documents to search only those. Leave out to search them all.",
          "maxItems": 5,
          "type": "array",
          "items": {
            "type": "string",
            "minLength": 1,
            "maxLength": 300
          }
        }
      },
      "required": [
        "query"
      ],
      "additionalProperties": false
    },
    "permission": "read_only",
    "requires_approval": false
  },
  {
    "id": "summarize_document",
    "version": 1,
    "description": "Reads one of the user's documents from start to end, to summarize it or to answer questions about all of it: the whole text when it fits, else excerpts from every part. Searching finds only passages about a query; use this when the question is about the document as a whole.",
    "input_schema": {
      "type": "object",
      "properties": {
        "document": {
          "type": "string",
          "minLength": 1,
          "maxLength": 300,
          "description": "The document's title, or enough of it to tell it apart."
        }
      },
      "required": [
        "document"
      ],
      "additionalProperties": false
    },
    "permission": "read_only",
    "requires_approval": false
  },
  {
    "id": "query_csv",
    "version": 1,
    "description": "Answers questions about every row of one of the user's CSV files, such as totals, averages, counts, the largest values, or the rows that meet a condition: filter the rows, group them, aggregate (count, count_distinct, sum, avg, min, max, median), sort, and limit. Searching documents finds only passages; use this for anything that needs all the rows. Column names must be as the file has them.",
    "input_schema": {
      "type": "object",
      "properties": {
        "document": {
          "type": "string",
          "minLength": 1,
          "maxLength": 300,
          "description": "The CSV file's title, or enough of it to tell it apart."
        },
        "filters": {
          "default": [],
          "description": "Rows to keep. Numbers compare as numbers, ISO dates as dates, text ignoring case.",
          "maxItems": 10,
          "type": "array",
          "items": {
            "type": "object",
            "properties": {
              "column": {
                "type": "string",
                "minLength": 1,
                "maxLength": 200
              },
              "op": {
                "type": "string",
                "enum": [
                  "=",
                  "!=",
                  ">",
                  ">=",
                  "<",
                  "<=",
                  "contains",
                  "not_contains",
                  "starts_with",
                  "ends_with",
                  "is_empty",
                  "not_empty"
                ]
              },
              "value": {
                "description": "What to compare with, such as \"500\" or \"2026-03-01\". Not for is_empty.",
                "type": "string",
                "maxLength": 500
              }
            },
            "required": [
              "column",
              "op"
            ],
            "additionalProperties": false
          }
        },
        "match": {
          "default": "all",
          "description": "Keep the rows that pass all the filters, or any of them.",
          "type": "string",
          "enum": [
            "all",
            "any"
          ]
        },
        "groupBy": {
          "default": [],
          "description": "Columns to group the kept rows by; each group gets the aggregates.",
          "maxItems": 3,
          "type": "array",
          "items": {
            "type": "string",
            "minLength": 1,
            "maxLength": 200
          }
        },
        "aggregates": {
          "default": [],
          "description": "What to work out over the kept rows, or over each group.",
          "maxItems": 8,
          "type": "array",
          "items": {
            "type": "object",
            "properties": {
              "fn": {
                "type": "string",
                "enum": [
                  "count",
                  "count_distinct",
                  "sum",
                  "avg",
                  "min",
                  "max",
                  "median"
                ]
              },
              "column": {
                "description": "Needed by all but count.",
                "type": "string",
                "minLength": 1,
                "maxLength": 200
              }
            },
            "required": [
              "fn"
            ],
            "additionalProperties": false
          }
        },
        "columns": {
          "default": [],
          "description": "Without aggregates or groups: the columns of the rows to show.",
          "maxItems": 20,
          "type": "array",
          "items": {
            "type": "string",
            "minLength": 1,
            "maxLength": 200
          }
        },
        "sortBy": {
          "default": [],
          "maxItems": 3,
          "type": "array",
          "items": {
            "type": "object",
            "properties": {
              "by": {
                "type": "string",
                "minLength": 1,
                "maxLength": 220,
                "description": "A column, or an aggregate as written in the result, such as sum(Amount)."
              },
              "direction": {
                "default": "asc",
                "type": "string",
                "enum": [
                  "asc",
                  "desc"
                ]
              }
            },
            "required": [
              "by"
            ],
            "additionalProperties": false
          }
        },
        "limit": {
          "default": 20,
          "description": "The most rows or groups to show.",
          "type": "integer",
          "minimum": 1,
          "maximum": 100
        }
      },
      "required": [
        "document"
      ],
      "additionalProperties": false
    },
    "permission": "read_only",
    "requires_approval": false
  },
  {
    "id": "explain_code",
    "version": 1,
    "description": "Reads the code in the user's latest message (or in your previous answer) and gives it back with numbered lines, its language, and an outline of its classes and functions with the lines each spans. Use it before explaining or reviewing code of more than a few lines, so you can point at exact lines. It runs nothing.",
    "input_schema": {
      "type": "object",
      "properties": {
        "from": {
          "default": "message",
          "description": "message: the user's latest message. last_answer: your previous answer.",
          "type": "string",
          "enum": [
            "message",
            "last_answer"
          ]
        },
        "block": {
          "description": "Which code block, counting from 1. Every block when left out.",
          "type": "integer",
          "minimum": 1,
          "maximum": 50
        }
      },
      "additionalProperties": false
    },
    "permission": "read_only",
    "requires_approval": false
  },
  {
    "id": "save_memory",
    "version": 1,
    "description": "Saves a note to the user's long-term memory, for future conversations. Use it only when the user asks you to remember something. They see the exact note and approve it before it is saved. Never save passwords, keys, payment or contact details, or ID numbers.",
    "input_schema": {
      "type": "object",
      "properties": {
        "content": {
          "type": "string",
          "minLength": 1,
          "maxLength": 500,
          "description": "The memory: one short sentence about the user, in the third person, such as \"Prefers metric units\" or \"Has a dog named Bruno\"."
        },
        "kind": {
          "default": "fact",
          "description": "preference (how they like things), fact (about them), instruction (a standing instruction for you) or episodic (an event or plan, kept for a few months).",
          "type": "string",
          "enum": [
            "preference",
            "fact",
            "episodic",
            "instruction"
          ]
        }
      },
      "required": [
        "content"
      ],
      "additionalProperties": false
    },
    "permission": "consequential",
    "requires_approval": true
  },
  {
    "id": "add_to_knowledge_base",
    "version": 1,
    "description": "Puts some of the user's documents in one of their knowledge bases (named groups of documents, searched together), or in a new one when they ask for that. Use it only when the user asks. They see exactly what it will do and approve it first.",
    "input_schema": {
      "type": "object",
      "properties": {
        "documents": {
          "minItems": 1,
          "maxItems": 10,
          "type": "array",
          "items": {
            "type": "string",
            "minLength": 1,
            "maxLength": 300
          },
          "description": "The titles of the documents to add, or enough of each to tell it apart."
        },
        "knowledgeBase": {
          "type": "string",
          "minLength": 1,
          "maxLength": 120,
          "description": "The knowledge base's name."
        },
        "create": {
          "default": false,
          "description": "true to make a new knowledge base with that name when none has it. Only when the user asked for a new one.",
          "type": "boolean"
        }
      },
      "required": [
        "documents",
        "knowledgeBase"
      ],
      "additionalProperties": false
    },
    "permission": "consequential",
    "requires_approval": true
  }
]
$tools$::jsonb) as t(id text, version integer, description text, input_schema jsonb,
                      permission text, requires_approval boolean)
on conflict (id) do update set
  version = excluded.version, description = excluded.description,
  input_schema = excluded.input_schema, permission = excluded.permission,
  requires_approval = excluded.requires_approval;
-- A tool the code no longer has keeps its row, for the steps that used it, but is off.
update public.tool_definitions set enabled = false where id not in ('calculator', 'date_time', 'search_documents', 'summarize_document', 'query_csv', 'explain_code', 'save_memory', 'add_to_knowledge_base');
