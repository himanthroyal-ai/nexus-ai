import { calculatorTool } from './calculator';
import { explainCodeTool, type CodeSources } from './code';
import { queryCsvTool, type CsvSource } from './csv-query';
import { dateTimeTool } from './date-time';
import type { DocumentLibrary, PassageNumbers } from './documents';
import { addToKnowledgeBaseTool, type KnowledgeBaseStore } from './knowledge-base';
import { saveMemoryTool, type MemoryStore } from './save-memory';
import { searchDocumentsTool } from './search';
import { summarizeDocumentTool } from './summary';
import type { Tool, ToolPermission } from './tools';
import { readWebPageTool, searchWebTool, type WebPort, type WebSources } from './web';

/** What a turn's tools read and write through, and what they know of the turn. */
export interface ToolPorts extends CodeSources {
  /** The user's time zone, for dates and times given without one. */
  readonly timeZone?: string | null | undefined;
  readonly documents: DocumentLibrary;
  readonly csv: CsvSource;
  readonly memories: MemoryStore;
  readonly knowledgeBases: KnowledgeBaseStore;
  /** The run's numbered passages, which its answer cites. */
  readonly numbers: PassageNumbers;
  /** Where the web tools search and read. */
  readonly web: WebPort;
  /** The run's web pages, numbered with its passages. */
  readonly webSources: WebSources;
}

/**
 * Every tool NEXUS has, in the order the model is offered them. `tool_definitions` mirrors
 * this list (checked by a test), and a turn offers those it may use.
 */
export function toolCatalog(ports: ToolPorts): readonly Tool[] {
  return [
    calculatorTool,
    dateTimeTool({ timeZone: ports.timeZone }),
    searchDocumentsTool(ports.documents, ports.numbers),
    summarizeDocumentTool(ports.documents, ports.numbers),
    searchWebTool(ports.web, ports.webSources),
    readWebPageTool(ports.web, ports.webSources),
    queryCsvTool(ports.csv),
    explainCodeTool(ports),
    saveMemoryTool(ports.memories),
    addToKnowledgeBaseTool(ports.knowledgeBases),
  ];
}

/** A tool as `tool_definitions` holds it. */
export interface ToolDefinitionRow {
  readonly id: string;
  readonly version: number;
  readonly description: string;
  readonly input_schema: Readonly<Record<string, unknown>>;
  readonly permission: ToolPermission;
  readonly requires_approval: boolean;
}

/** The tools as `tool_definitions` mirrors them: a consequential one always asks first. */
export function toolDefinitionRows(tools: readonly Tool[]): ToolDefinitionRow[] {
  return tools.map((tool) => ({
    id: tool.name,
    version: tool.version,
    description: tool.spec.description,
    input_schema: tool.spec.parameters,
    permission: tool.permission,
    requires_approval: tool.permission === 'consequential',
  }));
}
