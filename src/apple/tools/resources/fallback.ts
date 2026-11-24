import { z } from "zod";
import type { QueryParams } from "../../client.js";
import { READ_ONLY_ANNOTATIONS, toClientPath, type AppleToolDefinition } from "../types.js";
import { APPLE_GET_PATHS, SPEC_VERSION } from "./getPaths.js";

export const APPLE_API_REQUEST_TOOL_NAME = "apple_api_request";

const queryValueSchema = z.union([
  z.string(),
  z.number(),
  z.boolean(),
  z.array(z.string()).min(1)
]);

const fallbackInputSchema = z.object({
  method: z.literal("GET", {
    errorMap: () => ({ message: "Only GET is supported by apple_api_request in this release (read-only)." })
  }).default("GET"),
  path: z.string().trim().min(1),
  query: z.record(queryValueSchema).optional()
}).strict();

const PATH_MATCHERS = APPLE_GET_PATHS.map((template) => ({
  template,
  pattern: new RegExp(`^${template.split(/\{[^}]+\}/).map(escapeRegExp).join("[^/]+")}$`)
}));

/** Returns the spec path template a concrete versioned path matches, or undefined. */
export function matchGetPath(path: string): string | undefined {
  return PATH_MATCHERS.find((matcher) => matcher.pattern.test(path))?.template;
}

/**
 * Generic GET fallback for any path in the pinned App Store Connect spec (PRD T8, R1.5).
 * Covers related reads such as /v1/apps/{id}/appInfos that have no dedicated tool.
 */
export const appleApiRequestTool: AppleToolDefinition = {
  name: APPLE_API_REQUEST_TOOL_NAME,
  description: `Escape hatch: GET any App Store Connect API path from the pinned OpenAPI spec (${SPEC_VERSION}), e.g. /v1/apps/{id}/appInfos. Paths must include the version prefix (/v1, /v2, /v3) and match a documented GET path. Prefer the dedicated list_*/get_* tools when one exists.`,
  annotations: { title: "App Store Connect API request (GET)", ...READ_ONLY_ANNOTATIONS },
  inputSchema: {
    type: "object",
    properties: {
      method: { type: "string", enum: ["GET"], description: "HTTP method. Only GET is supported for now." },
      path: { type: "string", description: "Versioned API path with real ids, e.g. /v1/apps/123456789/appInfos." },
      query: { type: "object", description: "Query parameters, e.g. {\"limit\": 50, \"filter[platform]\": \"IOS\"}." }
    },
    required: ["path"]
  },
  execute: async (client, args) => {
    const input = fallbackInputSchema.parse(args ?? {});
    const path = input.path.split("?")[0];
    if (path !== input.path) {
      throw new Error("Pass query parameters in query, not in path.");
    }
    if (!/^\/v[0-9]+\//.test(path) || path.includes("..")) {
      throw new Error("path must start with a version prefix such as /v1/ and must not contain '..'.");
    }
    if (!matchGetPath(path)) {
      throw new Error(`Unknown App Store Connect GET path: ${path}. It is not in the pinned OpenAPI spec ${SPEC_VERSION}.`);
    }
    const query: QueryParams = {};
    for (const [key, value] of Object.entries(input.query ?? {})) {
      query[key] = Array.isArray(value) ? value.join(",") : value;
    }
    return client.get(toClientPath(path), query);
  }
};

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
