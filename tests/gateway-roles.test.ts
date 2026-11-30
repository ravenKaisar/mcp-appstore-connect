import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AppleClientManager } from "../src/apple/client.js";
import { AccountConfig } from "../src/config/accounts.js";
import { READ_ONLY_USER, parseAccessPolicy, resolveUser, type AccessUser } from "../src/config/accessPolicy.js";
import type { AuditEvent } from "../src/mcp/audit.js";
import { createGatewayMcpServer } from "../src/mcp/server.js";
import { EXAMPLE_POLICY } from "./policyFixture.js";
import { mockFetch, testAccount } from "./resources/helpers.js";

type Text = { type: string; text: string };

const policy = parseAccessPolicy(EXAMPLE_POLICY, ["acme"]);

function roleUser(...roles: string[]): AccessUser {
  return {
    name: roles.join("+"),
    roles,
    permissions: roles.flatMap((role) => policy.roles[role] ?? [])
  };
}

async function connect(user: AccessUser | undefined, options: { allowWrites?: boolean } = {}) {
  const account = { ...testAccount(), id: "acme", ...(options.allowWrites === false ? {} : { allowWrites: true }) };
  const events: AuditEvent[] = [];
  const server = createGatewayMcpServer({
    accounts: new AccountConfig([account]),
    appleClients: new AppleClientManager(),
    env: {},
    user,
    auditSink: { record: (event) => events.push(event) }
  });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "test", version: "1.0.0" });
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  const names = new Set((await client.listTools()).tools.map((t) => t.name));
  return { client, names, events };
}

