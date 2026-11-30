import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AppleClientManager } from "../src/apple/client.js";
import { AccountConfig } from "../src/config/accounts.js";
import { addGatewayErrorHint } from "../src/gateway/errorHints.js";
import { createGatewayMcpServer } from "../src/mcp/server.js";
import { mockFetch, testAccount } from "./resources/helpers.js";

type Text = { type: string; text: string };

async function connect(options: { allowWrites?: boolean; env?: NodeJS.ProcessEnv }) {
  const account = { ...testAccount(), id: "acme", ...(options.allowWrites ? { allowWrites: true } : {}) };
  const server = createGatewayMcpServer({
    accounts: new AccountConfig([account]),
    appleClients: new AppleClientManager(),
    env: options.env ?? {}
  });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "test", version: "1.0.0" });
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  const names = new Set((await client.listTools()).tools.map((t) => t.name));
  return { client, names };
}

function text(result: unknown): string {
  return ((result as { content: Text[] }).content[0] as Text).text;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("gateway write gating (PRD X1, X7)", () => {
  it("hides write tools by default and refuses calls without fetching", async () => {
    const fetchMock = mockFetch(() => new Response(null, { status: 204 }));
    const { client, names } = await connect({});

    expect(names.has("list_apps")).toBe(true);
    expect(names.has("create_beta_group")).toBe(false);
    expect(names.has("delete_beta_group")).toBe(false);
    expect(names.has("apple_api_write_request")).toBe(false);

    const result = await client.callTool({
      name: "delete_beta_group",
      arguments: { account: "acme", id: "g1", confirm: true }
    });
    expect(result.isError).toBe(true);
    expect(text(result)).toContain("writes are disabled");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("lists write tools with annotations when allowWrites is true", async () => {
    const { client, names } = await connect({ allowWrites: true });
    expect(names.has("create_beta_group")).toBe(true);
    expect(names.has("update_beta_group")).toBe(true);
    expect(names.has("apple_api_write_request")).toBe(true);

    const tools = (await client.listTools()).tools;
    const del = tools.find((t) => t.name === "delete_app_store_version_localization");
    expect(del?.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: true, idempotentHint: true });
    // internal fields never leak over MCP
    expect(del).not.toHaveProperty("execute");
    expect(del).not.toHaveProperty("kind");
  });

  it("returns isError for a delete without confirm and sends nothing", async () => {
    const fetchMock = mockFetch(() => new Response(null, { status: 204 }));
    const { client } = await connect({ allowWrites: true });
    const result = await client.callTool({
      name: "delete_app_store_version_localization",
      arguments: { account: "acme", id: "loc-1" }
    });
    expect(result.isError).toBe(true);
    expect(text(result)).toContain("confirm: true");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("performs a confirmed delete end to end", async () => {
    const fetchMock = mockFetch(() => new Response(null, { status: 204 }));
    const { client } = await connect({ allowWrites: true });
    const result = await client.callTool({
      name: "delete_app_store_version_localization",
      arguments: { account: "acme", id: "loc-1", confirm: true }
    });
    expect(result.isError).toBeFalsy();
    expect(JSON.parse(text(result))).toEqual({
      ok: true,
      deleted: { type: "appStoreVersionLocalizations", id: "loc-1" }
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect((fetchMock.mock.calls[0]?.[1] as RequestInit).method).toBe("DELETE");
  });

  it("adds the update_* hint when a create hits 409", async () => {
    mockFetch(
      () =>
        new Response(JSON.stringify({ errors: [{ code: "ENTITY_ERROR", title: "Duplicate" }] }), {
          status: 409,
          headers: { "content-type": "application/json" }
        })
    );
    const { client } = await connect({ allowWrites: true });
    const result = await client.callTool({
      name: "create_beta_group",
      arguments: { account: "acme", name: "QA", appId: "app-1" }
    });
    expect(result.isError).toBe(true);
    expect(text(result)).toContain("update_beta_group");
    expect(text(result)).not.toContain("jwt");
  });

  it("allowWrites is decided per account", async () => {
    const accounts = new AccountConfig([
      { ...testAccount(), id: "writer", allowWrites: true },
      { ...testAccount(), id: "reader" }
    ]);
    const server = createGatewayMcpServer({ accounts, appleClients: new AppleClientManager(), env: {} });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "test", version: "1.0.0" });
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);

    const result = await client.callTool({
      name: "delete_beta_group",
      arguments: { account: "reader", id: "g1", confirm: true }
    });
    expect(result.isError).toBe(true);
    expect(text(result)).toContain('writes are disabled for account "reader"');
  });

  it("APPSTORE_MCP_MODULES limits write tools to the chosen modules but keeps reads", async () => {
    const { names } = await connect({ allowWrites: true, env: { APPSTORE_MCP_MODULES: "testflight" } });
    expect(names.has("create_beta_group")).toBe(true);
    expect(names.has("create_app_store_version_localization")).toBe(false);
    expect(names.has("delete_certificate")).toBe(false);
    expect(names.has("list_apps")).toBe(true);
  });
});

describe("write error hints", () => {
  const err = (status: number) => new Error(`App Store Connect API error (${status}): something`);

  it("409 on create suggests the matching update_* tool", () => {
    const message = addGatewayErrorHint(err(409), "create_beta_group");
    expect(message).toContain("update_beta_group");
    expect(message).toContain("Do not retry the same create");
  });

  it("409 on delete explains the resource is in use", () => {
    expect(addGatewayErrorHint(err(409), "delete_beta_group")).toContain("Apple refused the delete (409)");
  });

  it.each([
    [422, "rejected the request body (422)"],
    [403, "forbidden (403)"],
    [405, "method not allowed (405)"],
    [429, "rate limited (429)"]
  ])("%i has a hint", (status, hint) => {
    expect(addGatewayErrorHint(err(status), "update_beta_group")).toContain(hint);
  });
});
