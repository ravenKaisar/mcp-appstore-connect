import { createResourceTools, type ResourceToolDefinition } from "./factory.js";
import { READ_RESOURCE_TABLES } from "./tables/index.js";
import { createWriteTools, type WriteToolDefinition } from "./writeFactory.js";
import { WRITE_RESOURCE_TABLES } from "./writeTables.js";
import { WRITE_VERB_TOOLS } from "./writeVerbs.js";

export { appleApiRequestTool, APPLE_API_REQUEST_TOOL_NAME, matchGetPath } from "./fallback.js";
export { appleApiWriteRequestTool, APPLE_API_WRITE_REQUEST_TOOL_NAME, matchWritePath } from "./writeFallback.js";
export { createResourceTools, type ReadResourceTable, type ResourceToolDefinition } from "./factory.js";
export {
  createWriteTools,
  createCreateTool,
  createUpdateTool,
  type WriteResourceTable,
  type WriteToolDefinition
} from "./writeFactory.js";
export { submitReviewSubmissionTool } from "./writeVerbs.js";
export { READ_RESOURCE_TABLES, WRITE_RESOURCE_TABLES };

/**
 * Generated list_* / get_* read tools for every GET-capable resource (PRD Step 1).
 * Names already used by hand-written tools are skipped so existing tools keep
 * their names and schemas (R1.2); the existing tool counts as coverage.
 */
export function createReadResourceTools(existingNames: ReadonlySet<string>): ResourceToolDefinition[] {
  const seen = new Set(existingNames);
  const tools: ResourceToolDefinition[] = [];
  for (const table of READ_RESOURCE_TABLES) {
    for (const tool of createResourceTools(table)) {
      if (seen.has(tool.name)) continue;
      seen.add(tool.name);
      tools.push(tool);
    }
  }
  return tools;
}

/**
 * Generated create_* / update_* tools (PRD Steps 2 and 3) plus action verbs (R2.6).
 * All are kind "write": hidden and rejected unless writes are enabled for the account.
 */
export function createWriteResourceTools(existingNames: ReadonlySet<string>): WriteToolDefinition[] {
  const seen = new Set(existingNames);
  const tools: WriteToolDefinition[] = [];
  for (const tool of [...WRITE_RESOURCE_TABLES.flatMap(createWriteTools), ...WRITE_VERB_TOOLS]) {
    if (seen.has(tool.name)) continue;
    seen.add(tool.name);
    tools.push(tool);
  }
  return tools;
}
