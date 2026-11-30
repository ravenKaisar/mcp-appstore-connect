import { describe, expect, it, vi } from "vitest";
import { hashToken, parseAccessPolicy } from "../src/config/accessPolicy.js";
import { accessUserOf, requireBearerToken } from "../src/http/auth.js";
import { EXAMPLE_POLICY } from "./policyFixture.js";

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

  describe("policy mode (PRD P6)", () => {
    const policy = parseAccessPolicy(EXAMPLE_POLICY, ["acme"]);

    function run(header: string | undefined) {
      const res = {
        statusCode: undefined as number | undefined,
        body: undefined as unknown,
        status(code: number) {
          this.statusCode = code;
          return this;
        },
        json(body: unknown) {
          this.body = body;
          return this;
        }
      };
      let nextCalled = false;
      requireBearerToken(policy)({ header: () => header, path: "/mcp" } as never, res as never, () => {
        nextCalled = true;
      });
      return { res, nextCalled };
    }

    it("rejects unknown and missing tokens without logging the token or its hash", () => {
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      const unknown = run("Bearer not-a-user");
      const missing = run(undefined);
      expect(unknown.res.statusCode).toBe(401);
      expect(unknown.res.body).toEqual({ error: "Unauthorized" });
      expect(unknown.nextCalled).toBe(false);
      expect(missing.res.statusCode).toBe(401);
      const logged = warn.mock.calls.map((c) => String(c[0])).join("\n");
      expect(logged).toContain("unknown_user_token");
      expect(logged).toContain("missing_bearer_token");
      expect(logged).not.toContain("not-a-user");
      expect(logged).not.toContain(hashToken("not-a-user"));
      expect(logged).not.toContain(EXAMPLE_POLICY.users[0]!.tokenSha256);
      warn.mockRestore();
    });

    it("attaches the resolved user for a known token", () => {
      const { res, nextCalled } = run("Bearer rahim-token");
      expect(nextCalled).toBe(true);
      const user = accessUserOf(res as never);
      expect(user).toMatchObject({ name: "Rahim", roles: ["ceo"] });
      expect(JSON.stringify(user)).not.toContain(hashToken("rahim-token"));
    });
  });
});