function text(result: unknown): string {
  return ((result as { content: Text[] }).content[0] as Text).text;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("role-based access (PRD P6)", () => {
  it("ceo sees and may call every write tool", async () => {
    const fetchMock = mockFetch(() => new Response(null, { status: 204 }));
    const { client, names, events } = await connect(roleUser("ceo"));
    expect(names.has("delete_beta_group")).toBe(true);
    expect(names.has("apple_api_write_request")).toBe(true);

    const result = await client.callTool({ name: "delete_beta_group", arguments: { account: "acme", id: "g1", confirm: true } });
    expect(result.isError).toBeFalsy();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(events).toEqual([
      expect.objectContaining({
        user: "ceo",
        roles: ["ceo"],
        account: "acme",
        tool: "delete_beta_group",
        action: "delete",
        module: "testflight",
        resourceType: "betaGroups",
        resourceId: "g1",
        status: "ok"
      })
    ]);
  });

  it("manager may create and update but not delete, including through the fallback", async () => {
    const fetchMock = mockFetch(() => new Response(null, { status: 204 }));
    const { client, names, events } = await connect(roleUser("manager"));
    expect(names.has("create_beta_group")).toBe(true);
    expect(names.has("update_subscription")).toBe(true);
    expect(names.has("delete_beta_group")).toBe(false);
    expect(names.has("apple_api_write_request")).toBe(true);

    const direct = await client.callTool({ name: "delete_beta_group", arguments: { account: "acme", id: "g1", confirm: true } });
    expect(direct.isError).toBe(true);
    expect(text(direct)).toContain('lacks "delete" on module "testflight" for account "acme"');

    const fallback = await client.callTool({
      name: "apple_api_write_request",
      arguments: { account: "acme", method: "DELETE", path: "/v1/betaGroups/g1", confirm: true }
    });
    expect(fallback.isError).toBe(true);
    expect(text(fallback)).toContain('lacks "delete" on module "testflight"');
    expect(text(fallback)).toContain("Nothing was sent.");
    expect(fetchMock).not.toHaveBeenCalled();
    expect(events.map((e) => [e.tool, e.status, e.reason])).toEqual([
      ["delete_beta_group", "denied", "role"],
      ["apple_api_write_request", "denied", "role"]
    ]);
  });

  it("developer reads everything and writes only TestFlight", async () => {
    const { names } = await connect(roleUser("developer"));
    expect(names.has("list_subscriptions")).toBe(true);
    expect(names.has("create_beta_group")).toBe(true);
    expect(names.has("delete_beta_group")).toBe(false);
    expect(names.has("update_subscription")).toBe(false);
  });

  it("marketing edits metadata and events, and cannot see unrelated modules", async () => {
    const fetchMock = mockFetch(() => new Response(null, { status: 204 }));
    const { client, names } = await connect(roleUser("marketing"));
    expect(names.has("update_app_store_version_localization")).toBe(true);
    expect(names.has("create_app_event")).toBe(true);
    expect(names.has("list_apps")).toBe(true);
    expect(names.has("list_subscriptions")).toBe(false);
    expect(names.has("create_beta_group")).toBe(false);

    const result = await client.callTool({ name: "create_beta_group", arguments: { account: "acme", name: "x", app: "1" } });
    expect(result.isError).toBe(true);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("finance only reads money modules", async () => {
    const { names } = await connect(roleUser("finance"));
    expect(names.has("list_subscriptions")).toBe(true);
    expect(names.has("update_subscription")).toBe(false);
    expect(names.has("list_apps")).toBe(false);
    expect(names.has("apple_api_write_request")).toBe(false);
  });

  it("qa-lead may delete TestFlight resources on acme", async () => {
    const { names } = await connect(roleUser("qa-lead"));
    expect(names.has("delete_beta_group")).toBe(true);
    expect(names.has("list_apps")).toBe(false);
  });

  it("a resolved policy user (Karim) gets the union of developer and qa-lead", async () => {
    const karim = resolveUser(policy, "karim-token")!;
    const { names } = await connect(karim);
    expect(names.has("list_subscriptions")).toBe(true);
    expect(names.has("delete_beta_group")).toBe(true);
    expect(names.has("update_subscription")).toBe(false);
  });

  it("allowWrites:false still blocks a role with every permission", async () => {
    const fetchMock = mockFetch(() => new Response(null, { status: 204 }));
    const { client, names, events } = await connect(roleUser("ceo"), { allowWrites: false });
    expect(names.has("create_beta_group")).toBe(false);
    expect(names.has("apple_api_write_request")).toBe(false);

    const result = await client.callTool({ name: "delete_beta_group", arguments: { account: "acme", id: "g1", confirm: true } });
    expect(result.isError).toBe(true);
    expect(text(result)).toContain("writes are disabled");
    expect(fetchMock).not.toHaveBeenCalled();
    expect(events).toEqual([expect.objectContaining({ status: "denied", reason: "writes disabled" })]);
  });

  it("READ_ONLY_USER sees only read tools", async () => {
    const { client, names } = await connect(READ_ONLY_USER);
    expect(names.has("list_apps")).toBe(true);
    const writes = (await client.listTools()).tools
      .map((t) => t.name)
      .filter((name) => /^(create_|update_|delete_|apple_api_write_request$)/.test(name));
    expect(writes).toEqual([]);
  });

  it("without a user, listing is unchanged", async () => {
    const withoutUser = await connect(undefined);
    const withCeo = await connect(roleUser("ceo"));
    expect([...withoutUser.names].sort()).toEqual([...withCeo.names].sort());
  });

  it("audit events never contain request bodies or tokens", async () => {
    mockFetch(() => new Response(JSON.stringify({ data: { id: "g2", type: "betaGroups" } }), { status: 201 }));
    const karim = resolveUser(policy, "karim-token")!;
    const { client, events } = await connect(karim);
    await client.callTool({
      name: "apple_api_write_request",
      arguments: {
        account: "acme",
        method: "POST",
        path: "/v1/betaGroups",
        body: { data: { type: "betaGroups", attributes: { name: "secret-group-name" } } },
        confirm: true
      }
    });
    const serialized = JSON.stringify(events);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ user: "Karim", action: "create", module: "testflight" });
    expect(serialized).not.toContain("secret-group-name");
    expect(serialized).not.toContain("karim-token");
  });
});
