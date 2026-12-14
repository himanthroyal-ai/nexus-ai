-- NEXUS AI: the web tools in a turn (Phase 8, task 3; ARCHITECTURE §9, SECURITY §8). Each
-- person's daily share of web searches, claimed as each search starts, and the two web tools in
-- tool_definitions.

-- ── The daily share of web searches ───────────────────────────────────────────────────────
-- Searches each user may start per UTC day (FREE_TIER_MATRIX §5: 15 by default), so one user
-- cannot use up the month's shared search allowance. Admin settings replace this constant in a
-- later phase.
create function private.daily_web_search_cap()
returns integer
language sql
immutable
set search_path = ''
as $$ select 15 $$;
revoke execute on function private.daily_web_search_cap() from public;
grant execute on function private.daily_web_search_cap() to service_role;

-- The full share while the month's search allowance keeps up with the month: p_capacity_left,
-- which the API measures from the ModelCoordinator's counts (core web/providers.ts), at least
-- 0.5. Below that, the share shrinks with it, to no fewer than 3, since Wikipedia, which has no
-- allowance, still answers. Null means unknown, or no provider with an allowance set up, and
-- keeps the full share.
create function private.web_search_share(p_capacity_left real)
returns integer
language sql
immutable
set search_path = ''
as $$
  select case
    when p_capacity_left is null or p_capacity_left >= 0.5 then private.daily_web_search_cap()
    else least(
      private.daily_web_search_cap(),
      greatest(3, round(private.daily_web_search_cap() * greatest(p_capacity_left, 0) / 0.5)::integer)
    )
  end
$$;
revoke execute on function private.web_search_share(real) from public;
grant execute on function private.web_search_share(real) to service_role;

-- ── claim_web_search: counts a search as it starts ────────────────────────────────────────
-- Adds one to the user's searches today, unless their share is used up: then it raises
-- web_search_limit_reached and counts nothing. Returns the searches left today. One statement,
-- so searches run at once can't both take the last one. A search that then fails stays
-- counted. Only the Worker calls it, for the user whose token the turn verified.
create function public.claim_web_search(p_owner_id uuid, p_capacity_left real default null)
returns integer
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_share integer := private.web_search_share(p_capacity_left);
  v_used integer;
begin
  insert into public.user_daily_usage as u (user_id, day, web_searches)
  values (p_owner_id, (now() at time zone 'utc')::date, 1)
  on conflict (user_id, day) do update
    set web_searches = u.web_searches + 1
    where u.web_searches < v_share
  returning u.web_searches into v_used;
  if v_used is null then
    raise exception 'web_search_limit_reached' using errcode = 'P0001';
  end if;
  return greatest(v_share - v_used, 0);
end;
$$;
revoke execute on function public.claim_web_search(uuid, real) from public, anon, authenticated;
grant execute on function public.claim_web_search(uuid, real) to service_role;

-- ── tool_definitions: search_web and read_web_page ────────────────────────────────────────
-- Both only read (external_read), so neither waits for approval.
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
    "id": "search_web",
    "version": 1,
    "description": "Searches the web: the best pages for a query, each numbered for citing, with its address and the search's short quote from it. Use it for news, for facts that change, and for anything you don't reliably know. Then read the pages that matter with read_web_page before relying on their details.",
    "input_schema": {
      "type": "object",
      "properties": {
        "query": {
          "type": "string",
          "minLength": 2,
          "maxLength": 400,
          "description": "What to search for, standing alone: key words or a question, naming the subject. It goes to an outside search service: never put the user's personal details in it."
        },
        "freshness": {
          "description": "Only pages from the past day, week, month or year: for news and anything that changes. Leave out otherwise.",
          "type": "string",
          "enum": [
            "day",
            "week",
            "month",
            "year"
          ]
        },
        "language": {
          "description": "The two-letter code of the language to search in, when not English: hi, fr.",
          "type": "string",
          "pattern": "^[a-z]{2}$"
        }
      },
      "required": [
        "query"
      ],
      "additionalProperties": false
    },
    "permission": "external_read",
    "requires_approval": false
  },
  {
    "id": "read_web_page",
    "version": 1,
    "description": "Reads a web page's text, numbered for citing: a page a web search found, or one whose address the user wrote. Read the pages that matter before relying on their details. Give focus to see the parts of a long page about it.",
    "input_schema": {
      "type": "object",
      "properties": {
        "url": {
          "type": "string",
          "minLength": 1,
          "maxLength": 2048,
          "description": "The address, exactly as a search result listed it or the user wrote it."
        },
        "focus": {
          "description": "What you want from the page, in a few words: on a long page, the parts about it are shown. Leave out to read it from the start.",
          "type": "string",
          "minLength": 2,
          "maxLength": 200
        }
      },
      "required": [
        "url"
      ],
      "additionalProperties": false
    },
    "permission": "external_read",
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
update public.tool_definitions set enabled = false where id not in ('calculator', 'date_time', 'search_documents', 'summarize_document', 'search_web', 'read_web_page', 'query_csv', 'explain_code', 'save_memory', 'add_to_knowledge_base');
