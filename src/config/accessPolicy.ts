import { createHash, timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";
import { z } from "zod";
import { MODULE_IDS, TOOL_ACTIONS, type ToolAction } from "./modules.js";

/**
 * Role-based access policy (PRD P6). Loaded from the JSON file named by APPSTORE_MCP_ACCESS_FILE.
 * Roles only narrow what a caller may do; the allowWrites / read-only / module gates still apply first.
 */

const permissionSchema = z
  .object({
    actions: z.array(z.enum([...TOOL_ACTIONS, "*"])).min(1),
    modules: z.array(z.enum([...MODULE_IDS, "*"])).min(1),
    accounts: z.array(z.string().min(1)).min(1).optional()
  })
  .strict();

const userSchema = z
  .object({
    name: z.string().min(1),
    tokenSha256: z.string().regex(/^[0-9a-fA-F]{64}$/, "must be a 64-character sha256 hex digest"),
    roles: z.array(z.string().min(1)).min(1)
  })
  .strict();

const policySchema = z
  .object({
    roles: z.record(z.string().min(1), z.array(permissionSchema).min(1)),
    users: z.array(userSchema).min(1)
  })
  .strict();

export type AccessPermission = z.infer<typeof permissionSchema>;
export type AccessPolicy = z.infer<typeof policySchema>;

/** A resolved caller. Never carries the token or its hash. */
export type AccessUser = {
  name: string;
  roles: string[];
  permissions: AccessPermission[];
};

/** Caller used by stdio when a policy is set but no known user token is given (PRD Q7). */
export const READ_ONLY_USER: AccessUser = {
  name: "anonymous",
  roles: [],
  permissions: [{ actions: ["read"], modules: ["*"] }]
};

export const ACCESS_FILE_ENV = "APPSTORE_MCP_ACCESS_FILE";

export function hashToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

export function parseAccessPolicy(raw: unknown, accountIds: readonly string[]): AccessPolicy {
  rejectPlaintextTokens(raw);
  const known = new Set(accountIds);
  return policySchema
    .superRefine((policy, ctx) => {
      for (const [roleName, permissions] of Object.entries(policy.roles)) {
        permissions.forEach((permission, index) => {
          for (const account of permission.accounts ?? []) {
            if (account !== "*" && !known.has(account)) {
              ctx.addIssue({
                code: "custom",
                path: ["roles", roleName, index, "accounts"],
                message: `Unknown account "${account}". Known accounts: ${[...known].join(", ") || "(none)"}`
              });
            }
          }
        });
      }
      const seen = new Set<string>();
      policy.users.forEach((user, index) => {
        for (const role of user.roles) {
          if (!(role in policy.roles)) {
            ctx.addIssue({ code: "custom", path: ["users", index, "roles"], message: `Unknown role "${role}"` });
          }
        }
        const hash = user.tokenSha256.toLowerCase();
        if (seen.has(hash)) {
          ctx.addIssue({
            code: "custom",
            path: ["users", index, "tokenSha256"],
            message: `User "${user.name}" shares a token with another user`
          });
        }
        seen.add(hash);
      });
    })
    .parse(raw);
}

/** Returns undefined when APPSTORE_MCP_ACCESS_FILE is not set: no policy, behavior unchanged. */
export function loadAccessPolicy(
  env: NodeJS.ProcessEnv,
  accountIds: readonly string[]
): AccessPolicy | undefined {
  const path = env[ACCESS_FILE_ENV]?.trim();
  if (!path) {
    return undefined;
  }
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    throw new Error(
      `${ACCESS_FILE_ENV}: could not read JSON from ${path}: ${error instanceof Error ? error.message : String(error)}`
    );
  }
  return parseAccessPolicy(raw, accountIds);
}

/** Finds the user whose tokenSha256 matches the token. Compares every user in constant time. */
export function resolveUser(policy: AccessPolicy, token: string | undefined): AccessUser | undefined {
  if (!token) {
    return undefined;
  }
  const provided = Buffer.from(hashToken(token), "hex");
  let match: AccessPolicy["users"][number] | undefined;
  for (const user of policy.users) {
    const expected = Buffer.from(user.tokenSha256.toLowerCase(), "hex");
    if (timingSafeEqual(provided, expected) && !match) {
      match = user;
    }
  }
  if (!match) {
    return undefined;
  }
  return {
    name: match.name,
    roles: [...match.roles],
    permissions: match.roles.flatMap((role) => policy.roles[role] ?? [])
  };
}

export function allows(user: AccessUser, action: ToolAction, module: string, accountId: string): boolean {
  return user.permissions.some(
    (permission) =>
      matches(permission.actions, action) &&
      matches(permission.modules, module) &&
      matches(permission.accounts ?? ["*"], accountId)
  );
}

/** True when the user holds any create/update/delete permission on the account. */
export function allowsAnyWrite(user: AccessUser, accountId: string): boolean {
  return user.permissions.some(
    (permission) =>
      permission.actions.some((action) => action !== "read") && matches(permission.accounts ?? ["*"], accountId)
  );
}

function matches(values: readonly string[], value: string): boolean {
  return values.includes("*") || values.includes(value);
}

function rejectPlaintextTokens(raw: unknown): void {
  const users = (raw as { users?: unknown } | null)?.users;
  if (!Array.isArray(users)) {
    return;
  }
  users.forEach((user, index) => {
    if (user && typeof user === "object" && "token" in user) {
      throw new Error(
        `users.${index}: plaintext "token" is not allowed. Store "tokenSha256" instead (run: pnpm hash-token <token>).`
      );
    }
  });
}
