import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { ListToolsRequestSchema, CallToolRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import type { CallToolResult, Tool } from "@modelcontextprotocol/sdk/types.js";
import type { AppleClientManager } from "../apple/client.js";
import { APPLE_TOOL_DEFINITIONS, callAppleTool, findAppleTool } from "../apple/tools/index.js";
import type { AppleToolDefinition } from "../apple/tools/types.js";
import { writesEnabled, type AccountConfig, type PublicAppleAccount } from "../config/accounts.js";
import { addGatewayErrorHint } from "../gateway/errorHints.js";
import { redactSecrets } from "../gateway/redact.js";
import { parseGatewayToolName, toGatewayToolName } from "../gateway/toolNames.js";

type GatewayServerOptions = {
  accounts: AccountConfig;
  appleClients: AppleClientManager;
  /** Environment for APPSTORE_MCP_READ_ONLY / APPSTORE_MCP_MODULES. Defaults to process.env. */
  env?: NodeJS.ProcessEnv;
};

export function createGatewayMcpServer(options: GatewayServerOptions): Server {
  const server = new Server(
    {
      name: "appstore-connect-gateway",
      version: "1.0.0"
    },
    {
      capabilities: {
        tools: {}
      },
      instructions:
        "Use account-prefixed tools to access App Store Connect. Tool names follow accountPrefix__toolName, where accountPrefix is returned by list_gateway_accounts."
    }
  );

  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: await listGatewayTools(options)
  }));

  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const toolName = request.params.name;

    if (toolName === "list_gateway_accounts") {
      return textResult(listAccounts(options));
    }

    const parsed = parseGatewayToolName(toolName);
    if (!parsed) {
      return errorResult(`Unknown gateway tool: ${toolName}`);
    }

    try {
      const account = options.accounts.getAccountByToolPrefix(parsed.accountPrefix);
      const tool = findAppleTool(parsed.toolName);
      if (tool && !isToolEnabled(tool, account, options.env)) {
        return errorResult(
          `${parsed.toolName} is a write tool and writes are disabled for account "${account.id}". ` +
            "Set allowWrites: true for this account (and unset APPSTORE_MCP_READ_ONLY) to enable create/update/delete tools."
        );
      }
      const result = await callAppleTool(
        parsed.toolName,
        options.appleClients.getClient(account),
        request.params.arguments
      );
      return redactToolResult(result);
    } catch (error) {
      return errorResult(addGatewayErrorHint(error, parsed.toolName));
    }
  });

  return server;
}

async function listGatewayTools(options: GatewayServerOptions): Promise<Tool[]> {
  const accounts = listAccounts(options);
  const tools: Tool[] = [
    {
      name: "list_gateway_accounts",
      description: "List Apple accounts configured in this gateway without secrets.",
      inputSchema: {
        type: "object",
        properties: {}
      }
    }
  ];

  for (const publicAccount of accounts) {
    const account = { ...options.accounts.getAccount(publicAccount.id), toolPrefix: publicAccount.toolPrefix };
    for (const tool of APPLE_TOOL_DEFINITIONS) {
      if (!isToolEnabled(tool, account, options.env)) {
        continue;
      }
      const publicTool = toPublicTool(tool);
      tools.push({
        ...publicTool,
        name: toGatewayToolName(publicAccount.toolPrefix, tool.name),
        description: `[${publicAccount.id}] ${tool.description ?? tool.name}`
      });
    }
  }

  return tools;
}

/**
 * Write tools are listed and callable only when the account allows writes, the global read-only
 * override is off, and (if APPSTORE_MCP_MODULES is set) the tool's module is selected (PRD X1, X7).
 */
function isToolEnabled(
  tool: AppleToolDefinition,
  account: Parameters<typeof writesEnabled>[0],
  env: NodeJS.ProcessEnv = process.env
): boolean {
  if (tool.kind !== "write") {
    return true;
  }
  if (!writesEnabled(account, env)) {
    return false;
  }
  const modules = parseModuleFilter(env);
  return !modules || !tool.module || modules.has(tool.module);
}

export function parseModuleFilter(env: NodeJS.ProcessEnv = process.env): Set<string> | undefined {
  const raw = env.APPSTORE_MCP_MODULES?.trim();
  if (!raw) {
    return undefined;
  }
  return new Set(raw.split(",").map((value) => value.trim()).filter(Boolean));
}

/** Strips internal fields (execute, kind, module, resource, operation) before sending over MCP. */
function toPublicTool(tool: AppleToolDefinition): Tool {
  const {
    execute: _execute,
    kind: _kind,
    module: _module,
    resource: _resource,
    operation: _operation,
    ...publicTool
  } = tool as AppleToolDefinition & { resource?: unknown; operation?: unknown };
  return publicTool;
}

function listAccounts(options: GatewayServerOptions): PublicAppleAccount[] {
  return options.accounts.listPublicAccounts();
}

function textResult(value: unknown): CallToolResult {
  return {
    content: [
      {
        type: "text",
        text: JSON.stringify(redactSecrets(value), null, 2)
      }
    ]
  };
}

function errorResult(message: string): CallToolResult {
  return {
    isError: true,
    content: [
      {
        type: "text",
        text: message
      }
    ]
  };
}

function redactToolResult(result: CallToolResult): CallToolResult {
  return redactSecrets(result) as CallToolResult;
}
