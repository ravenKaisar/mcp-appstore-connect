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
      toolPrefix: account.toolPrefix,
      privateKeyValid: true,
      keyType: validation.keyType
    }));
  } else {
    hasInvalidAccount = true;
    console.log(JSON.stringify({
      accountId: account.id,
      toolPrefix: account.toolPrefix,
      privateKeyValid: false,
      error: validation.error
    }));
  }
}

if (hasInvalidAccount) {
  process.exit(1);
}
