import { afterEach, describe, expect, it, vi } from "vitest";
import { createResourceTools, type ReadResourceTable } from "../../src/apple/tools/resources/factory.js";
import { callAppleTool } from "../../src/apple/tools/index.js";
import { jsonResponse, mockFetch, realClient, requestedUrl } from "./helpers.js";

const BASE = "https://api.appstoreconnect.apple.com";

const table: ReadResourceTable = {
  resource: "betaGroups",
  module: "testflight",
  listName: "list_widgets_test",
  getName: "get_widget_test",
  get: { path: "/v1/betaGroups/{id}", include: ["app"] },
  list: { path: "/v1/betaGroups", filters: ["name"], sort: ["name", "-name"], include: ["app"] },
  parents: [
    { key: "apps", path: "/v1/apps/{id}/betaGroups", filters: [], sort: [], include: [] },
    { key: "betaTesters", path: "/v1/betaTesters/{id}/betaGroups", filters: [], sort: [], include: [] }
  ]
};

const parentOnly: ReadResourceTable = {
  resource: "inAppPurchases",
  module: "in-app-purchases",
  listName: "list_parent_only_test",
  getName: "get_parent_only_test",
  get: { path: "/v2/inAppPurchases/{id}", include: [] },
  parents: [{ key: "apps", path: "/v1/apps/{id}/inAppPurchasesV2", filters: ["state"], sort: [], include: [] }]
};

function tools(row: ReadResourceTable) {
  const [list, get] = createResourceTools(row);
  return { list: list!, get: get! };
}

