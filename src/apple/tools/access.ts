import type { ModuleId, ToolAction } from "../../config/modules.js";
import { READ_RESOURCE_TABLES, WRITE_RESOURCE_TABLES } from "./resources/index.js";

/**
 * Module for each of the 158 hand-written tools (PRD P6, T12). First matching rule wins,
 * so narrower rules (in-app purchase price points, build metrics) sit above broader ones.
 */
const MANUAL_MODULE_RULES: ReadonlyArray<readonly [RegExp, ModuleId]> = [
  [/customer_review/, "customer-reviews"],
  [/review_submission/, "review-submissions"],
  [/in_app_purchase|promoted_purchase/, "in-app-purchases"],
  [/subscription/, "subscriptions"],
  [/custom_product_page|(^|_)cpp_/, "custom-product-pages"],
  [/experiment/, "experiments"],
  [/app_event/, "app-events"],
  [/app_clip/, "app-clips"],
  [/nomination/, "nominations"],
  [/alternative_distribution|marketplace/, "alt-distribution"],
  [/sandbox_tester/, "testflight"],
  [/(^|_)users?(_|$)|invitation/, "users-access"],
  [/bundle_id|certificates|devices|profiles/, "provisioning"],
  [/(^|_)ci_|(^|_)scm_/, "xcode-cloud"],
  [/webhook/, "webhooks"],
  [/analytics|sales|finance|perf_power|diagnostic|crashes|performance_overview/, "analytics-reports"],
  [/screenshot|preview_sets|build_icons|background_assets/, "media-assets"],
  [/beta|(^|_)builds?(_|$)|pre_release/, "testflight"],
  [/price|pricing|availability|territories/, "pricing-availability"],
  [/^list_apps$|app_info|app_store_version|localization|search_keyword|age_rating|encryption/, "app-metadata"]
];

export function manualToolModule(name: string): ModuleId {
  return MANUAL_MODULE_RULES.find(([pattern]) => pattern.test(name))?.[1] ?? "other";
}

const MODULE_BY_RESOURCE = new Map<string, string>(
  [...READ_RESOURCE_TABLES, ...WRITE_RESOURCE_TABLES].map((row) => [row.resource, row.module])
);

/** Module of an App Store Connect resource type such as "betaGroups"; "other" if unknown. */
export function moduleForResourceType(resourceType: string | undefined): string {
  return (resourceType && MODULE_BY_RESOURCE.get(resourceType)) || "other";
}

const ACTION_BY_METHOD: Record<string, ToolAction> = { POST: "create", PATCH: "update", DELETE: "delete" };

export type ResolvedWriteRequest = {
  action: ToolAction;
  module: string;
  resourceType?: string;
  resourceId?: string;
};

/**
 * Action and module of an apple_api_write_request call, from its method and path (PRD P6).
 * Returns undefined when the method is not a write method; the tool itself rejects that input.
 */
export function resolveWriteRequest(args: unknown): ResolvedWriteRequest | undefined {
  const input = (args ?? {}) as { method?: unknown; path?: unknown };
  const action = typeof input.method === "string" ? ACTION_BY_METHOD[input.method] : undefined;
  if (!action) {
    return undefined;
  }
  const segments = typeof input.path === "string" ? input.path.trim().split("?")[0]!.split("/") : [];
  // ["", "v1", "<resourceType>", "<id>", ...]
  const resourceType = /^v[0-9]+$/.test(segments[1] ?? "") ? segments[2] || undefined : undefined;
  const resourceId = resourceType ? segments[3] || undefined : undefined;
  return { action, module: moduleForResourceType(resourceType), resourceType, resourceId };
}
