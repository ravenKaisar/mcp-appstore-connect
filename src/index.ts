import { AppleClientManager } from "./apple/client.js";
import { loadAccessPolicy } from "./config/accessPolicy.js";
import { loadAccountsFromEnv } from "./config/accounts.js";
import { createHttpApp } from "./http/app.js";
import { createAuditSinkFromEnv } from "./mcp/audit.js";

const port = Number.parseInt(process.env.PORT ?? "3000", 10);
const serverToken = process.env.MCP_SERVER_TOKEN;

const accounts = loadConfigOrExit();
const policy = loadPolicyOrExit();

if (!serverToken && !policy) {
  console.error(JSON.stringify({
    error: "Invalid gateway configuration",
    message: "Set MCP_SERVER_TOKEN or APPSTORE_MCP_ACCESS_FILE"
  }));
  process.exit(1);
}

const appleClients = new AppleClientManager();
const auditSink = createAuditSinkFromEnv(process.env, Boolean(policy));
const app = createHttpApp({ accounts, serverToken, policy, auditSink, appleClients });

app.listen(port, () => {
  console.info(JSON.stringify({
    message: "App Store Connect MCP server listening",
    port,
    accounts: accounts.listPublicAccounts().length
  }));
});

async function shutdown() {
  appleClients.clear();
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
    return loadAccountsFromEnv();
  } catch (error) {
    console.error(JSON.stringify({
      error: "Invalid gateway configuration",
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

function formatConfigError(error: unknown): string {
  if (error && typeof error === "object" && "issues" in error) {
    const issues = (error as { issues?: Array<{ path?: Array<string | number>; message?: string }> }).issues ?? [];
    return issues
      .map((issue) => `${issue.path?.join(".") || "config"}: ${issue.message ?? "Invalid value"}`)
      .join("; ");
  }

  return error instanceof Error ? error.message : "Unknown configuration error";
}
