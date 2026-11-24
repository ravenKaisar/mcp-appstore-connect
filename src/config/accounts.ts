import { createPrivateKey } from "node:crypto";
import { readFileSync } from "node:fs";
import { z } from "zod";

export const appleAccountSchema = z.object({
  id: z.string().trim().min(1),
  keyId: z.string().min(1),
  issuerId: z.string().min(1),
  privateKey: z.string().min(1),
  vendorNumber: z.string().trim().min(1).optional(),
  /** Enables create_* / update_* / delete_* tools for this account. Omitted = false: read-only by default (PRD X1). */
  allowWrites: z.boolean().optional()
}).strict();

const accountsSchema = z.array(appleAccountSchema).min(1);

export type AppleAccount = z.infer<typeof appleAccountSchema>;

export type PublicAppleAccount = Pick<AppleAccount, "id"> & {
  toolPrefix: string;
};

/**
 * True when write tools may be listed and called for this account: the account opts in with
 * allowWrites and the global APPSTORE_MCP_READ_ONLY=true override is not set.
 */
export function writesEnabled(
  account: Pick<AppleAccount, "allowWrites">,
  env: NodeJS.ProcessEnv = process.env
): boolean {
  return account.allowWrites === true && env.APPSTORE_MCP_READ_ONLY?.trim().toLowerCase() !== "true";
}

export class AccountConfig {
  private readonly accountsById: Map<string, AppleAccount>;
  private readonly accountIdsByToolPrefix: Map<string, string>;

  constructor(accounts: AppleAccount[]) {
    const ids = new Set<string>();
    const prefixes = new Map<string, string>();
    for (const account of accounts) {
      if (ids.has(account.id)) {
        throw new Error(`Duplicate Apple account id: ${account.id}`);
      }
      const toolPrefix = toAccountToolPrefix(account.id);
      const existingAccountId = prefixes.get(toolPrefix);
      if (existingAccountId) {
        throw new Error(
          `Apple account ids "${existingAccountId}" and "${account.id}" resolve to the same tool prefix "${toolPrefix}"`
        );
      }

      ids.add(account.id);
      prefixes.set(toolPrefix, account.id);
    }

    this.accountsById = new Map(accounts.map((account) => [
      account.id,
      {
        ...account,
        privateKey: normalizePrivateKey(account.privateKey)
      }
    ]));
    this.accountIdsByToolPrefix = prefixes;
  }

  listPublicAccounts(): PublicAppleAccount[] {
    return [...this.accountsById.values()].map((account) => ({
      id: account.id,
      toolPrefix: toAccountToolPrefix(account.id)
    }));
  }

  getAccount(accountId: string): AppleAccount {
    const account = this.accountsById.get(accountId);
    if (!account) {
      throw new Error(`Unknown Apple account id: ${accountId}`);
    }
    return account;
  }

  getAccountByToolPrefix(toolPrefix: string): AppleAccount {
    const accountId = this.accountIdsByToolPrefix.get(toolPrefix);
    if (!accountId) {
      throw new Error(`Unknown Apple account tool prefix: ${toolPrefix}`);
    }
    return this.getAccount(accountId);
  }

  hasAccount(accountId: string): boolean {
    return this.accountsById.has(accountId);
  }
}

export function toAccountToolPrefix(accountId: string): string {
  const toolPrefix = accountId
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "_")
    .replace(/_+/g, "_")
    .replace(/^[-_]+|[-_]+$/g, "");

  if (!toolPrefix) {
    throw new Error(`Apple account id "${accountId}" does not contain any tool-name-safe characters`);
  }

  return toolPrefix;
}

export function loadAccountsFromEnv(env: NodeJS.ProcessEnv = process.env): AccountConfig {
  const raw = loadRawAccountsFile(env);
  return parseAccountsConfig(raw);
}

export function loadAccountsFromBase64Env(env: NodeJS.ProcessEnv = process.env): AccountConfig {
  const encoded = env.APPLE_ACCOUNTS?.replace(/\s+/g, "");
  if (!encoded) {
    throw new Error("Set APPLE_ACCOUNTS to base64-encoded apple_accounts.json content");
  }

  if (!isValidBase64(encoded)) {
    throw new Error("APPLE_ACCOUNTS must be valid base64");
  }

  const decoded = Buffer.from(padBase64(encoded), "base64").toString("utf8");
  return parseAccountsConfig(decoded);
}

export function normalizePrivateKey(value: string): string {
  const trimmed = value.trim();
  const newlineNormalized = trimmed.replace(/\\n/g, "\n");

  if (newlineNormalized.includes("-----BEGIN PRIVATE KEY-----")) {
    return newlineNormalized;
  }

  try {
    const decoded = Buffer.from(trimmed, "base64").toString("utf8").trim();
    if (decoded.includes("-----BEGIN PRIVATE KEY-----")) {
      return decoded.replace(/\\n/g, "\n");
    }
  } catch {
    // Keep the original value; validation will produce a safe account-specific error.
  }

  return newlineNormalized;
}

export function validateApplePrivateKey(account: AppleAccount): { valid: true; keyType: string } | { valid: false; error: string } {
  try {
    const key = createPrivateKey(normalizePrivateKey(account.privateKey));
    return {
      valid: true,
      keyType: key.asymmetricKeyType ?? "unknown"
    };
  } catch (error) {
    return {
      valid: false,
      error: error instanceof Error ? error.message : "Invalid private key"
    };
  }
}

function loadRawAccountsFile(env: NodeJS.ProcessEnv): string {
  if (env.APPLE_ACCOUNTS_JSON?.trim()) {
    throw new Error("APPLE_ACCOUNTS_JSON is not supported; mount apple_accounts.json and set APPLE_ACCOUNTS_FILE");
  }

  if (env.APPLE_ACCOUNTS_FILE?.trim()) {
    return readFileSync(env.APPLE_ACCOUNTS_FILE, "utf8");
  }

  throw new Error("Set APPLE_ACCOUNTS_FILE to the mounted apple_accounts.json path");
}

function parseAccountsJson(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    throw new Error("Apple account configuration must be valid JSON");
  }
}

function parseAccountsConfig(raw: string): AccountConfig {
  const parsedJson = parseAccountsJson(raw);
  const accounts = accountsSchema.parse(parsedJson);
  return new AccountConfig(accounts);
}

function isValidBase64(value: string): boolean {
  return /^[A-Za-z0-9+/]+={0,2}$/.test(value) && value.length % 4 !== 1;
}

function padBase64(value: string): string {
  return value.padEnd(Math.ceil(value.length / 4) * 4, "=");
}
