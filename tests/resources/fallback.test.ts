import { afterEach, describe, expect, it, vi } from "vitest";
import { appleApiRequestTool, matchGetPath } from "../../src/apple/tools/resources/index.js";
import { APPLE_TOOL_DEFINITIONS } from "../../src/apple/tools/index.js";
import { jsonResponse, mockFetch, realClient, requestedUrl } from "./helpers.js";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("apple_api_request fallback (PRD T8)", () => {
  it("is registered with read-only annotations", () => {
    const tool = APPLE_TOOL_DEFINITIONS.find((definition) => definition.name === "apple_api_request");
    expect(tool?.annotations).toMatchObject({ readOnlyHint: true });
  });

  it("matches concrete paths against spec templates", () => {
    expect(matchGetPath("/v1/apps/123/appInfos")).toBe("/v1/apps/{id}/appInfos");
    expect(matchGetPath("/v1/apps/123/bogus")).toBeUndefined();
    expect(matchGetPath("/v1/apps/123/appInfos/extra")).toBeUndefined();
  });

  it("GETs a related read that has no dedicated tool and passes query params", async () => {
    const fetchMock = mockFetch(() => jsonResponse({ data: [{ type: "appInfos", id: "i1" }] }));
    const result = await appleApiRequestTool.execute(realClient(), {
      method: "GET",
      path: "/v1/apps/123/appInfos",
      query: { limit: 5, "fields[appInfos]": ["state", "appStoreAgeRating"] }
    });
    const url = requestedUrl(fetchMock);
    expect(url.pathname).toBe("/v1/apps/123/appInfos");
    expect(url.searchParams.get("limit")).toBe("5");
    expect(url.searchParams.get("fields[appInfos]")).toBe("state,appStoreAgeRating");
    expect(result).toEqual({ data: [{ type: "appInfos", id: "i1" }] });
  });

  it("supports v2 paths", async () => {
    const fetchMock = mockFetch(() => jsonResponse({ data: { type: "inAppPurchases", id: "x" } }));
    await appleApiRequestTool.execute(realClient(), { path: "/v2/inAppPurchases/x" });
    expect(requestedUrl(fetchMock).toString()).toBe("https://api.appstoreconnect.apple.com/v2/inAppPurchases/x");
  });

  it.each([
    [{ method: "POST", path: "/v1/apps" }, /Only GET/],
    [{ path: "/apps" }, /version prefix/],
    [{ path: "/v1/apps/../users" }, /version prefix/],
    [{ path: "/v1/notARealResource" }, /Unknown App Store Connect GET path/],
    [{ path: "https://evil.example.com/v1/apps" }, /version prefix/],
    [{ path: "/v1/apps?limit=1" }, /query/]
  ])("rejects %j without calling Apple", async (args, message) => {
    const fetchMock = mockFetch(() => jsonResponse({}));
    await expect(appleApiRequestTool.execute(realClient(), args)).rejects.toThrow(message);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
