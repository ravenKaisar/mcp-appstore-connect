import { mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  READ_ONLY_USER,
  allows,
  allowsAnyWrite,
  hashToken,
  loadAccessPolicy,
  parseAccessPolicy,
  resolveUser
} from "../src/config/accessPolicy.js";
import { createAuditSinkFromEnv, createFileAuditSink } from "../src/mcp/audit.js";
import { resolveWriteRequest } from "../src/apple/tools/access.js";
import { EXAMPLE_POLICY } from "./policyFixture.js";

const ACCOUNTS = ["acme", "beta-co"];

describe("parseAccessPolicy", () => {
  it("accepts the README example", () => {
    const policy = parseAccessPolicy(EXAMPLE_POLICY, ACCOUNTS);
    expect(Object.keys(policy.roles)).toHaveLength(6);
    expect(policy.users.map((u) => u.name)).toEqual(["Rahim", "Karim"]);
  });

  it("rejects a plaintext token and points at hash-token", () => {
    const raw = { ...EXAMPLE_POLICY, users: [{ name: "X", token: "secret", roles: ["ceo"] }] };
    expect(() => parseAccessPolicy(raw, ACCOUNTS)).toThrow(/plaintext "token" is not allowed.*pnpm hash-token/);
  });

  it("rejects a malformed hash", () => {
    const raw = { ...EXAMPLE_POLICY, users: [{ name: "X", tokenSha256: "abc", roles: ["ceo"] }] };
    expect(() => parseAccessPolicy(raw, ACCOUNTS)).toThrow(/sha256/);
  });

  it("rejects unknown roles, accounts, modules and actions", () => {
    const unknownRole = { ...EXAMPLE_POLICY, users: [{ ...EXAMPLE_POLICY.users[0], roles: ["boss"] }] };
    expect(() => parseAccessPolicy(unknownRole, ACCOUNTS)).toThrow(/Unknown role \\+"boss/);

    const unknownAccount = {
      ...EXAMPLE_POLICY,
      roles: { ...EXAMPLE_POLICY.roles, ceo: [{ actions: ["*"], modules: ["*"], accounts: ["nope"] }] }
    };
    expect(() => parseAccessPolicy(unknownAccount, ACCOUNTS)).toThrow(/Unknown account \\+"nope/);

    const badModule = { ...EXAMPLE_POLICY, roles: { ...EXAMPLE_POLICY.roles, ceo: [{ actions: ["*"], modules: ["x"] }] } };
    expect(() => parseAccessPolicy(badModule, ACCOUNTS)).toThrow();

    const badAction = { ...EXAMPLE_POLICY, roles: { ...EXAMPLE_POLICY.roles, ceo: [{ actions: ["admin"], modules: ["*"] }] } };
    expect(() => parseAccessPolicy(badAction, ACCOUNTS)).toThrow();
  });

  it("rejects two users with the same token, ignoring hex case", () => {
    const raw = {
      ...EXAMPLE_POLICY,
      users: [
        EXAMPLE_POLICY.users[0],
        { ...EXAMPLE_POLICY.users[1], tokenSha256: EXAMPLE_POLICY.users[0]!.tokenSha256.toUpperCase() }
      ]
    };
    expect(() => parseAccessPolicy(raw, ACCOUNTS)).toThrow(/shares a token/);
  });

  it("rejects unknown keys", () => {
    expect(() => parseAccessPolicy({ ...EXAMPLE_POLICY, admins: [] }, ACCOUNTS)).toThrow();
  });
});

describe("loadAccessPolicy", () => {
  it("returns undefined when the env var is unset", () => {
    expect(loadAccessPolicy({}, ACCOUNTS)).toBeUndefined();
  });

  it("loads a file and reports unreadable or invalid JSON clearly", () => {
    const dir = mkdtempSync(join(tmpdir(), "policy-"));
    const good = join(dir, "good.json");
    writeFileSync(good, JSON.stringify(EXAMPLE_POLICY));
    expect(loadAccessPolicy({ APPSTORE_MCP_ACCESS_FILE: good }, ACCOUNTS)?.users).toHaveLength(2);

    const bad = join(dir, "bad.json");
    writeFileSync(bad, "{nope");
    expect(() => loadAccessPolicy({ APPSTORE_MCP_ACCESS_FILE: bad }, ACCOUNTS)).toThrow(/APPSTORE_MCP_ACCESS_FILE/);
    expect(() => loadAccessPolicy({ APPSTORE_MCP_ACCESS_FILE: join(dir, "missing.json") }, ACCOUNTS)).toThrow(
      /could not read/
    );
  });
});

describe("resolveUser and allows", () => {
  const policy = parseAccessPolicy(EXAMPLE_POLICY, ACCOUNTS);

  it("resolves a user by token without exposing the hash", () => {
    const karim = resolveUser(policy, "karim-token");
    expect(karim?.name).toBe("Karim");
    expect(karim?.roles).toEqual(["developer", "qa-lead"]);
    expect(JSON.stringify(karim)).not.toContain(hashToken("karim-token"));
    expect(resolveUser(policy, "wrong")).toBeUndefined();
    expect(resolveUser(policy, undefined)).toBeUndefined();
    expect(resolveUser(policy, "")).toBeUndefined();
  });

  it("unions roles and scopes by account", () => {
    const karim = resolveUser(policy, "karim-token")!;
    expect(allows(karim, "read", "subscriptions", "beta-co")).toBe(true);
    expect(allows(karim, "update", "testflight", "beta-co")).toBe(true);
    expect(allows(karim, "delete", "testflight", "acme")).toBe(true);
    expect(allows(karim, "delete", "testflight", "beta-co")).toBe(false);
    expect(allows(karim, "update", "app-metadata", "acme")).toBe(false);
    expect(allowsAnyWrite(karim, "beta-co")).toBe(true);
  });

  it("READ_ONLY_USER reads everything and writes nothing", () => {
    expect(allows(READ_ONLY_USER, "read", "testflight", "acme")).toBe(true);
    expect(allows(READ_ONLY_USER, "create", "testflight", "acme")).toBe(false);
    expect(allowsAnyWrite(READ_ONLY_USER, "acme")).toBe(false);
  });
});

describe("resolveWriteRequest", () => {
  it("maps method to action and path to module", () => {
    expect(resolveWriteRequest({ method: "DELETE", path: "/v1/betaGroups/g1" })).toEqual({
      action: "delete",
      module: "testflight",
      resourceType: "betaGroups",
      resourceId: "g1"
    });
    expect(resolveWriteRequest({ method: "POST", path: "/v1/subscriptions?x=1" })).toMatchObject({
      action: "create",
      module: "subscriptions",
      resourceType: "subscriptions"
    });
    expect(resolveWriteRequest({ method: "PATCH", path: "/v1/somethingNew/1" })?.module).toBe("other");
    expect(resolveWriteRequest({ method: "GET", path: "/v1/apps" })).toBeUndefined();
    expect(resolveWriteRequest(undefined)).toBeUndefined();
  });
});

describe("audit sink", () => {
  it("appends JSON lines to a private file", () => {
    const path = join(mkdtempSync(join(tmpdir(), "audit-")), "audit.log");
    const sink = createFileAuditSink(path);
    const event = { time: "t", user: "Karim", roles: ["qa-lead"], account: "acme", tool: "x", status: "ok" as const };
    sink.record(event);
    sink.record({ ...event, status: "denied", reason: "role" });
    const lines = readFileSync(path, "utf8").trim().split("\n").map((l) => JSON.parse(l));
    expect(lines).toHaveLength(2);
    expect(lines[1]).toMatchObject({ status: "denied", reason: "role" });
    expect(statSync(path).mode & 0o777).toBe(0o600);
  });

  it("is off with no policy and no audit file", () => {
    expect(createAuditSinkFromEnv({}, false)).toBeUndefined();
    expect(createAuditSinkFromEnv({}, true)).toBeDefined();
    expect(createAuditSinkFromEnv({ APPSTORE_MCP_AUDIT_FILE: "/tmp/a.log" }, false)).toBeDefined();
  });
});
