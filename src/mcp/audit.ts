import { appendFileSync } from "node:fs";

/**
 * Audit log for write tool calls (PRD P6, T15). One JSON line per call.
 * Never records request bodies, tokens, token hashes, or keys.
 */
export type AuditEvent = {
  time: string;
  user: string;
  roles: string[];
  account: string;
  tool: string;
  action?: string;
  module?: string;
  resourceType?: string;
  resourceId?: string;
  status: "ok" | "denied" | "error";
  reason?: string;
};

export type AuditSink = {
  record(event: AuditEvent): void;
};

export const AUDIT_FILE_ENV = "APPSTORE_MCP_AUDIT_FILE";
export const DEFAULT_AUDIT_FILE = "./audit.log";

export function createFileAuditSink(path: string): AuditSink {
  return {
    record(event) {
      try {
        appendFileSync(path, `${JSON.stringify(event)}\n`, { encoding: "utf8", mode: 0o600 });
      } catch (error) {
        console.error(JSON.stringify({
          event: "audit_write_failed",
          path,
          message: error instanceof Error ? error.message : String(error)
        }));
      }
    }
  };
}

/** Audit is on when a policy is loaded or APPSTORE_MCP_AUDIT_FILE is set. A stdout sink is planned for HTTP mode. */
export function createAuditSinkFromEnv(env: NodeJS.ProcessEnv, policyEnabled: boolean): AuditSink | undefined {
  const path = env[AUDIT_FILE_ENV]?.trim();
  if (!path && !policyEnabled) {
    return undefined;
  }
  return createFileAuditSink(path || DEFAULT_AUDIT_FILE);
}
