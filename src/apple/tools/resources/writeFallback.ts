import { z } from "zod";
import { APPLE_API_ORIGIN, toClientPath, type AppleToolDefinition } from "../types.js";
import { SPEC_VERSION } from "./getPaths.js";
import { APPLE_DELETE_PATHS, APPLE_PATCH_PATHS, APPLE_POST_PATHS } from "./writePaths.js";

export const APPLE_API_WRITE_REQUEST_TOOL_NAME = "apple_api_write_request";

const writeFallbackInputSchema = z.object({
  method: z.enum(["POST", "PATCH", "DELETE"], {
    errorMap: () => ({ message: "method must be POST, PATCH or DELETE." })
  }),
  path: z.string().trim().min(1),
  body: z.object({ data: z.unknown() }).passthrough().optional(),
  confirm: z.boolean().optional(),
  dryRun: z.boolean().optional()
}).strict();

const toMatchers = (paths: readonly string[]) => paths.map((template) => ({
  template,
  pattern: new RegExp(`^${template.split(/\{[^}]+\}/).map(escapeRegExp).join("[^/]+")}$`)
}));

const MATCHERS = {
  POST: toMatchers(APPLE_POST_PATHS),
  PATCH: toMatchers(APPLE_PATCH_PATHS),
  DELETE: toMatchers(APPLE_DELETE_PATHS)
} as const;

type WriteMethod = keyof typeof MATCHERS;

/** Returns the spec path template a concrete versioned path matches for this method, or undefined. */
export function matchWritePath(method: WriteMethod, path: string): string | undefined {
  return MATCHERS[method].find((matcher) => matcher.pattern.test(path))?.template;
}

/**
 * Write escape hatch for any POST/PATCH/DELETE path in the pinned spec (PRD T8, R2.4/R3.4/R4.3).
 * Gated like every other write tool. POSTs are never retried. DELETE requires confirm: true.
 */
export const appleApiWriteRequestTool: AppleToolDefinition = {
  name: APPLE_API_WRITE_REQUEST_TOOL_NAME,
  kind: "write",
  description:
    `Escape hatch: POST, PATCH or DELETE any App Store Connect API path from the pinned OpenAPI spec (${SPEC_VERSION}) with a raw JSON:API body. ` +
    "Paths must include the version prefix (/v1, /v2, /v3) and match a documented path for that method. " +
    "POST and PATCH need a body; DELETE takes a body only for relationship paths and requires confirm: true. " +
    "Prefer the dedicated create_*/update_*/delete_* tools, which validate input for you. Set dryRun: true to preview without sending.",
  annotations: {
    title: "App Store Connect API request (POST/PATCH/DELETE)",
    readOnlyHint: false,
    destructiveHint: true,
    idempotentHint: false,
    openWorldHint: true
  },
  inputSchema: {
    type: "object",
    properties: {
      method: { type: "string", enum: ["POST", "PATCH", "DELETE"], description: "HTTP method." },
      path: { type: "string", description: "Versioned API path with real ids, e.g. /v1/appStoreVersionLocalizations/abc123." },
      body: {
        type: "object",
        description:
          "JSON:API request body, e.g. {\"data\": {\"type\": \"...\", \"attributes\": {...}}}. Required for POST/PATCH; for DELETE only on /relationships/ paths."
      },
      confirm: { type: "boolean", description: "Must be true for DELETE; ignored for POST/PATCH." },
      dryRun: { type: "boolean", description: "If true, return the request that would be sent, without sending it." }
    },
    required: ["method", "path"],
    additionalProperties: false
  },
  execute: async (client, args) => {
    const input = writeFallbackInputSchema.parse(args ?? {});
    if (input.path.includes("?")) {
      throw new Error("Write requests take no query parameters; remove the query string from path.");
    }
    if (!/^\/v[0-9]+\//.test(input.path) || input.path.includes("..")) {
      throw new Error("path must start with a version prefix such as /v1/ and must not contain '..'.");
    }
    if (!matchWritePath(input.method, input.path)) {
      throw new Error(
        `Unknown App Store Connect ${input.method} path: ${input.path}. It is not in the pinned OpenAPI spec ${SPEC_VERSION}.`
      );
    }
    if (input.method !== "DELETE" && !input.body) {
      throw new Error(`body is required for ${input.method}. Pass a JSON:API body such as {"data": {...}}.`);
    }
    if (input.dryRun === true) {
      return {
        dryRun: true,
        method: input.method,
        url: `${APPLE_API_ORIGIN}${input.path}`,
        ...(input.body !== undefined ? { body: input.body } : {})
      };
    }
    const clientPath = toClientPath(input.path);
    if (input.method === "DELETE") {
      if (input.confirm !== true) {
        throw new Error(
          `This would permanently delete ${input.path} at App Store Connect. Nothing was sent. Call again with confirm: true to delete it.`
        );
      }
      await client.delete(clientPath, input.body);
      return { ok: true, deleted: input.path };
    }
    return input.method === "POST"
      ? await client.post(clientPath, input.body)
      : await client.patch(clientPath, input.body);
  }
};

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
