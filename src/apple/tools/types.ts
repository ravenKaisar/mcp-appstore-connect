import type { Tool } from "@modelcontextprotocol/sdk/types.js";
import type { AppleApiClient } from "../client.js";
import type { ToolAction } from "../../config/modules.js";

export type AppleToolDefinition = Tool & {
  execute: (client: AppleApiClient, args: unknown) => Promise<unknown>;
  /** "write" tools are gated by the account's allowWrites (PRD T2). Defaults to "read". */
  kind?: "read" | "write";
  /** PRD module id, used by the APPSTORE_MCP_MODULES write filter (PRD T7). */
  module?: string;
  /** PRD P6 action checked against the caller's roles. Unset only on apple_api_write_request (resolved per call). */
  action?: ToolAction;
};

export const APPLE_API_ORIGIN = "https://api.appstoreconnect.apple.com";

export const READ_ONLY_ANNOTATIONS = { readOnlyHint: true, openWorldHint: true } as const;

/** POST creates a new resource: not idempotent, not destructive. */
export const CREATE_ANNOTATIONS = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: false,
  openWorldHint: true
} as const;

/** PATCH overwrites only the fields sent: repeating the same call is idempotent. */
export const UPDATE_ANNOTATIONS = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: true
} as const;

/** Delete tools remove data at Apple (PRD R4.4). Deleting twice yields the same end state. */
export const DELETE_ANNOTATIONS = {
  readOnlyHint: false,
  destructiveHint: true,
  idempotentHint: true,
  openWorldHint: true
} as const;

/**
 * Converts a versioned spec path ("/v1/apps", "/v2/inAppPurchases/{id}") into the path
 * AppleApiClient expects: v1 paths are relative to its /v1 base URL, other versions are absolute.
 */
export function toClientPath(versionedPath: string): string {
  if (versionedPath.startsWith("/v1/")) {
    return versionedPath.slice(3);
  }
  return `${APPLE_API_ORIGIN}${versionedPath}`;
}
