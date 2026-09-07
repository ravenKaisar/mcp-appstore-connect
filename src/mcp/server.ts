import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { ListToolsRequestSchema, CallToolRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import type { CallToolResult, Tool } from "@modelcontextprotocol/sdk/types.js";
import type { AppleClientManager } from "../apple/client.js";
import { APPLE_TOOL_DEFINITIONS, callAppleTool } from "../apple/tools/index.js";
import type { AccountConfig, PublicAppleAccount } from "../config/accounts.js";
import { addGatewayErrorHint } from "../gateway/errorHints.js";
import { redactSecrets } from "../gateway/redact.js";
import { parseGatewayToolName, toGatewayToolName } from "../gateway/toolNames.js";

type GatewayServerOptions = {
  accounts: AccountConfig;
  appleClients: AppleClientManager;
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

  for (const account of accounts) {
    for (const tool of APPLE_TOOL_DEFINITIONS) {
      const { execute: _execute, ...publicTool } = tool;
      tools.push({
        ...publicTool,
        name: toGatewayToolName(account.toolPrefix, tool.name),
        description: `[${account.id}] ${tool.description ?? tool.name}`
      });
    }
  }

  return tools;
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
