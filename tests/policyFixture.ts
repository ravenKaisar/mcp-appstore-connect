import { hashToken } from "../src/config/accessPolicy.js";

/** The README / PRD example policy. */
export const EXAMPLE_POLICY = {
  roles: {
    ceo: [{ actions: ["*"], modules: ["*"] }],
    manager: [{ actions: ["read", "create", "update"], modules: ["*"] }],
    developer: [
      { actions: ["read"], modules: ["*"] },
      { actions: ["create", "update"], modules: ["testflight"] }
    ],
    marketing: [
      { actions: ["read", "create", "update"], modules: ["app-metadata", "custom-product-pages", "app-events"] }
    ],
    finance: [{ actions: ["read"], modules: ["subscriptions", "in-app-purchases", "pricing-availability"] }],
    "qa-lead": [{ actions: ["*"], modules: ["testflight"], accounts: ["acme"] }]
  },
  users: [
    { name: "Rahim", tokenSha256: hashToken("rahim-token"), roles: ["ceo"] },
    { name: "Karim", tokenSha256: hashToken("karim-token"), roles: ["developer", "qa-lead"] }
  ]
};
