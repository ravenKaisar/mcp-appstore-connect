import { afterEach, describe, expect, it, vi } from "vitest";
import { ZodError } from "zod";
import { appleApiWriteRequestTool, matchWritePath } from "../../src/apple/tools/resources/writeFallback.js";
import { jsonResponse, mockFetch, realClient, requestedUrl } from "./helpers.js";

const BASE = "https://api.appstoreconnect.apple.com";
const body = { data: { type: "betaGroups", attributes: { name: "QA" } } };

function run(args: Record<string, unknown>) {
  return appleApiWriteRequestTool.execute(realClient(), args);
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("apple_api_write_request (PRD T8)", () => {
  it("is a write tool that is not read-only", () => {
    expect(appleApiWriteRequestTool.kind).toBe("write");
    expect(appleApiWriteRequestTool.annotations?.readOnlyHint).toBe(false);
  });

  it("matches spec paths per method only", () => {
    expect(matchWritePath("POST", "/v1/betaGroups")).toBe("/v1/betaGroups");
    expect(matchWritePath("PATCH", "/v1/betaGroups/abc")).toBe("/v1/betaGroups/{id}");
    expect(matchWritePath("DELETE", "/v1/betaGroups/abc")).toBe("/v1/betaGroups/{id}");
    expect(matchWritePath("POST", "/v1/betaGroups/abc")).toBeUndefined();
    expect(matchWritePath("DELETE", "/v1/apps/abc")).toBeUndefined();
  });

  it.each([
    [{ method: "POST", path: "/v1/betaGroups?x=1", body }, "no query parameters"],
    [{ method: "POST", path: "/betaGroups", body }, "version prefix"],
    [{ method: "PATCH", path: "/v1/betaGroups/../apps/1", body }, "'..'"],
    [{ method: "POST", path: "/v1/notARealCollection", body }, "Unknown App Store Connect POST path"],
    [{ method: "DELETE", path: "/v1/apps/123", confirm: true }, "Unknown App Store Connect DELETE path"],
    [{ method: "POST", path: "/v1/betaGroups" }, "body is required for POST"],
    [{ method: "PATCH", path: "/v1/betaGroups/g1" }, "body is required for PATCH"]
  ])("rejects %j without sending", async (args, message) => {
    const fetchMock = mockFetch(() => jsonResponse({}));
    await expect(run(args)).rejects.toThrow(message);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("rejects GET and unknown keys", async () => {
    await expect(run({ method: "GET", path: "/v1/apps" })).rejects.toBeInstanceOf(ZodError);
    await expect(run({ method: "POST", path: "/v1/betaGroups", body, extra: 1 })).rejects.toBeInstanceOf(ZodError);
  });

  it("dryRun returns the request without sending", async () => {
    const fetchMock = mockFetch(() => jsonResponse({}));
    await expect(run({ method: "POST", path: "/v1/betaGroups", body, dryRun: true })).resolves.toEqual({
      dryRun: true,
      method: "POST",
      url: `${BASE}/v1/betaGroups`,
      body
    });
    await expect(run({ method: "DELETE", path: "/v1/betaGroups/g1", dryRun: true })).resolves.toEqual({
      dryRun: true,
      method: "DELETE",
      url: `${BASE}/v1/betaGroups/g1`
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("sends POST and returns Apple's response", async () => {
    const fetchMock = mockFetch(() => jsonResponse({ data: { type: "betaGroups", id: "g1" } }, 201));
    await expect(run({ method: "POST", path: "/v1/betaGroups", body })).resolves.toEqual({
      data: { type: "betaGroups", id: "g1" }
    });
    expect((fetchMock.mock.calls[0]?.[1] as RequestInit).method).toBe("POST");
    expect(requestedUrl(fetchMock).toString()).toBe(`${BASE}/v1/betaGroups`);
  });

  it("sends PATCH", async () => {
    const fetchMock = mockFetch(() => jsonResponse({ data: { type: "betaGroups", id: "g1" } }));
    await run({ method: "PATCH", path: "/v1/betaGroups/g1", body });
    expect((fetchMock.mock.calls[0]?.[1] as RequestInit).method).toBe("PATCH");
    expect(requestedUrl(fetchMock).toString()).toBe(`${BASE}/v1/betaGroups/g1`);
  });

  it("refuses DELETE without confirm and sends nothing", async () => {
    const fetchMock = mockFetch(() => new Response(null, { status: 204 }));
    await expect(run({ method: "DELETE", path: "/v1/betaGroups/g1" })).rejects.toThrow("Nothing was sent");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("sends DELETE with confirm and handles 204", async () => {
    const fetchMock = mockFetch(() => new Response(null, { status: 204 }));
    await expect(run({ method: "DELETE", path: "/v1/betaGroups/g1", confirm: true })).resolves.toEqual({
      ok: true,
      deleted: "/v1/betaGroups/g1"
    });
    expect((fetchMock.mock.calls[0]?.[1] as RequestInit).method).toBe("DELETE");
  });
});
