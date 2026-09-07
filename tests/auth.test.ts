import { describe, expect, it } from "vitest";
import { requireBearerToken } from "../src/http/auth.js";

describe("requireBearerToken", () => {
  it("returns 401 for missing or invalid tokens", async () => {
    let statusCode: number | undefined;
    let jsonBody: unknown;
    let nextCalled = false;

    const middleware = requireBearerToken("expected");
    middleware(
      { header: () => undefined } as never,
      {
        status(code: number) {
          statusCode = code;
          return this;
        },
        json(body: unknown) {
          jsonBody = body;
          return this;
        }
      } as never,
      () => {
        nextCalled = true;
      }
    );

    expect(statusCode).toBe(401);
    expect(jsonBody).toEqual({ error: "Unauthorized" });
    expect(nextCalled).toBe(false);
  });

  it("passes valid bearer tokens", () => {
    let nextCalled = false;
    const middleware = requireBearerToken("expected");

    middleware(
      { header: () => "Bearer expected" } as never,
      {} as never,
      () => {
        nextCalled = true;
      }
    );

    expect(nextCalled).toBe(true);
  });
});
