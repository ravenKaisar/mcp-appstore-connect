import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  AccountConfig,
  loadAccountsFromBase64Env,
  loadAccountsFromEnv,
  normalizePrivateKey,
  toAccountToolPrefix,
  validateApplePrivateKey
} from "../src/config/accounts.js";

const account = {
  id: "production",
  keyId: "KEY123",
  issuerId: "issuer-id",
  privateKey: "secret"
};

describe("AccountConfig", () => {
  it("loads accounts from APPLE_ACCOUNTS_FILE", () => {
    const file = writeAccountsFile([account]);
    const config = loadAccountsFromEnv({
      APPLE_ACCOUNTS_FILE: file
    } as NodeJS.ProcessEnv);

    expect(config.getAccount("production").keyId).toBe("KEY123");
    expect(config.listPublicAccounts()).toEqual([
      {
        id: "production",
        toolPrefix: "production"
      }
    ]);
  });

  it("allows optional vendorNumber without exposing it in public account metadata", () => {
    const file = writeAccountsFile([{ ...account, vendorNumber: "12345678" }]);
    const config = loadAccountsFromEnv({
      APPLE_ACCOUNTS_FILE: file
    } as NodeJS.ProcessEnv);

    expect(config.getAccount("production").vendorNumber).toBe("12345678");
    expect(config.listPublicAccounts()).toEqual([
      {
        id: "production",
        toolPrefix: "production"
      }
    ]);
  });

  it("rejects APPLE_ACCOUNTS_JSON", () => {
    expect(() => loadAccountsFromEnv({
      APPLE_ACCOUNTS_JSON: JSON.stringify([account])
    } as NodeJS.ProcessEnv)).toThrow("APPLE_ACCOUNTS_JSON is not supported");
  });

  it("loads accounts from base64 APPLE_ACCOUNTS for stdio mode", () => {
    const encoded = Buffer.from(JSON.stringify([account]), "utf8").toString("base64");
    const config = loadAccountsFromBase64Env({
      APPLE_ACCOUNTS: encoded
    } as NodeJS.ProcessEnv);

    expect(config.getAccount("production").issuerId).toBe("issuer-id");
    expect(config.listPublicAccounts()).toEqual([
      {
        id: "production",
        toolPrefix: "production"
      }
    ]);
  });

  it("rejects malformed base64 APPLE_ACCOUNTS", () => {
    expect(() => loadAccountsFromBase64Env({
      APPLE_ACCOUNTS: "not base64"
    } as NodeJS.ProcessEnv)).toThrow("APPLE_ACCOUNTS must be valid base64");
  });

  it("rejects duplicate account IDs", () => {
    expect(() => new AccountConfig([account, account])).toThrow("Duplicate Apple account id");
  });

  it("throws a safe error for unknown account IDs", () => {
    const config = new AccountConfig([account]);
    expect(() => config.getAccount("missing")).toThrow("Unknown Apple account id: missing");
  });

  it("supports display-style account IDs by generating tool-safe prefixes", () => {
    const file = writeAccountsFile([{ ...account, id: "Mahbub Mohammad Anwar" }]);
    const config = loadAccountsFromEnv({
      APPLE_ACCOUNTS_FILE: file
    } as NodeJS.ProcessEnv);

    expect(config.listPublicAccounts()).toEqual([
      {
        id: "Mahbub Mohammad Anwar",
        toolPrefix: "mahbub_mohammad_anwar"
      }
    ]);
    expect(config.getAccountByToolPrefix("mahbub_mohammad_anwar").id).toBe("Mahbub Mohammad Anwar");
  });

  it("rejects duplicate generated tool prefixes", () => {
    expect(() => new AccountConfig([
      { ...account, id: "Client A" },
      { ...account, id: "client_a" }
    ])).toThrow("resolve to the same tool prefix");
  });

  it("rejects removed default app fields", () => {
    const file = writeAccountsFile([{
      ...account,
      defaultBundleId: "com.example.app",
      defaultAppStoreId: "1234567890"
    }]);

    expect(() => loadAccountsFromEnv({
      APPLE_ACCOUNTS_FILE: file
    } as NodeJS.ProcessEnv)).toThrow("Unrecognized key");
  });
});

describe("toAccountToolPrefix", () => {
  it("normalizes account IDs for MCP tool names", () => {
    expect(toAccountToolPrefix("Mahbub Mohammad Anwar")).toBe("mahbub_mohammad_anwar");
  });
});

describe("private key helpers", () => {
  it("normalizes escaped private key newlines", () => {
    const key = "-----BEGIN PRIVATE KEY-----\\nabc\\n-----END PRIVATE KEY-----";

    expect(normalizePrivateKey(key)).toBe("-----BEGIN PRIVATE KEY-----\nabc\n-----END PRIVATE KEY-----");
  });

  it("reports invalid private keys without throwing", () => {
    const result = validateApplePrivateKey(account);

    expect(result.valid).toBe(false);
  });
});

function writeAccountsFile(accounts: unknown): string {
  const dir = mkdtempSync(join(tmpdir(), "apple-accounts-"));
  const file = join(dir, "apple_accounts.json");
  writeFileSync(file, JSON.stringify(accounts), "utf8");
  return file;
}
