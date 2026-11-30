# secrets/

Example files with placeholder values. Copy them, then fill in real values.
Git ignores `apple_accounts.json`. Never commit a real `.p8` key or a plaintext token.

## 1. Apple accounts

```sh
cp secrets/apple_accounts.example.json secrets/apple_accounts.json
```

- Paste each `.p8` key into `privateKey`, with line breaks written as `\n`.
- `"allowWrites": true` turns on the create, update and delete tools for that account.
  Leave it out and the account is read-only. Here `production` can write and `client_a` cannot.

## 2. Roles (optional)

You only need this if different people should get different rights.

```sh
cp secrets/access-policy.example.json secrets/access-policy.json
pnpm hash-token            # prints a new token and its sha256
```

- Put each user's sha256 hash in `tokenSha256`, and give the plain token to that user.
- The hashes in the example belong to the tokens `example-ceo-token`, `example-marketing-token`
  and `example-dev-token`. Replace them before real use.
- Account ids in `accounts` must match the ids in `apple_accounts.json`.

```sh
APPLE_ACCOUNTS_FILE=./secrets/apple_accounts.json \
APPSTORE_MCP_ACCESS_FILE=./secrets/access-policy.json \
pnpm run validate:config
```

With this policy the `Marketing` user can run `update_app_store_version_localization`
on `production`, but not on `client_a`, because `client_a` has no `allowWrites`.
