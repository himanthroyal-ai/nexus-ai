import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  passageNumbers,
  toolCatalog,
  toolDefinitionRows,
  toolSet,
  type ToolDefinitionRow,
  type ToolPorts,
  webSources,
} from '../src';

const never = () => Promise.reject(new Error('Not called in this test'));

const numbers = passageNumbers();

const PORTS: ToolPorts = {
  message: '',
  documents: { list: never, search: never, read: never },
  csv: { list: never, read: never },
  memories: { save: never },
  knowledgeBases: { documents: never, knowledgeBases: never, add: never },
  numbers,
  web: { search: never, read: never },
  webSources: webSources({ numbers }),
};

const MIGRATIONS = fileURLToPath(new URL('../../../supabase/migrations/', import.meta.url));

/** Where a migration's list of tools starts and ends: a dollar-quoted JSON array. */
const QUOTE = '$tools$';

/** The statement a migration holds to bring `tool_definitions` in line with the code. */
function definitionsSql(rows: readonly ToolDefinitionRow[]): string {
  const ids = rows.map((row) => `'${row.id}'`).join(', ');
  return [
    '-- Generated from the code by packages/core/test/tool-catalog.test.ts, which checks it.',
    'insert into public.tool_definitions',
    '  (id, version, description, input_schema, permission, requires_approval)',
    'select t.id, t.version, t.description, t.input_schema, t.permission, t.requires_approval',
    `from jsonb_to_recordset(${QUOTE}`,
    JSON.stringify(rows, null, 2),
    `${QUOTE}::jsonb) as t(id text, version integer, description text, input_schema jsonb,`,
    '                      permission text, requires_approval boolean)',
    'on conflict (id) do update set',
    '  version = excluded.version, description = excluded.description,',
    '  input_schema = excluded.input_schema, permission = excluded.permission,',
    '  requires_approval = excluded.requires_approval;',
    '-- A tool the code no longer has keeps its row, for the steps that used it, but is off.',
    `update public.tool_definitions set enabled = false where id not in (${ids});`,
  ].join('\n');
}

/** The tools as the latest migration that lists them has them. */
function mirrored(): unknown {
  const files = readdirSync(MIGRATIONS)
    .filter((file) => file.endsWith('.sql'))
    .sort()
    .reverse();
  for (const file of files) {
    const sql = readFileSync(`${MIGRATIONS}${file}`, 'utf8');
    const start = sql.indexOf(`${QUOTE}\n`);
    if (start === -1) continue;
    const end = sql.indexOf(QUOTE, start + QUOTE.length);
    return JSON.parse(sql.slice(start + QUOTE.length, end));
  }
  return undefined;
}

describe('the tool catalog', () => {
  const tools = toolCatalog(PORTS);

  it('names every tool once, and only the tools that change things wait for approval', () => {
    expect(() => toolSet(tools)).not.toThrow();
    expect(tools.map((tool) => tool.name)).toEqual([
      'calculator',
      'date_time',
      'search_documents',
      'summarize_document',
      'search_web',
      'read_web_page',
      'query_csv',
      'explain_code',
      'save_memory',
      'add_to_knowledge_base',
    ]);
    expect(
      tools.filter((tool) => tool.permission === 'consequential').map((tool) => tool.name),
    ).toEqual(['save_memory', 'add_to_knowledge_base']);
  });

  it('is what tool_definitions holds, as the latest migration that lists the tools left it', () => {
    const rows = toolDefinitionRows(tools);
    const sql = definitionsSql(rows);
    const held = mirrored();
    if (JSON.stringify(held) !== JSON.stringify(rows)) {
      // What to put in a new migration, between the markers.
      console.error(`-----BEGIN TOOL DEFINITIONS-----\n${sql}\n-----END TOOL DEFINITIONS-----`);
    }
    expect(held).toEqual(rows);
  });
});
