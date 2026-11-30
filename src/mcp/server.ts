import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { ListToolsRequestSchema, CallToolRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import type { CallToolResult, Tool } from "@modelcontextprotocol/sdk/types.js";
import type { AppleClientManager } from "../apple/client.js";
import { APPLE_TOOL_DEFINITIONS, callAppleTool, findAppleTool } from "../apple/tools/index.js";
import type { AppleToolDefinition } from "../apple/tools/types.js";
import { APPLE_API_WRITE_REQUEST_TOOL_NAME } from "../apple/tools/resources/index.js";
import { resolveWriteRequest } from "../apple/tools/access.js";
import { allows, allowsAnyWrite, type AccessUser } from "../config/accessPolicy.js";
import type { ToolAction } from "../config/modules.js";
import type { AuditEvent, AuditSink } from "./audit.js";
import { writesEnabled, type AccountConfig, type PublicAppleAccount } from "../config/accounts.js";
import { addGatewayErrorHint } from "../gateway/errorHints.js";
import { redactSecrets } from "../gateway/redact.js";

type GatewayServerOptions = {
  accounts: AccountConfig;
  appleClients: AppleClientManager;
  /** Environment for APPSTORE_MCP_MODULES. Defaults to process.env. */
  env?: NodeJS.ProcessEnv;
  /** PRD P6 caller. Undefined means no policy: no role check, behavior unchanged. */
  user?: AccessUser;
  /** Records one line per write tool call (PRD T15). */
  auditSink?: AuditSink;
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
        "Every App Store Connect tool requires an account argument. Call list_gateway_accounts to get the valid account ids."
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

    const tool = findAppleTool(toolName);
    if (!tool) {
      return errorResult(`Unknown gateway tool: ${toolName}`);
    }

    const { account: accountId, ...args } = (request.params.arguments ?? {}) as Record<string, unknown>;
    if (typeof accountId !== "string" || !options.accounts.hasAccount(accountId)) {
      return errorResult(
        `Unknown or missing account "${String(accountId)}". Call list_gateway_accounts for valid account ids.`
      );
    }

    try {
      const account = options.accounts.getAccount(accountId);
      const access = describeCall(tool, args);
      const audit = (status: AuditEvent["status"], reason?: string) => {
        if (tool.kind === "write" && options.auditSink) {
          options.auditSink.record({
            time: new Date().toISOString(),
            user: options.user?.name ?? "anonymous",
            roles: options.user?.roles ?? [],
            account: account.id,
            tool: toolName,
            ...access,
            status,
            ...(reason ? { reason } : {})
          });
        }
      };

      if (!writeGatesOpen(tool, account, options.env)) {
        audit("denied", "writes disabled");
        return errorResult(
          `${toolName} is a write tool and writes are disabled for account "${account.id}". ` +
          "Set allowWrites: true for this account to enable create/update/delete tools."
        );
      }
      if (options.user) {
        const { action, module } = access;
        if (!action || !module || !allows(options.user, action, module, account.id)) {
          audit("denied", "role");
          return errorResult(
            accessDeniedMessage(options.user, action ?? "unknown", module ?? "unknown", account.id)
          );
        }
      }

      try {
        const result = await callAppleTool(toolName, options.appleClients.getClient(account), args);
        audit("ok");
        return redactToolResult(result);
      } catch (error) {
        audit("error", error instanceof Error ? error.name : "Error");
        throw error;
      }
    } catch (error) {
      return errorResult(addGatewayErrorHint(error, toolName));
    }
  });

  return server;
}

async function listGatewayTools(options: GatewayServerOptions): Promise<Tool[]> {
  const accountIds = listAccounts(options).map((account) => account.id);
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

  for (const tool of APPLE_TOOL_DEFINITIONS) {
    const enabledAccountIds = accountIds.filter((id) =>
      isToolEnabled(tool, options.accounts.getAccount(id), options.env, options.user)
    );
    if (enabledAccountIds.length === 0) {
      continue;
    }
    const publicTool = toPublicTool(tool);
    tools.push({
      ...publicTool,
      inputSchema: withAccountArgument(publicTool.inputSchema, enabledAccountIds)
    });
  }

  return tools;
}

/** Adds the required `account` selector, limited to the accounts where this tool is enabled for the caller. */
function withAccountArgument(schema: Tool["inputSchema"], accountIds: string[]): Tool["inputSchema"] {
  return {
    ...schema,
    properties: {
      account: {
        type: "string",
        enum: accountIds,
        description: "Apple account id from list_gateway_accounts."
      },
      ...schema.properties
    },
    required: ["account", ...(schema.required ?? [])]
  };
}

/**
 * A tool is listed when the write gates are open and, with a policy, the user's roles allow it (PRD P6).
 * apple_api_write_request is listed when the user may write anything on the account; each call is
 * then checked against the method and path it targets.
 */
function isToolEnabled(
  tool: AppleToolDefinition,
  account: Parameters<typeof writesEnabled>[0] & { id: string },
  env: NodeJS.ProcessEnv | undefined,
  user: AccessUser | undefined
): boolean {
  if (!writeGatesOpen(tool, account, env)) {
    return false;
  }
  if (!user) {
    return true;
  }
  if (tool.name === APPLE_API_WRITE_REQUEST_TOOL_NAME) {
    return allowsAnyWrite(user, account.id);
  }
  return Boolean(tool.action && tool.module) && allows(user, tool.action!, tool.module!, account.id);
}

type CallAccess = {
  action?: ToolAction;
  module?: string;
  resourceType?: string;
  resourceId?: string;
};

/** Action, module and target of one call. The write fallback is resolved from its method and path. */
function describeCall(tool: AppleToolDefinition, args: unknown): CallAccess {
  if (tool.name === APPLE_API_WRITE_REQUEST_TOOL_NAME) {
    return resolveWriteRequest(args) ?? { module: tool.module };
  }
  const id = (args as { id?: unknown } | undefined)?.id;
  return {
    action: tool.action,
    module: tool.module,
    resourceType: (tool as { resource?: string }).resource,
    resourceId: typeof id === "string" ? id : undefined
  };
}

function accessDeniedMessage(user: AccessUser, action: string, module: string, accountId: string): string {
  const roles = user.roles.length ? user.roles.join(", ") : "none";
  return (
    `Access denied: user "${user.name}" (roles: ${roles}) lacks "${action}" on module "${module}" ` +
    `for account "${accountId}". Nothing was sent.`
  );
}

/**
 * Write tools are listed and callable only when the account sets allowWrites and (if
 * APPSTORE_MCP_MODULES is set) the tool's module is selected (PRD X1, X7).
 */
function writeGatesOpen(
  tool: AppleToolDefinition,
  account: Parameters<typeof writesEnabled>[0],
  env: NodeJS.ProcessEnv = process.env
): boolean {
  if (tool.kind !== "write") {
    return true;
  }
  if (!writesEnabled(account)) {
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

/** Strips internal fields (execute, kind, module, action, resource, operation) before sending over MCP. */
function toPublicTool(tool: AppleToolDefinition): Tool {
  const {
    execute: _execute,
    kind: _kind,
    module: _module,
    action: _action,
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
