#!/usr/bin/env node
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { AppleClientManager } from "./apple/client.js";
import { loadAccountsFromBase64Env } from "./config/accounts.js";
import { createGatewayMcpServer } from "./mcp/server.js";

const accounts = loadConfigOrExit();
const appleClients = new AppleClientManager();
const server = createGatewayMcpServer({ accounts, appleClients });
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

function formatConfigError(error: unknown): string {
  if (error && typeof error === "object" && "issues" in error) {
    const issues = (error as { issues?: Array<{ path?: Array<string | number>; message?: string }> }).issues ?? [];
    return issues
      .map((issue) => `${issue.path?.join(".") || "config"}: ${issue.message ?? "Invalid value"}`)
      .join("; ");
  }

  return error instanceof Error ? error.message : "Unknown configuration error";
}
