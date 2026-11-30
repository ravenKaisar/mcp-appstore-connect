import { loadAccessPolicy } from "../config/accessPolicy.js";
import { loadAccountsFromBase64Env, loadAccountsFromEnv, validateApplePrivateKey } from "../config/accounts.js";

const accounts = process.env.APPLE_ACCOUNTS
  ? loadAccountsFromBase64Env()
  : loadAccountsFromEnv();
let hasInvalidAccount = false;

for (const account of accounts.listPublicAccounts()) {
  const fullAccount = accounts.getAccount(account.id);
  const validation = validateApplePrivateKey(fullAccount);

  if (validation.valid) {
    console.log(JSON.stringify({
      accountId: account.id,
      privateKeyValid: true,
      keyType: validation.keyType
    }));
  } else {
    hasInvalidAccount = true;
    console.log(JSON.stringify({
      accountId: account.id,
      privateKeyValid: false,
      error: validation.error
    }));
  }
}

try {
  const policy = loadAccessPolicy(process.env, accounts.listPublicAccounts().map((account) => account.id));
  if (policy) {
    console.log(JSON.stringify({
      accessPolicy: "valid",
      roles: Object.keys(policy.roles),
      users: policy.users.map((user) => ({ name: user.name, roles: user.roles }))
    }));
  }
} catch (error) {
  hasInvalidAccount = true;
  const issues = (error as { issues?: Array<{ path?: Array<string | number>; message?: string }> }).issues;
  console.log(JSON.stringify({
    accessPolicy: "invalid",
    error: issues
      ? issues.map((issue) => `${issue.path?.join(".") || "policy"}: ${issue.message}`).join("; ")
      : error instanceof Error ? error.message : String(error)
  }));
}

if (hasInvalidAccount) {
  process.exit(1);
}
