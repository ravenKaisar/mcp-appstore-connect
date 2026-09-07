import { randomUUID } from "node:crypto";
import express, { type Request, type Response } from "express";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import type { AppleClientManager } from "../apple/client.js";
import type { AccountConfig } from "../config/accounts.js";
import { createGatewayMcpServer } from "../mcp/server.js";
import { requireBearerToken } from "./auth.js";

type CreateHttpAppOptions = {
  accounts: AccountConfig;
  serverToken: string;
  appleClients: AppleClientManager;
};

export function createHttpApp(options: CreateHttpAppOptions) {
  const app = express();
  app.disable("x-powered-by");
  app.use(express.json({ limit: "1mb" }));
  app.use(requestLogger);

  app.get("/healthz", (_req, res) => {
    res.json({
      status: "ok",
      accounts: options.accounts.listPublicAccounts().length,
      auth: {
        tokenConfigured: Boolean(options.serverToken),
        tokenLength: options.serverToken.length
      }
    });
  });

  app.get("/mcp", (_req, res) => {
    res.status(405).json({
      jsonrpc: "2.0",
      error: {
        code: -32000,
        message: "Method not allowed. Use POST for this stateless MCP endpoint."
      },
      id: null
    });
  });

  app.all("/mcp", requireBearerToken(options.serverToken), async (req: Request, res: Response) => {
    try {
      console.info(JSON.stringify({
        event: "mcp_request_start",
        method: req.method,
        contentLength: req.header("content-length"),
        contentType: req.header("content-type"),
        accept: req.header("accept"),
        bodyMethod: typeof req.body === "object" && req.body !== null
          ? (req.body as { method?: unknown }).method
          : undefined
      }));

      const server = createGatewayMcpServer({
        accounts: options.accounts,
        appleClients: options.appleClients
      });
      const transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: undefined,
        enableJsonResponse: true
      });

      await server.connect(transport);
      await transport.handleRequest(req, res, req.body);

      console.info(JSON.stringify({
        event: "mcp_request_finish",
        method: req.method,
        statusCode: res.statusCode,
        headersSent: res.headersSent
      }));

      res.on("close", () => {
        void transport.close();
        void server.close();
      });
    } catch (error) {
      console.error(JSON.stringify({
        event: "mcp_request_error",
        message: error instanceof Error ? error.message : "Internal server error"
      }));

      if (!res.headersSent) {
        res.status(500).json({
          jsonrpc: "2.0",
          error: {
            code: -32603,
            message: error instanceof Error ? error.message : "Internal server error"
          },
          id: null
        });
      }
    }
  });

  return app;
}

function requestLogger(req: Request, res: Response, next: () => void) {
  const requestId = randomUUID();
  const started = Date.now();

  res.on("finish", () => {
    console.info(JSON.stringify({
      requestId,
      method: req.method,
      path: req.path,
      statusCode: res.statusCode,
      durationMs: Date.now() - started
    }));
  });

  next();
}