const resource = (id: string) => ({
  type: "betaGroups",
  id,
  attributes: { name: `Group ${id}` },
  relationships: { app: { links: { related: "x" } }, builds: { data: [{ type: "builds", id: "b1" }] } }
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("list_* tools", () => {
  it("calls the top-level collection URL", async () => {
    const fetchMock = mockFetch(() => jsonResponse({ data: [], links: {} }));
    await tools(table).list.execute(realClient(), {});
    const url = requestedUrl(fetchMock);
    expect(url.origin + url.pathname).toBe(`${BASE}/v1/betaGroups`);
  });

  it("passes limit, filter, sort, include, fields and raw query params", async () => {
    const fetchMock = mockFetch(() => jsonResponse({ data: [] }));
    await tools(table).list.execute(realClient(), {
      limit: 50,
      filter: { name: "QA", isInternalGroup: true },
      sort: ["-name"],
      include: "app",
      fields: { betaGroups: ["name", "isInternalGroup"] },
      query: { "exists[app]": "true" }
    });
    const params = requestedUrl(fetchMock).searchParams;
    expect(params.get("limit")).toBe("50");
    expect(params.get("filter[name]")).toBe("QA");
    expect(params.get("filter[isInternalGroup]")).toBe("true");
    expect(params.get("sort")).toBe("-name");
    expect(params.get("include")).toBe("app");
    expect(params.get("fields[betaGroups]")).toBe("name,isInternalGroup");
    expect(params.get("exists[app]")).toBe("true");
  });

  it("returns items and nextCursor from links.next", async () => {
    const next = `${BASE}/v1/betaGroups?cursor=abc&limit=1`;
    mockFetch(() => jsonResponse({ data: [resource("g1")], links: { self: "s", next }, meta: { paging: { total: 2 } } }));
    const result = await tools(table).list.execute(realClient(), { limit: 1 });
    expect(result).toEqual({
      items: [{
        id: "g1",
        type: "betaGroups",
        attributes: { name: "Group g1" },
        relationships: { builds: { data: [{ type: "builds", id: "b1" }] } }
      }],
      nextCursor: next,
      meta: { paging: { total: 2 } }
    });
  });

  it("returns an empty list and null nextCursor when Apple has no data", async () => {
    mockFetch(() => jsonResponse({ data: [], links: { self: "s" } }));
    await expect(tools(table).list.execute(realClient(), {})).resolves.toEqual({ items: [], nextCursor: null });
  });

  it("follows a nextCursor URL as-is for the next page", async () => {
    const next = `${BASE}/v1/betaGroups?cursor=abc&limit=1`;
    const fetchMock = mockFetch(() => jsonResponse({ data: [resource("g2")] }));
    const result = await tools(table).list.execute(realClient(), { cursor: next });
    expect(requestedUrl(fetchMock).toString()).toBe(next);
    expect(result).toMatchObject({ items: [{ id: "g2" }], nextCursor: null });
  });

  it("rejects cursor URLs outside the App Store Connect origin so the JWT never leaks", async () => {
    const fetchMock = mockFetch(() => jsonResponse({ data: [] }));
    await expect(tools(table).list.execute(realClient(), { cursor: "https://evil.example.com/v1/betaGroups" }))
      .rejects.toThrow(/cursor must be a nextCursor/);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("uses the first parent path when parentId is given", async () => {
    const fetchMock = mockFetch(() => jsonResponse({ data: [] }));
    await tools(table).list.execute(realClient(), { parentId: "app 1" });
    expect(requestedUrl(fetchMock).pathname).toBe("/v1/apps/app%201/betaGroups");
  });

  it("uses the selected parent path", async () => {
    const fetchMock = mockFetch(() => jsonResponse({ data: [] }));
    await tools(table).list.execute(realClient(), { parentId: "t1", parent: "betaTesters" });
    expect(requestedUrl(fetchMock).pathname).toBe("/v1/betaTesters/t1/betaGroups");
  });

  it("rejects an unknown parent", async () => {
    await expect(tools(table).list.execute(realClient(), { parentId: "t1", parent: "builds" }))
      .rejects.toThrow(/Unknown parent 'builds'/);
  });

  it("requires parentId when the resource has no top-level collection", async () => {
    const { list } = tools(parentOnly);
    expect(list.inputSchema.required).toEqual(["parentId"]);
    await expect(list.execute(realClient(), {})).rejects.toThrow(/parentId is required/);
  });

  it("rejects unknown arguments and an out-of-range limit", async () => {
    await expect(tools(table).list.execute(realClient(), { bogus: 1 })).rejects.toThrow();
    await expect(tools(table).list.execute(realClient(), { limit: 500 })).rejects.toThrow();
  });
});

describe("get_* tools", () => {
  it("calls GET /{type}/{id} and returns the item with included resources", async () => {
    const fetchMock = mockFetch(() => jsonResponse({
      data: resource("g1"),
      included: [{ type: "apps", id: "a1", attributes: { name: "App" } }]
    }));
    const result = await tools(table).get.execute(realClient(), { id: "g1", include: ["app"] });
    const url = requestedUrl(fetchMock);
    expect(url.origin + url.pathname).toBe(`${BASE}/v1/betaGroups/g1`);
    expect(url.searchParams.get("include")).toBe("app");
    expect(result).toMatchObject({ item: { id: "g1", type: "betaGroups" }, included: [{ id: "a1", type: "apps" }] });
  });

  it("uses absolute URLs for non-v1 paths", async () => {
    const fetchMock = mockFetch(() => jsonResponse({ data: { type: "inAppPurchases", id: "iap1" } }));
    await tools(parentOnly).get.execute(realClient(), { id: "iap1" });
    const url = requestedUrl(fetchMock);
    expect(url.origin + url.pathname).toBe(`${BASE}/v2/inAppPurchases/iap1`);
  });

  it("rejects a missing or empty id before calling Apple", async () => {
    const fetchMock = mockFetch(() => jsonResponse({ data: {} }));
    await expect(tools(table).get.execute(realClient(), {})).rejects.toThrow();
    await expect(tools(table).get.execute(realClient(), { id: "  " })).rejects.toThrow();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(tools(table).get.inputSchema.required).toEqual(["id"]);
  });

  it("turns a 404 into a clear not-found error", async () => {
    mockFetch(() => jsonResponse({ errors: [{ status: "404", code: "NOT_FOUND", title: "Not found" }] }, 404));
    await expect(tools(table).get.execute(realClient(), { id: "missing" }))
      .rejects.toThrow(/betaGroups 'missing' was not found \(404\)/);
  });
});

describe("generated tools through callAppleTool", () => {
  it("serves a generated parent-only list tool (list_in_app_purchases)", async () => {
    const next = `${BASE}/v1/apps/123/inAppPurchasesV2?cursor=Mg`;
    const fetchMock = mockFetch(() => jsonResponse({ data: [{ type: "inAppPurchases", id: "iap1" }], links: { next } }));
    const result = await callAppleTool("list_in_app_purchases", realClient(), { parentId: "123" });
    expect(requestedUrl(fetchMock).pathname).toBe("/v1/apps/123/inAppPurchasesV2");
    expect(JSON.parse((result.content[0] as { text: string }).text)).toEqual({
      items: [{ id: "iap1", type: "inAppPurchases" }],
      nextCursor: next
    });
  });

  it("serves a generated get tool (get_beta_group)", async () => {
    const fetchMock = mockFetch(() => jsonResponse({ data: { type: "betaGroups", id: "g1" } }));
    await callAppleTool("get_beta_group", realClient(), { id: "g1" });
    expect(requestedUrl(fetchMock).pathname).toBe("/v1/betaGroups/g1");
  });
});
