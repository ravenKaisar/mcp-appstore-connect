import { afterEach, describe, expect, it, vi } from "vitest";
import { jsonResponse, mockFetch, realClient, requestedUrl } from "./resources/helpers.js";

const BASE = "https://api.appstoreconnect.apple.com";

function init(fetchMock: ReturnType<typeof vi.fn>, call = 0): RequestInit & { headers: Record<string, string> } {
  return fetchMock.mock.calls[call]?.[1] as RequestInit & { headers: Record<string, string> };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("AppleApiClient write methods (PRD T1)", () => {
  it("POST sends the JSON body with a JSON content type", async () => {
    const fetchMock = mockFetch(() => jsonResponse({ data: { type: "betaGroups", id: "g1" } }, 201));
    const body = { data: { type: "betaGroups", attributes: { name: "QA" } } };
    const result = await realClient().post("/betaGroups", body);

    expect(requestedUrl(fetchMock).toString()).toBe(`${BASE}/v1/betaGroups`);
    expect(init(fetchMock).method).toBe("POST");
    expect(init(fetchMock).headers["Content-Type"]).toBe("application/json");
    expect(init(fetchMock).headers.Authorization).toBe("Bearer jwt-token");
    expect(JSON.parse(String(init(fetchMock).body))).toEqual(body);
    expect(result).toEqual({ data: { type: "betaGroups", id: "g1" } });
  });

  it("PATCH sends the JSON body", async () => {
    const fetchMock = mockFetch(() => jsonResponse({ data: { type: "betaGroups", id: "g1" } }));
    const body = { data: { type: "betaGroups", id: "g1", attributes: { name: "QA 2" } } };
    await realClient().patch("/betaGroups/g1", body);

    expect(requestedUrl(fetchMock).toString()).toBe(`${BASE}/v1/betaGroups/g1`);
    expect(init(fetchMock).method).toBe("PATCH");
    expect(JSON.parse(String(init(fetchMock).body))).toEqual(body);
  });

  it("DELETE without a body sends no body and no content type, and maps 204 to {}", async () => {
    const fetchMock = mockFetch(() => new Response(null, { status: 204 }));
    const result = await realClient().delete("/betaGroups/g1");

    expect(init(fetchMock).method).toBe("DELETE");
    expect(init(fetchMock).body).toBeUndefined();
    expect(init(fetchMock).headers["Content-Type"]).toBeUndefined();
    expect(result).toEqual({});
  });

  it("DELETE with a relationship body sends it", async () => {
    const fetchMock = mockFetch(() => new Response(null, { status: 204 }));
    const body = { data: [{ type: "betaTesters", id: "t1" }] };
    await realClient().delete("/betaGroups/g1/relationships/betaTesters", body);

    expect(init(fetchMock).headers["Content-Type"]).toBe("application/json");
    expect(JSON.parse(String(init(fetchMock).body))).toEqual(body);
  });

  it("treats an empty 200/201 body as {}", async () => {
    mockFetch(() => new Response("", { status: 201 }));
    await expect(realClient().post("/betaGroups", { data: {} })).resolves.toEqual({});
  });

  it.each([500, 429, 409])("never retries a POST that fails with %i", async (status) => {
    const fetchMock = mockFetch(() => jsonResponse({ errors: [{ code: "ERR", title: "Failed" }] }, status));
    await expect(realClient().post("/betaGroups", { data: {} })).rejects.toThrow(
      `App Store Connect API error (${status})`
    );
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("does not leak the JWT in error messages", async () => {
    mockFetch(() => jsonResponse({ errors: [{ detail: "bad" }] }, 422));
    const error = await realClient().patch("/betaGroups/g1", { data: {} }).catch((e: Error) => e);
    expect(String(error)).not.toContain("jwt-token");
  });
});
