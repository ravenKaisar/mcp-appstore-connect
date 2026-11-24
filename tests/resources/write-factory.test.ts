import { afterEach, describe, expect, it, vi } from "vitest";
import { ZodError } from "zod";
import { APPLE_TOOL_DEFINITIONS, callAppleTool, findAppleTool } from "../../src/apple/tools/index.js";
import type { AppleToolDefinition } from "../../src/apple/tools/types.js";
import { jsonResponse, mockFetch, realClient, requestedUrl } from "./helpers.js";

const BASE = "https://api.appstoreconnect.apple.com";

function tool(name: string): AppleToolDefinition {
  const found = findAppleTool(name);
  if (!found) throw new Error(`missing tool ${name}`);
  return found;
}

function sentBody(fetchMock: ReturnType<typeof vi.fn>, call = 0): unknown {
  return JSON.parse(String((fetchMock.mock.calls[call]?.[1] as RequestInit).body));
}

function sentMethod(fetchMock: ReturnType<typeof vi.fn>, call = 0): string | undefined {
  return (fetchMock.mock.calls[call]?.[1] as RequestInit).method;
}

const created = { data: { type: "appStoreVersionLocalizations", id: "loc-1", attributes: { locale: "en-US" } } };

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("create_* tools (PRD Step 2)", () => {
  const create = () => tool("create_app_store_version_localization");

  it("POSTs to the collection with the exact JSON:API body", async () => {
    const fetchMock = mockFetch(() => jsonResponse(created, 201));
    const result = await create().execute(realClient(), {
      locale: "en-US",
      whatsNew: "Bug fixes",
      appStoreVersionId: "ver-1"
    });

    expect(sentMethod(fetchMock)).toBe("POST");
    expect(requestedUrl(fetchMock).toString()).toBe(`${BASE}/v1/appStoreVersionLocalizations`);
    expect(sentBody(fetchMock)).toEqual({
      data: {
        type: "appStoreVersionLocalizations",
        attributes: { locale: "en-US", whatsNew: "Bug fixes" },
        relationships: { appStoreVersion: { data: { type: "appStoreVersions", id: "ver-1" } } }
      }
    });
    expect(result).toMatchObject({ item: { id: "loc-1", type: "appStoreVersionLocalizations" } });
  });

  it("sends to-many relationships as an array of linkages", async () => {
    const fetchMock = mockFetch(() => jsonResponse({ data: { type: "betaGroups", id: "g1" } }, 201));
    await tool("create_beta_group").execute(realClient(), { name: "QA", appId: "app-1", buildsIds: ["b1", "b2"] });
    expect(sentBody(fetchMock)).toMatchObject({
      data: {
        relationships: {
          app: { data: { type: "apps", id: "app-1" } },
          builds: { data: [{ type: "builds", id: "b1" }, { type: "builds", id: "b2" }] }
        }
      }
    });
  });

  it("rejects a missing required field with a zod error and sends nothing", async () => {
    const fetchMock = mockFetch(() => jsonResponse(created, 201));
    await expect(create().execute(realClient(), { locale: "en-US" })).rejects.toBeInstanceOf(ZodError);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("rejects unknown fields", async () => {
    const fetchMock = mockFetch(() => jsonResponse(created, 201));
    await expect(
      create().execute(realClient(), { locale: "en-US", appStoreVersionId: "v", bogus: 1 })
    ).rejects.toBeInstanceOf(ZodError);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("rejects a bad enum value", async () => {
    const withEnum = APPLE_TOOL_DEFINITIONS.find(
      (t) =>
        t.name.startsWith("create_") &&
        t.kind === "write" &&
        Object.values(t.inputSchema.properties ?? {}).some((p) => Array.isArray((p as { enum?: unknown }).enum))
    );
    expect(withEnum, "a create tool with an enum attribute").toBeDefined();
    const [enumKey] = Object.entries(withEnum!.inputSchema.properties ?? {}).find(([, p]) =>
      Array.isArray((p as { enum?: unknown }).enum)
    )!;
    const fetchMock = mockFetch(() => jsonResponse({}, 201));
    await expect(
      withEnum!.execute(realClient(), { [enumKey]: "NOT_A_REAL_ENUM_VALUE", dryRun: true })
    ).rejects.toBeInstanceOf(ZodError);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("dryRun returns {method, url, body} and sends nothing", async () => {
    const fetchMock = mockFetch(() => jsonResponse(created, 201));
    const result = await create().execute(realClient(), { locale: "de-DE", appStoreVersionId: "ver-1", dryRun: true });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(result).toEqual({
      dryRun: true,
      method: "POST",
      url: `${BASE}/v1/appStoreVersionLocalizations`,
      body: {
        data: {
          type: "appStoreVersionLocalizations",
          attributes: { locale: "de-DE" },
          relationships: { appStoreVersion: { data: { type: "appStoreVersions", id: "ver-1" } } }
        }
      }
    });
  });

  it("surfaces a 409 as an Apple error (gateway adds the update_* hint)", async () => {
    const fetchMock = mockFetch(() => jsonResponse({ errors: [{ code: "ENTITY_ERROR", title: "Duplicate" }] }, 409));
    await expect(
      create().execute(realClient(), { locale: "en-US", appStoreVersionId: "ver-1" })
    ).rejects.toThrow("App Store Connect API error (409)");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe("update_* tools (PRD Step 3)", () => {
  const update = () => tool("update_app_store_version_localization");

  it("PATCHes /{type}/{id} with data.id and data.type and only the given fields", async () => {
    const fetchMock = mockFetch(() => jsonResponse(created));
    await update().execute(realClient(), { id: "loc-1", promotionalText: "Now faster" });

    expect(sentMethod(fetchMock)).toBe("PATCH");
    expect(requestedUrl(fetchMock).toString()).toBe(`${BASE}/v1/appStoreVersionLocalizations/loc-1`);
    expect(sentBody(fetchMock)).toEqual({
      data: { type: "appStoreVersionLocalizations", id: "loc-1", attributes: { promotionalText: "Now faster" } }
    });
  });

  it("sends explicit null to clear a nullable field", async () => {
    const fetchMock = mockFetch(() => jsonResponse(created));
    await update().execute(realClient(), { id: "loc-1", marketingUrl: null });
    expect(sentBody(fetchMock)).toEqual({
      data: { type: "appStoreVersionLocalizations", id: "loc-1", attributes: { marketingUrl: null } }
    });
  });

  it("rejects an empty update and sends nothing", async () => {
    const fetchMock = mockFetch(() => jsonResponse(created));
    await expect(update().execute(realClient(), { id: "loc-1" })).rejects.toThrow("needs at least one field");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("rejects a missing id", async () => {
    const fetchMock = mockFetch(() => jsonResponse(created));
    await expect(update().execute(realClient(), { whatsNew: "x" })).rejects.toBeInstanceOf(ZodError);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("does not accept create-only fields such as locale", async () => {
    await expect(update().execute(realClient(), { id: "loc-1", locale: "fr-FR" })).rejects.toBeInstanceOf(ZodError);
  });

  it("dryRun sends nothing", async () => {
    const fetchMock = mockFetch(() => jsonResponse(created));
    const result = await update().execute(realClient(), { id: "loc-1", whatsNew: "x", dryRun: true });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(result).toMatchObject({ dryRun: true, method: "PATCH", url: `${BASE}/v1/appStoreVersionLocalizations/loc-1` });
  });

  it("surfaces a 422 as an Apple error", async () => {
    mockFetch(() => jsonResponse({ errors: [{ code: "ENTITY_ERROR.ATTRIBUTE.INVALID", detail: "bad url" }] }, 422));
    await expect(update().execute(realClient(), { id: "loc-1", whatsNew: "x" })).rejects.toThrow(
      "App Store Connect API error (422)"
    );
  });
});

describe("delete_* tools (PRD Step 4)", () => {
  const del = () => tool("delete_app_store_version_localization");

  it("delete_app_store_version_localization refuses without confirm and sends nothing", async () => {
    const fetchMock = mockFetch(() => new Response(null, { status: 204 }));
    const client = realClient();
    await expect(callAppleTool("delete_app_store_version_localization", client, { id: "loc-1" })).rejects.toThrow(
      /confirm: true/
    );
    await expect(del().execute(client, { id: "loc-1", confirm: false })).rejects.toThrow(/Nothing was sent/);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("sends DELETE /{type}/{id} with confirm and handles 204", async () => {
    const fetchMock = mockFetch(() => new Response(null, { status: 204 }));
    const result = await del().execute(realClient(), { id: "loc-1", confirm: true });

    expect(sentMethod(fetchMock)).toBe("DELETE");
    expect(requestedUrl(fetchMock).toString()).toBe(`${BASE}/v1/appStoreVersionLocalizations/loc-1`);
    expect((fetchMock.mock.calls[0]?.[1] as RequestInit).body).toBeUndefined();
    expect(result).toEqual({ ok: true, deleted: { type: "appStoreVersionLocalizations", id: "loc-1" } });
  });

  it("encodes the id into the path", async () => {
    const fetchMock = mockFetch(() => new Response(null, { status: 204 }));
    await del().execute(realClient(), { id: "a/b", confirm: true });
    expect(requestedUrl(fetchMock).pathname).toBe("/v1/appStoreVersionLocalizations/a%2Fb");
  });

  it("dryRun sends nothing, even without confirm", async () => {
    const fetchMock = mockFetch(() => new Response(null, { status: 204 }));
    const result = await del().execute(realClient(), { id: "loc-1", dryRun: true });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(result).toEqual({ dryRun: true, method: "DELETE", url: `${BASE}/v1/appStoreVersionLocalizations/loc-1` });
  });

  it("rejects a missing or blank id", async () => {
    await expect(del().execute(realClient(), { confirm: true })).rejects.toBeInstanceOf(ZodError);
    await expect(del().execute(realClient(), { id: "  ", confirm: true })).rejects.toBeInstanceOf(ZodError);
  });

  it.each(["delete_certificate", "delete_profile", "delete_user", "delete_bundle_id", "delete_app_store_version"])(
    "%s carries an irreversible warning in its description and refusal",
    async (name) => {
      const t = tool(name);
      expect(t.description).toContain("WARNING: irreversible");
      mockFetch(() => new Response(null, { status: 204 }));
      await expect(t.execute(realClient(), { id: "x" })).rejects.toThrow("WARNING: irreversible");
    }
  );

  it("ordinary deletes carry no irreversible warning", () => {
    expect(tool("delete_app_store_version_localization").description).not.toContain("WARNING");
  });
});

describe("write tool annotations (PRD R2.4 / R3 / R4.4)", () => {
  const writeTools = APPLE_TOOL_DEFINITIONS.filter((t) => t.kind === "write");

  it("marks every write tool as not read-only", () => {
    expect(writeTools.length).toBeGreaterThan(0);
    for (const t of writeTools) expect(t.annotations?.readOnlyHint, t.name).toBe(false);
  });

  it("marks every delete_* tool destructive and idempotent with a required id", () => {
    const deletes = writeTools.filter((t) => t.name.startsWith("delete_"));
    expect(deletes).toHaveLength(102);
    for (const t of deletes) {
      expect(t.annotations, t.name).toMatchObject({ destructiveHint: true, idempotentHint: true });
      expect(t.inputSchema.required, t.name).toEqual(["id"]);
      expect(t.inputSchema.properties, t.name).toHaveProperty("confirm");
    }
  });

  it("marks create_* not idempotent and update_* idempotent, neither destructive", () => {
    for (const t of writeTools.filter((w) => w.name.startsWith("create_"))) {
      expect(t.annotations, t.name).toMatchObject({ destructiveHint: false, idempotentHint: false });
    }
    for (const t of writeTools.filter((w) => w.name.startsWith("update_"))) {
      expect(t.annotations, t.name).toMatchObject({ destructiveHint: false, idempotentHint: true });
    }
  });
});
