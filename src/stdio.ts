#!/usr/bin/env node
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { AppleClientManager } from "./apple/client.js";
import { loadAccessPolicy, READ_ONLY_USER, resolveUser } from "./config/accessPolicy.js";
import { loadAccountsFromBase64Env } from "./config/accounts.js";
import { createAuditSinkFromEnv } from "./mcp/audit.js";
import { createGatewayMcpServer } from "./mcp/server.js";

const USER_TOKEN_ENV = "APPSTORE_MCP_USER_TOKEN";

const accounts = loadConfigOrExit();
const policy = loadPolicyOrExit();
const user = policy ? resolveStdioUser() : undefined;
const appleClients = new AppleClientManager();
const auditSink = createAuditSinkFromEnv(process.env, Boolean(policy));
const server = createGatewayMcpServer({ accounts, appleClients, user, auditSink });
const transport = new StdioServerTransport();

try {
  await server.connect(transport);
} catch (error) {
  console.error(JSON.stringify({
    error: "Failed to start stdio MCP server",
    message: error instanceof Error ? error.message : "Unknown startup error"
  }));
  process.exit(1);
}

async function shutdown() {
  appleClients.clear();
  await server.close();
  process.exit(0);
}

process.on("SIGINT", () => {
  void shutdown();
});

process.on("SIGTERM", () => {
  void shutdown();
});

function loadConfigOrExit() {
  try {
    return loadAccountsFromBase64Env();
  } catch (error) {
    console.error(JSON.stringify({
      error: "Invalid stdio MCP configuration",
      message: formatConfigError(error)
    }));
    process.exit(1);
  }
}

function loadPolicyOrExit() {
  try {
    return loadAccessPolicy(process.env, accounts.listPublicAccounts().map((account) => account.id));
  } catch (error) {
    console.error(JSON.stringify({
      error: "Invalid access policy",
      message: formatConfigError(error)
    }));
    process.exit(1);
  }
}

/** With a policy, stdio acts as the user whose token is in APPSTORE_MCP_USER_TOKEN; otherwise read-only (PRD Q7). */
function resolveStdioUser() {
  const token = process.env[USER_TOKEN_ENV];
  const resolved = policy ? resolveUser(policy, token) : undefined;
  if (!resolved) {
    console.error(JSON.stringify({
      warning: token ? `${USER_TOKEN_ENV} does not match any policy user` : `${USER_TOKEN_ENV} is not set`,
      message: "Running as anonymous read-only user"
    }));
    return READ_ONLY_USER;
  }
  return resolved;
}

function formatConfigError(error: unknown): string {
  if (error && typeof error === "object" && "issues" in error) {
    const issues = (error as { issues?: Array<{ path?: Array<string | number>; message?: string }> }).issues ?? [];
    return issues
      .map((issue) => `${issue.path?.join(".") || "config"}: ${issue.message ?? "Invalid value"}`)
      .join("; ");
  }

  return error instanceof Error ? error.message : "Unknown configuration error";
}
