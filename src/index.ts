import { AppleClientManager } from "./apple/client.js";
import { loadAccountsFromEnv } from "./config/accounts.js";
import { createHttpApp } from "./http/app.js";

const port = Number.parseInt(process.env.PORT ?? "3000", 10);
const serverToken = process.env.MCP_SERVER_TOKEN;

if (!serverToken) {
  console.error(JSON.stringify({
    error: "Invalid gateway configuration",
    message: "Set MCP_SERVER_TOKEN"
  }));
  process.exit(1);
}

const accounts = loadConfigOrExit();
const appleClients = new AppleClientManager();
const app = createHttpApp({ accounts, serverToken, appleClients });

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

function formatConfigError(error: unknown): string {
  if (error && typeof error === "object" && "issues" in error) {
    const issues = (error as { issues?: Array<{ path?: Array<string | number>; message?: string }> }).issues ?? [];
    return issues
      .map((issue) => `${issue.path?.join(".") || "config"}: ${issue.message ?? "Invalid value"}`)
      .join("; ");
  }

  return error instanceof Error ? error.message : "Unknown configuration error";
}
