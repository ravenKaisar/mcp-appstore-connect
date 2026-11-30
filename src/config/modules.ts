/** PRD §2 module ids. Every tool belongs to exactly one of these. */
export const MODULE_IDS = [
  "app-metadata",
  "media-assets",
  "review-submissions",
  "testflight",
  "customer-reviews",
  "in-app-purchases",
  "subscriptions",
  "pricing-availability",
  "custom-product-pages",
  "experiments",
  "app-events",
  "app-clips",
  "nominations",
  "users-access",
  "provisioning",
  "xcode-cloud",
  "webhooks",
  "analytics-reports",
  "alt-distribution",
  "game-center",
  "other",
  "read-only"
] as const;

export type ModuleId = (typeof MODULE_IDS)[number];

/** PRD P6 actions. Every tool maps to one; apple_api_write_request resolves its own at call time. */
export const TOOL_ACTIONS = ["read", "create", "update", "delete"] as const;

export type ToolAction = (typeof TOOL_ACTIONS)[number];
